import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { runWithContext } from "../src/auth/context.ts";
import { config } from "../src/config.ts";
import { normalizeStoredDeck } from "../src/deck/schema.ts";
import { deckDir } from "../src/deck/store.ts";
import { enqueueJob } from "../src/jobs/queue.ts";
import { assertStyleAccess, registerDeck, registerStyle } from "../src/workspace/access.ts";
import { call, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient, type Client } from "./support/db.ts";

const deckId = `ownership-test-${crypto.randomUUID().slice(0, 8)}`;
const styleId = `ownership-style-${crypto.randomUUID().slice(0, 8)}`;

describe.skipIf(!hasTestDatabase)("workspace ownership", () => {
  let alice: Client;
  let bob: Client;

  beforeAll(prepareDatabase);
  beforeEach(async () => {
    await resetDatabase();
    alice = await signUpClient("alice@example.com");
    bob = await signUpClient("bob@example.com");
    await mkdir(deckDir(deckId), { recursive: true });
    await Bun.write(join(deckDir(deckId), "deck.json"), JSON.stringify(normalizeStoredDeck({ id: deckId, title: "Alice deck", styleId })));
    await registerStyle({ id: styleId, workspaceId: alice.workspaceId, userId: alice.userId, name: "Alice style" });
    await registerDeck({ id: deckId, workspaceId: alice.workspaceId, userId: alice.userId, title: "Alice deck", styleId });
  });
  afterAll(async () => {
    await rm(join(config.dataDir, "decks", deckId), { recursive: true, force: true });
    await shutdownDatabase();
  });

  test("the owner can read their deck and sees it in the list", async () => {
    expect((await call("GET", `/api/decks/${deckId}`, { cookie: alice.cookie })).status).toBe(200);
    const list = (await (await call("GET", "/api/decks", { cookie: alice.cookie })).json()) as { id: string }[];
    expect(list.map((d) => d.id)).toContain(deckId);
  });

  test("another workspace cannot see the deck in lists", async () => {
    const list = (await (await call("GET", "/api/decks", { cookie: bob.cookie })).json()) as { id: string }[];
    expect(list.map((d) => d.id)).not.toContain(deckId);
  });

  test("another workspace gets 404 on every deck route", async () => {
    const attempts: [string, string, unknown?][] = [
      ["GET", `/api/decks/${deckId}`],
      ["PUT", `/api/decks/${deckId}`, {}],
      ["DELETE", `/api/decks/${deckId}`],
      ["POST", `/api/decks/${deckId}/outline`, {}],
      ["POST", `/api/decks/${deckId}/write`, {}],
      ["POST", `/api/decks/${deckId}/images`, {}],
      ["POST", `/api/decks/${deckId}/export`, { format: "pptx" }],
      ["POST", `/api/decks/${deckId}/restyle`, { styleId }],
      ["POST", `/api/decks/${deckId}/agent`, { message: "hi" }],
      ["GET", `/api/decks/${deckId}/events`],
      ["GET", `/api/decks/${deckId}/files/images/x.png`],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, { cookie: bob.cookie, body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await call("GET", `/api/decks/${deckId}`, { cookie: alice.cookie })).status).toBe(200);
  });

  test("another workspace cannot see or use the style", async () => {
    const list = (await (await call("GET", "/api/styles", { cookie: bob.cookie })).json()) as { id: string }[];
    expect(list.map((s) => s.id)).not.toContain(styleId);
    expect((await call("GET", `/api/styles/${styleId}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await call("DELETE", `/api/styles/${styleId}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await call("PUT", `/api/styles/${styleId}/profile`, { cookie: bob.cookie, body: {} })).status).toBe(404);
  });

  test("a deck cannot be created or planned with another workspace's style", async () => {
    const form = new FormData();
    form.set("title", "Stolen style");
    form.set("styleId", styleId);
    const created = await new Request("http://localhost:3030/api/decks", { method: "POST", headers: { cookie: bob.cookie }, body: form });
    const { handle } = await import("../src/app.ts");
    expect((await handle(created)).status).toBe(404);
    const planForm = new FormData();
    planForm.set("styleId", styleId);
    planForm.set("prompt", "anything");
    expect((await handle(new Request("http://localhost:3030/api/decks/plan", { method: "POST", headers: { cookie: bob.cookie }, body: planForm }))).status).toBe(404);
  });

  test("code running for a workspace cannot reach another workspace's style", async () => {
    await expect(runWithContext({ userId: bob.userId, workspaceId: bob.workspaceId }, () => assertStyleAccess(styleId))).rejects.toThrow("Style not found");
    await runWithContext({ userId: alice.userId, workspaceId: alice.workspaceId }, () => assertStyleAccess(styleId));
  });

  test("jobs are only visible inside their workspace", async () => {
    const job = await enqueueJob({ workspaceId: alice.workspaceId, userId: alice.userId, deckId, type: "outline" });
    expect((await call("GET", `/api/jobs/${job.id}`, { cookie: alice.cookie })).status).toBe(200);
    expect((await call("GET", `/api/jobs/${job.id}`, { cookie: bob.cookie })).status).toBe(404);
    const bobJobs = (await (await call("GET", "/api/jobs", { cookie: bob.cookie })).json()) as unknown[];
    expect(bobJobs).toEqual([]);
  });

  test("deleting a deck that is busy is refused", async () => {
    await enqueueJob({ workspaceId: alice.workspaceId, userId: alice.userId, deckId, type: "write" });
    expect((await call("DELETE", `/api/decks/${deckId}`, { cookie: alice.cookie })).status).toBe(409);
  });
});
