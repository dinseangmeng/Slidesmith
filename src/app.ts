import { join, normalize, resolve, sep } from "node:path";
import { runWithContext } from "./auth/context.ts";
import { identityForRequest } from "./auth/sessions.ts";
import { config } from "./config.ts";
import { CORS, HttpError, fail, json, type AuthedContext, type RouteContext } from "./http.ts";
import { authRoute } from "./routes/auth.ts";
import { decksRoute } from "./routes/decks.ts";
import { setupRoute, signupBlockedUntilSetup } from "./routes/setup.ts";
import { jobsRoute } from "./routes/jobs.ts";
import { onboardingRoute } from "./routes/onboarding.ts";
import { settingsRoute } from "./routes/settings.ts";
import { stylesRoute } from "./routes/styles.ts";
import { getSettings } from "./settings.ts";
import { findSoffice } from "./util/exec.ts";
import { db } from "./db/client.ts";
import { clientIp, hit } from "./ops/ratelimit.ts";
import { logLine, recordError } from "./ops/log.ts";
import { adminRoute } from "./routes/admin.ts";
import { mailConfigured } from "./mail/mailer.ts";
import { parseByteRange } from "./util/httpRange.ts";

const webDist = resolve(process.env.WEB_DIST ?? "./web/dist");

async function serveWeb(url: URL, rangeHeader: string | null): Promise<Response> {
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const candidate = normalize(join(webDist, rel));
  if (rel && candidate.startsWith(webDist + sep)) {
    const file = Bun.file(candidate);
    if (await file.exists()) {
      const immutable = rel.startsWith("assets/");
      const cacheControl = immutable ? "public, max-age=31536000, immutable" : rel.endsWith(".mp4") ? "public, max-age=86400" : "no-cache";
      const range = parseByteRange(rangeHeader, file.size);
      if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
      if (range) {
        return new Response(file.slice(range.start, range.end + 1), {
          status: 206,
          headers: { "Content-Type": file.type, "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`, "Accept-Ranges": "bytes", "Cache-Control": cacheControl },
        });
      }
      return new Response(file, { headers: { "Accept-Ranges": "bytes", "Cache-Control": cacheControl } });
    }
  }
  const index = Bun.file(join(webDist, "index.html"));
  if (await index.exists()) return new Response(index, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
  return new Response("Frontend not built. Run `bun run build:web`, or use `bun run dev` and open the Vite dev server.", { status: 404 });
}

function robotsTxt(): Response {
  return new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

function allowedOrigins(req: Request): Set<string> {
  const origins = new Set<string>([new URL(req.url).origin, config.appOrigin]);
  const cors = process.env.CORS_ORIGIN;
  if (cors && cors !== "*") origins.add(cors);
  return origins;
}

function rejectForeignOrigin(req: Request): Response | null {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return null;
  const origin = req.headers.get("origin");
  if (origin && !allowedOrigins(req).has(origin)) return fail("Cross-site request blocked", 403);
  return null;
}

async function route(req: Request, ip: string): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method;

  if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (parts[0] !== "api") {
    if (method === "GET" || method === "HEAD") {
      if (url.pathname === "/robots.txt") return robotsTxt();
      return serveWeb(url, req.headers.get("range"));
    }
    return fail("Not found", 404);
  }

  if (parts[1] === "health" && method === "GET") {
    try {
      await db()`select 1`;
      return json({ ok: true });
    } catch {
      return json({ ok: false }, 503);
    }
  }

  const general = hit(`api:${ip}`, 600, 60_000);
  if (!general.ok) return json({ error: "Too many requests. Please slow down." }, 429, { "Retry-After": String(general.retryAfterSeconds) });

  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;

  const publicCtx: RouteContext = { req, url, parts, method, ip };
  const setupRes = await setupRoute(publicCtx);
  if (setupRes) return setupRes;
  if (parts[1] === "auth" && parts[2] === "signup" && (await signupBlockedUntilSetup())) {
    return json({ error: "This server has not been set up yet. Open the setup page to create the administrator account first.", code: "needs_setup" }, 409);
  }
  const authRes = await authRoute(publicCtx);
  if (authRes) return authRes;

  const current = await identityForRequest(req);
  if (!current) return fail("Sign in to continue", 401);
  const ctx: AuthedContext = { ...publicCtx, identity: current.identity };
  if (mailConfigured() && !current.identity.user.emailVerified && method !== "GET" && method !== "HEAD" && parts[1] !== "onboarding") {
    return json({ error: "Confirm your email address to continue. We sent you a link when you signed up.", code: "email_not_verified" }, 403);
  }

  return runWithContext({ userId: current.identity.user.id, workspaceId: current.identity.workspace.id, printToken: current.token }, async () => {
    for (const handler of [adminRoute, onboardingRoute, settingsRoute, stylesRoute, decksRoute, jobsRoute]) {
      const res = await handler(ctx);
      if (res) return res;
    }
    return fail("Not found", 404);
  });
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function applySecurityHeaders(headers: Headers, requestId: string) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  if (config.auth.cookieSecure) headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("X-Request-Id", requestId);
}

function withSecurityHeaders(res: Response, requestId: string): Response {
  try {
    applySecurityHeaders(res.headers, requestId);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    applySecurityHeaders(headers, requestId);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

async function respond(req: Request, ip: string, requestId: string): Promise<Response> {
  try {
    return await route(req, ip);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
    const message = (e as Error).message;
    if (/not found/i.test(message)) return fail(message, 404);
    if (/busy|locked|being processed/i.test(message)) return fail(message, 409);
    if (/decode form data|required|must|invalid|unsupported|first|not set|no profile|no image slot|not in this slide|no open comments/i.test(message)) return fail(message, 400);
    await recordError(e, { path: new URL(req.url).pathname, requestId });
    return json({ error: "Something went wrong on our side. Please try again.", requestId }, 500);
  }
}

export async function handle(req: Request, server?: { requestIP(req: Request): { address: string } | null }): Promise<Response> {
  const started = Date.now();
  const requestId = crypto.randomUUID().slice(0, 12);
  const ip = clientIp(req, server?.requestIP(req)?.address ?? null, config.trustProxy);
  const res = withSecurityHeaders(await respond(req, ip, requestId), requestId);
  const path = new URL(req.url).pathname;
  if (path.startsWith("/api/") && path !== "/api/health") logLine("info", "request", { requestId, method: req.method, path, status: res.status, ms: Date.now() - started });
  return res;
}
