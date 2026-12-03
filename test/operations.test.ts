import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { config } from "../src/config.ts";
import { db } from "../src/db/client.ts";
import { outbox } from "../src/mail/mailer.ts";
import { hit, resetLimits, setLimitsEnabled } from "../src/ops/ratelimit.ts";
import { call, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient } from "./support/db.ts";

describe("rate limiter", () => {
  test("allows up to the maximum inside the window and then reports when to retry", () => {
    setLimitsEnabled(true);
    resetLimits();
    try {
      const t = 1_000_000;
      for (let i = 0; i < 3; i++) expect(hit("k", 3, 60_000, t + i).ok).toBe(true);
      const blocked = hit("k", 3, 60_000, t + 10);
      expect(blocked.ok).toBe(false);
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
      expect(hit("k", 3, 60_000, t + 61_000).ok).toBe(true);
      expect(hit("other", 3, 60_000, t).ok).toBe(true);
    } finally {
      setLimitsEnabled(false);
    }
  });
});

describe.skipIf(!hasTestDatabase)("operations", () => {
  beforeAll(prepareDatabase);
  beforeEach(async () => {
    await resetDatabase();
    outbox.length = 0;
    resetLimits();
  });
  afterEach(() => {
    config.adminEmails.length = 0;
    config.mail.resendApiKey = "";
    config.mail.from = "";
    setLimitsEnabled(false);
  });
  afterAll(shutdownDatabase);

  const tokenFrom = (mailIndex = 0) => decodeURIComponent(outbox[mailIndex]!.text.match(/token=([^\s]+)/)![1]!);

  test("responses carry security headers and a request id", async () => {
    const res = await call("GET", "/api/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(await res.json()).toEqual({ ok: true });
  }, 10_000);

  test("email confirmation marks the address verified once", async () => {
    const client = await signUpClient("verify@example.com");
    await Bun.sleep(50);
    expect(outbox.length).toBe(1);
    const token = tokenFrom();
    expect((await call("POST", "/api/auth/verify-email", { body: { token } })).status).toBe(200);
    const me = (await (await call("GET", "/api/auth/me", { cookie: client.cookie })).json()) as { user: { emailVerified: boolean } };
    expect(me.user.emailVerified).toBe(true);
    expect((await call("POST", "/api/auth/verify-email", { body: { token } })).status).toBe(400);
    expect((await call("POST", "/api/auth/verify-email", { body: { token: "x".repeat(40) } })).status).toBe(400);
  });

  test("with a mail provider configured, unverified users cannot change anything", async () => {
    const client = await signUpClient("blocked@example.com");
    await Bun.sleep(50);
    config.mail.resendApiKey = "test";
    config.mail.from = "Slidesmith <hello@example.com>";
    const post = await call("POST", "/api/styles", { cookie: client.cookie, body: { name: "x" } });
    expect(post.status).toBe(403);
    expect(((await post.json()) as { code: string }).code).toBe("email_not_verified");
    expect((await call("GET", "/api/decks", { cookie: client.cookie })).status).toBe(200);
  });

  test("a password reset link works once, changes the password and ends every session", async () => {
    const client = await signUpClient("reset@example.com", "old password 123");
    await Bun.sleep(50);
    outbox.length = 0;
    expect((await call("POST", "/api/auth/forgot-password", { body: { email: "reset@example.com" } })).status).toBe(200);
    await Bun.sleep(50);
    expect(outbox.length).toBe(1);
    const token = tokenFrom();
    expect((await call("POST", "/api/auth/reset-password", { body: { token, password: "short" } })).status).toBe(400);
    expect((await call("POST", "/api/auth/reset-password", { body: { token, password: "brand new password" } })).status).toBe(200);
    expect((await call("POST", "/api/auth/reset-password", { body: { token, password: "another password 1" } })).status).toBe(400);
    expect((await call("GET", "/api/auth/me", { cookie: client.cookie })).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: { email: "reset@example.com", password: "old password 123" } })).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: { email: "reset@example.com", password: "brand new password" } })).status).toBe(200);
  });

  test("asking for a reset for an unknown address looks the same and sends nothing", async () => {
    const res = await call("POST", "/api/auth/forgot-password", { body: { email: "nobody@example.com" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(outbox.length).toBe(0);
  });

  test("too many wrong passwords are slowed down", async () => {
    await signUpClient("slow@example.com");
    setLimitsEnabled(true);
    let last = 0;
    for (let i = 0; i < 9; i++) last = (await call("POST", "/api/auth/login", { body: { email: "slow@example.com", password: "wrong password" } })).status;
    expect(last).toBe(429);
  });

  test("changing the password needs the current one and keeps only this session", async () => {
    const a = await signUpClient("change@example.com", "first password 1");
    const other = await call("POST", "/api/auth/login", { body: { email: "change@example.com", password: "first password 1" } });
    const otherCookie = other.headers.get("set-cookie")!.split(";")[0]!;
    expect((await call("POST", "/api/auth/change-password", { cookie: a.cookie, body: { currentPassword: "nope", newPassword: "second password 2" } })).status).toBe(403);
    expect((await call("POST", "/api/auth/change-password", { cookie: a.cookie, body: { currentPassword: "first password 1", newPassword: "second password 2" } })).status).toBe(200);
    expect((await call("GET", "/api/auth/me", { cookie: a.cookie })).status).toBe(200);
    expect((await call("GET", "/api/auth/me", { cookie: otherCookie })).status).toBe(401);
  });

  test("admin routes are for administrators only", async () => {
    const user = await signUpClient("user@example.com");
    const admin = await signUpClient("boss@example.com");
    config.adminEmails.push("boss@example.com");
    await db()`update users set email_verified_at = now() where lower(email) = 'boss@example.com'`;
    expect((await call("GET", "/api/admin/overview", { cookie: user.cookie })).status).toBe(403);
    const overview = await call("GET", "/api/admin/overview", { cookie: admin.cookie });
    expect(overview.status).toBe(200);
    const data = (await overview.json()) as { users: number };
    expect(data.users).toBe(2);
    const users = (await (await call("GET", "/api/admin/users?q=user@", { cookie: admin.cookie })).json()) as { email: string }[];
    expect(users.map((u) => u.email)).toEqual(["user@example.com"]);
  });

  test("a suspended account is signed out and cannot sign in", async () => {
    const user = await signUpClient("bad@example.com", "some password 123");
    const admin = await signUpClient("boss@example.com");
    config.adminEmails.push("boss@example.com");
    await db()`update users set email_verified_at = now() where lower(email) = 'boss@example.com'`;
    expect((await call("POST", `/api/admin/users/${user.userId}/suspend`, { cookie: admin.cookie, body: { suspended: true } })).status).toBe(200);
    expect((await call("GET", "/api/auth/me", { cookie: user.cookie })).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: { email: "bad@example.com", password: "some password 123" } })).status).toBe(403);
    expect((await call("POST", `/api/admin/users/${user.userId}/suspend`, { cookie: admin.cookie, body: { suspended: false } })).status).toBe(200);
    expect((await call("POST", "/api/auth/login", { body: { email: "bad@example.com", password: "some password 123" } })).status).toBe(200);
    expect((await call("POST", `/api/admin/users/${admin.userId}/suspend`, { cookie: admin.cookie, body: {} })).status).toBe(400);
  });

  test("deleting an account removes the person", async () => {
    const user = await signUpClient("leave@example.com", "leaving password 1");
    expect((await call("DELETE", "/api/auth/account", { cookie: user.cookie, body: { confirmEmail: "wrong@example.com", password: "leaving password 1" } })).status).toBe(400);
    expect((await call("DELETE", "/api/auth/account", { cookie: user.cookie, body: { confirmEmail: "leave@example.com", password: "bad" } })).status).toBe(403);
    expect((await call("DELETE", "/api/auth/account", { cookie: user.cookie, body: { confirmEmail: "leave@example.com", password: "leaving password 1" } })).status).toBe(200);
    expect((await call("GET", "/api/auth/me", { cookie: user.cookie })).status).toBe(401);
    expect((await db()`select 1 from users`).length).toBe(0);
  });

  test("a restarting worker leaves request-run jobs alone and a restarting server leaves worker jobs alone", async () => {
    const { failStaleJobs } = await import("../src/jobs/queue.ts");
    const user = await signUpClient("stale@example.com");
    await db()`insert into jobs (workspace_id, user_id, type, status, started_at) values (${user.workspaceId}, ${user.userId}, 'style', 'running', now()), (${user.workspaceId}, ${user.userId}, 'write', 'running', now())`;
    expect(await failStaleJobs("worker")).toBe(1);
    expect((await db()`select type from jobs where status = 'running'`).map((r: { type: string }) => r.type)).toEqual(["style"]);
    expect(await failStaleJobs("inline")).toBe(1);
    expect((await db()`select 1 from jobs where status = 'running'`).length).toBe(0);
  });

  test("the getting started guide follows what the workspace has done and can be hidden", async () => {
    const user = await signUpClient("guide@example.com");
    const read = async () => (await (await call("GET", "/api/onboarding", { cookie: user.cookie })).json()) as { hasStyle: boolean; hasDeck: boolean; hasExport: boolean; firstDeckId: string | null; dismissed: boolean };
    expect(await read()).toMatchObject({ hasStyle: false, hasDeck: false, hasExport: false, firstDeckId: null, dismissed: false });
    await db()`insert into brand_styles (id, workspace_id, name) values ('s1', ${user.workspaceId}, 'x')`;
    await db()`insert into decks (id, workspace_id, title, style_id) values ('d1', ${user.workspaceId}, 'x', 's1')`;
    await db()`insert into jobs (workspace_id, user_id, deck_id, type, status) values (${user.workspaceId}, ${user.userId}, 'd1', 'export', 'succeeded')`;
    expect(await read()).toMatchObject({ hasStyle: true, hasDeck: true, hasExport: true, firstDeckId: "d1" });
    config.mail.resendApiKey = "test";
    config.mail.from = "Slidesmith <hello@example.com>";
    expect((await call("POST", "/api/onboarding", { cookie: user.cookie })).status).toBe(200);
    expect((await read()).dismissed).toBe(true);
  });

  test("another workspace never sees someone else's progress", async () => {
    const a = await signUpClient("a-guide@example.com");
    const b = await signUpClient("b-guide@example.com");
    await db()`insert into brand_styles (id, workspace_id, name) values ('sa', ${a.workspaceId}, 'x')`;
    const seenByB = (await (await call("GET", "/api/onboarding", { cookie: b.cookie })).json()) as { hasStyle: boolean };
    expect(seenByB.hasStyle).toBe(false);
  });

  test("an administrator address does not make an unconfirmed account an administrator", async () => {
    const squatter = await signUpClient("boss@example.com");
    config.adminEmails.push("boss@example.com");
    expect((await call("GET", "/api/admin/overview", { cookie: squatter.cookie })).status).toBe(403);
    const me = (await (await call("GET", "/api/auth/me", { cookie: squatter.cookie })).json()) as { user: { isAdmin: boolean } };
    expect(me.user.isAdmin).toBe(false);
    expect((await call("PUT", "/api/settings", { cookie: squatter.cookie, body: { openrouterApiKey: "sk-or-stolen" } })).status).toBe(403);
    await db()`update users set email_verified_at = now() where lower(email) = 'boss@example.com'`;
    expect((await call("GET", "/api/admin/overview", { cookie: squatter.cookie })).status).toBe(200);
  });

  test("the AI key is never shown to ordinary users, and only masked to administrators", async () => {
    const user = await signUpClient("plain@example.com");
    const admin = await signUpClient("boss@example.com");
    config.adminEmails.push("boss@example.com");
    await db()`update users set email_verified_at = now() where lower(email) = 'boss@example.com'`;
    const seenByUser = JSON.stringify(await (await call("GET", "/api/settings", { cookie: user.cookie })).json());
    const seenByAdmin = JSON.stringify(await (await call("GET", "/api/settings", { cookie: admin.cookie })).json());
    const secret = process.env.OPENROUTER_API_KEY ?? "";
    if (secret) {
      expect(seenByUser).not.toContain(secret);
      expect(seenByAdmin).not.toContain(secret);
    }
    expect((JSON.parse(seenByUser) as { openrouterApiKey: string | null }).openrouterApiKey).toBeNull();
    expect((await call("GET", "/api/credits", { cookie: user.cookie })).status).toBe(200);
    expect(await (await call("GET", "/api/credits", { cookie: user.cookie })).json()).toBeNull();
  });

  test("a deck cannot grow past MAX_SLIDES_PER_DECK", async () => {
    const { mutateDeck, createDeck } = await import("../src/deck/store.ts");
    const { runWithContext } = await import("../src/auth/context.ts");
    const { blankSlideFor } = await import("../src/deck/schema.ts");
    const user = await signUpClient("limit@example.com");
    const { config } = await import("../src/config.ts");
    const { createStyle, deleteStyle, processStyle } = await import("../src/store.ts");
    const { deleteDeck } = await import("../src/deck/store.ts");
    const style = await createStyle("Limit style", [{ name: "sample-deck.pptx", path: "fixtures/sample-deck.pptx" }]);
    await processStyle(style.id, { ai: false });
    await db()`insert into brand_styles (id, workspace_id, name) values (${style.id}, ${user.workspaceId}, 'x')`;
    const limit = config.maxSlidesPerDeck;
    await runWithContext({ userId: user.userId, workspaceId: user.workspaceId }, async () => {
      const deck = await createDeck({ title: "Limits", styleId: style.id, language: "en", aspect: "16:9", slideCount: 3, text: "x" }, []);
      await mutateDeck(deck.id, (d) => {
        while (d.slides.length < limit) d.slides.push(blankSlideFor("bullets", "16:9"));
      });
      try {
        await expect(mutateDeck(deck.id, (d) => void d.slides.push(blankSlideFor("bullets", "16:9")))).rejects.toThrow(/up to \d+ slides/);
      } finally {
        await deleteDeck(deck.id);
      }
    });
    await deleteStyle(style.id);
  });

  test("the same mailbox cannot sign up twice with plus tags or gmail dots", async () => {
    await signUpClient("first.person@gmail.com");
    for (const email of ["firstperson@gmail.com", "first.person+two@gmail.com", "f.i.r.s.t.person@googlemail.com"]) {
      const res = await call("POST", "/api/auth/signup", { body: { email, password: "another password 1" } });
      expect(res.status, email).toBe(409);
    }
    await signUpClient("someone+work@example.com");
    expect((await call("POST", "/api/auth/signup", { body: { email: "someone@example.com", password: "another password 1" } })).status).toBe(409);
    expect((await call("POST", "/api/auth/signup", { body: { email: "someone-else@example.com", password: "another password 1" } })).status).toBe(201);
  });

});

describe("upload limits", () => {
  test("too many or too large files are refused with a clear message", async () => {
    const { collectUploads, UPLOAD_LIMITS } = await import("../src/http.ts");
    const many = new FormData();
    for (let i = 0; i < UPLOAD_LIMITS.files + 1; i++) many.append("files", new File(["x"], `f${i}.txt`));
    expect(() => collectUploads(many)).toThrow(/at most/);
    const big = new FormData();
    big.append("file", new File([new Uint8Array(UPLOAD_LIMITS.fileBytes + 1)], "big.pdf"));
    expect(() => collectUploads(big, ["file"])).toThrow(/larger than/);
    const ok = new FormData();
    ok.append("files", new File(["hello"], "a.txt"));
    expect(collectUploads(ok).map((u) => u.name)).toEqual(["a.txt"]);
  });
});

describe("home page", () => {
  test("the root serves the app, never a marketing page", async () => {
    const { handle } = await import("../src/app.ts");
    const res = await handle(new Request("http://localhost:3030/"));
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("__ORIGIN__");
  });

  test("robots.txt keeps a self-hosted server out of search engines", async () => {
    const { handle } = await import("../src/app.ts");
    expect(await (await handle(new Request("http://localhost:3030/robots.txt"))).text()).toContain("Disallow: /");
  });
});

describe("outbound address guard", () => {
  test("only public https addresses are fetched", async () => {
    const { assertPublicHttps } = await import("../src/util/netsafe.ts");
    expect(assertPublicHttps("https://cdn.example.com/a.png").hostname).toBe("cdn.example.com");
    for (const bad of ["http://cdn.example.com/a.png", "https://localhost/a", "https://127.0.0.1/a", "https://10.0.0.5/a", "https://192.168.1.1/a", "https://169.254.169.254/latest/meta-data", "https://172.20.1.1/a", "https://[::1]/a", "https://user:pw@example.com/a", "file:///etc/passwd", "not a url"]) {
      expect(() => assertPublicHttps(bad), bad).toThrow();
    }
  });
});

describe("model choice", () => {
  test("only verified administrators can pick a model, everyone else gets the configured ones", async () => {
    const { chosenModel } = await import("../src/auth/users.ts");
    config.adminEmails.push("boss@example.com");
    try {
      const identity = (email: string, emailVerified: boolean) => ({ user: { id: "u", email, displayName: "", emailVerified }, workspace: { id: "w", name: "w" } });
      expect(chosenModel(identity("user@example.com", true), "openai/gpt-expensive")).toBeUndefined();
      expect(chosenModel(identity("boss@example.com", false), "openai/gpt-expensive")).toBeUndefined();
      expect(chosenModel(identity("boss@example.com", true), " openai/gpt-expensive ")).toBe("openai/gpt-expensive");
      expect(chosenModel(identity("boss@example.com", true), "")).toBeUndefined();
    } finally {
      config.adminEmails.length = 0;
    }
  });
});

