import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { config } from "../src/config.ts";
import { db } from "../src/db/client.ts";
import { outbox } from "../src/mail/mailer.ts";
import { hit, resetLimits, setLimitsEnabled } from "../src/ops/ratelimit.ts";
import { call, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, localClient } from "./support/db.ts";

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
    config.mail.resendApiKey = "";
    config.mail.from = "";
    setLimitsEnabled(false);
  });
  afterAll(shutdownDatabase);

  test("every API route works without signing in, and the settings show keys only masked", async () => {
    expect((await call("GET", "/api/decks")).status).toBe(200);
    expect((await call("GET", "/api/admin/overview")).status).toBe(200);
    expect((await call("GET", "/api/auth/me")).status).toBe(404);
    const settings = JSON.stringify(await (await call("GET", "/api/settings")).json());
    const secret = process.env.OPENROUTER_API_KEY ?? "";
    if (secret) expect(settings).not.toContain(secret);
  });

  test("state-changing requests from another origin are blocked", async () => {
    const res = await call("PUT", "/api/settings", { body: {}, headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });

  test("responses carry security headers and a request id", async () => {
    const res = await call("GET", "/api/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(await res.json()).toEqual({ ok: true });
  }, 10_000);

  test("a restarting worker leaves request-run jobs alone and a restarting server leaves worker jobs alone", async () => {
    const { failStaleJobs } = await import("../src/jobs/queue.ts");
    const user = localClient();
    await db()`insert into jobs (workspace_id, user_id, type, status, started_at) values (${user.workspaceId}, ${user.userId}, 'style', 'running', now()), (${user.workspaceId}, ${user.userId}, 'write', 'running', now())`;
    expect(await failStaleJobs("worker")).toBe(1);
    expect((await db()`select type from jobs where status = 'running'`).map((r: { type: string }) => r.type)).toEqual(["style"]);
    expect(await failStaleJobs("inline")).toBe(1);
    expect((await db()`select 1 from jobs where status = 'running'`).length).toBe(0);
  });

  test("the getting started guide follows what the workspace has done and can be hidden", async () => {
    const user = localClient();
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

  test("a deck cannot grow past MAX_SLIDES_PER_DECK", async () => {
    const { mutateDeck, createDeck } = await import("../src/deck/store.ts");
    const { runWithContext } = await import("../src/workspace/context.ts");
    const { blankSlideFor } = await import("../src/deck/schema.ts");
    const user = localClient();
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
