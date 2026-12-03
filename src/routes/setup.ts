import { timingSafeEqual } from "node:crypto";
import { probeProvider } from "../ai/models.ts";
import { isProviderId, PROVIDERS, providerSupportsImages, publicProviders } from "../ai/providers.ts";
import { createSession, sessionCookie } from "../auth/sessions.ts";
import { checkPassword, cleanDisplayName, insertUserWithWorkspace, normalizeEmail } from "../auth/users.ts";
import { db, isUniqueViolation } from "../db/client.ts";
import { HttpError, json, readJsonBody, type RouteContext } from "../http.ts";
import { hit } from "../ops/ratelimit.ts";
import { API_KEY_FIELDS, getSettings, updateSettings } from "../settings.ts";
import { addStarterStyle } from "../style/library.ts";
import { publicIdentity } from "./auth.ts";

let signupGuardEnabled = process.env.NODE_ENV !== "test";

export function setSignupGuardEnabled(enabled: boolean) {
  signupGuardEnabled = enabled;
}

export async function signupBlockedUntilSetup(): Promise<boolean> {
  return signupGuardEnabled && (await needsSetup());
}

export async function needsSetup(): Promise<boolean> {
  const [row] = await db()`select exists(select 1 from users) as has_users`;
  return !row?.has_users;
}

function setupTokenRequired(): boolean {
  return Boolean(process.env.SETUP_TOKEN?.trim());
}

function checkSetupToken(given: unknown) {
  const expected = process.env.SETUP_TOKEN?.trim();
  if (!expected) return;
  const a = Buffer.from(typeof given === "string" ? given.trim() : "");
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(403, "The setup token is not correct. It is the SETUP_TOKEN value in the server's .env file.");
}

function limited(ip: string): Response | null {
  const result = hit(`setup:${ip}`, 30, 15 * 60_000);
  return result.ok ? null : json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429, { "Retry-After": String(result.retryAfterSeconds) });
}

function modelId(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : fallback;
}

export async function setupRoute({ req, parts, method: m, ip }: RouteContext): Promise<Response | null> {
  if (parts[1] !== "setup") return null;

  if (parts.length === 3 && parts[2] === "status" && m === "GET") {
    return json({ needsSetup: await needsSetup(), tokenRequired: setupTokenRequired(), providers: publicProviders() });
  }

  if (!(await needsSetup())) return json({ error: "This server is already set up. Sign in instead." }, 409);
  const blocked = limited(ip);
  if (blocked) return blocked;

  if (parts.length === 3 && parts[2] === "check-key" && m === "POST") {
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    checkSetupToken(body.setupToken);
    if (!isProviderId(body.provider)) throw new HttpError(400, "Choose an AI provider");
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!apiKey) throw new HttpError(400, "Paste an API key");
    try {
      const { textModels, imageModels } = await probeProvider(body.provider, apiKey);
      return json({ ok: true, textModels: textModels.map(({ id, name, acceptsImages }) => ({ id, name, acceptsImages })), imageModels: imageModels.map(({ id, name }) => ({ id, name })) });
    } catch (e) {
      return json({ ok: false, error: `${PROVIDERS[body.provider].label} did not accept this key: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  }

  if (parts.length === 2 && m === "POST") {
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    checkSetupToken(body.setupToken);
    const admin = (body.admin ?? {}) as Record<string, unknown>;
    const email = normalizeEmail(admin.email);
    const password = checkPassword(admin.password);
    const displayName = cleanDisplayName(admin.displayName, email);
    if (!isProviderId(body.provider)) throw new HttpError(400, "Choose an AI provider");
    const provider = body.provider;
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const defaults = PROVIDERS[provider].defaults;
    const imageModel = providerSupportsImages(provider) ? modelId(body.imageModel, defaults.imageModel ?? "") : "";
    const visualMode = body.visualMode === "image" && imageModel ? "image" : "svg";
    const passwordHash = await Bun.password.hash(password);

    let identity;
    try {
      identity = await db().begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('slidesmith-setup'))`;
        const [row] = await tx`select exists(select 1 from users) as has_users`;
        if (row?.has_users) throw new HttpError(409, "This server is already set up. Sign in instead.");
        return insertUserWithWorkspace(tx, { email, passwordHash, displayName, emailVerified: true });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, "This server is already set up. Sign in instead.");
      throw e;
    }

    const { errors } = updateSettings({
      aiProvider: provider,
      ...(apiKey ? { [API_KEY_FIELDS[provider]]: apiKey } : {}),
      supervisorModel: modelId(body.supervisorModel, defaults.supervisorModel),
      styleModel: modelId(body.styleModel, defaults.styleModel),
      textModel: modelId(body.textModel, defaults.textModel),
      imageModel,
      visualMode,
      adminEmails: [...new Set([...getSettings().adminEmails, email.toLowerCase()])],
    });
    const token = await createSession(identity.user.id);
    await addStarterStyle(identity.workspace.id, identity.user.id);
    return json({ ...(await publicIdentity(identity)), errors }, 201, { "Set-Cookie": sessionCookie(token) });
  }

  return json({ error: "Not found" }, 404);
}
