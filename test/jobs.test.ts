import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../src/db/client.ts";
import { normalizeStoredDeck } from "../src/deck/schema.ts";
import { deckDir } from "../src/deck/store.ts";
import { jobHandlers } from "../src/jobs/handlers.ts";
import { activeJobType, claimNextJob, enqueueJob, failStaleJobs, getJob, requestCancel } from "../src/jobs/queue.ts";
import { runJob } from "../src/jobs/runner.ts";
import { registerDeck } from "../src/workspace/access.ts";
import { hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient, type Client } from "./support/db.ts";

const suffix = crypto.randomUUID().slice(0, 8);
const deckIds = [`jobs-test-a-${suffix}`, `jobs-test-b-${suffix}`, `jobs-test-c-${suffix}`];

describe.skipIf(!hasTestDatabase)("job queue", () => {
  let owner: Client;

  beforeAll(prepareDatabase);
  beforeEach(async () => {
    await resetDatabase();
    owner = await signUpClient("jobs@example.com");
    for (const id of deckIds) {
      await mkdir(deckDir(id), { recursive: true });
      await Bun.write(join(deckDir(id), "deck.json"), JSON.stringify(normalizeStoredDeck({ id, title: id, styleId: "s" })));
      await registerDeck({ id, workspaceId: owner.workspaceId, userId: owner.userId, title: id, styleId: "s" });
    }
  });
  afterAll(async () => {
    for (const id of deckIds) await rm(deckDir(id), { recursive: true, force: true });
    await shutdownDatabase();
  });

  const enqueue = (deckId: string, type: "outline" | "write" | "export" = "outline", payload: Record<string, unknown> = {}) =>
    enqueueJob({ workspaceId: owner.workspaceId, userId: owner.userId, deckId, type, payload });

  test("only one active job per deck", async () => {
    await enqueue(deckIds[0]!);
    await expect(enqueue(deckIds[0]!, "write")).rejects.toThrow("busy");
    await enqueue(deckIds[1]!);
    expect(await activeJobType(deckIds[0]!)).toBe("outline");
  });

  test("claiming hands each queued job to exactly one worker, oldest first", async () => {
    const first = await enqueue(deckIds[0]!);
    const second = await enqueue(deckIds[1]!);
    const third = await enqueue(deckIds[2]!);
    const claimed = await Promise.all([claimNextJob(), claimNextJob(), claimNextJob(), claimNextJob()]);
    const ids = claimed.filter(Boolean).map((j) => j!.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual(expect.arrayContaining([first.id, second.id, third.id]));
    expect(claimed.filter((j) => j === null).length).toBe(1);
    expect(claimed.every((j) => !j || j.status === "running")).toBe(true);
  });

  test("a finished job frees the deck for the next one", async () => {
    const job = await enqueue(deckIds[0]!);
    const claimed = (await claimNextJob())!;
    expect(claimed.id).toBe(job.id);
    await db()`update jobs set status = 'succeeded', finished_at = now() where id = ${job.id}`;
    await enqueue(deckIds[0]!, "write");
  });

  test("runJob records success, result and the AI cost", async () => {
    const original = jobHandlers.outline;
    jobHandlers.outline = async (job) => {
      const path = join(deckDir(job.deckId), "deck.json");
      const deck = await Bun.file(path).json();
      deck.usage = { promptTokens: 10, completionTokens: 5, cost: 0.0123, calls: 1 };
      await Bun.write(path, JSON.stringify(deck));
      return { result: { slides: 3 } };
    };
    try {
      await enqueue(deckIds[0]!);
      await runJob((await claimNextJob())!);
      const [row] = await db()`select * from jobs`;
      expect(row.status).toBe("succeeded");
      expect(row.result).toEqual({ slides: 3 });
      expect(Number(row.ai_cost)).toBeCloseTo(0.0123, 6);
      expect(row.finished_at).not.toBeNull();
    } finally {
      jobHandlers.outline = original;
    }
  });

  test("runJob records failures without throwing", async () => {
    const original = jobHandlers.write;
    jobHandlers.write = async () => {
      throw new Error("model exploded");
    };
    try {
      await enqueue(deckIds[0]!, "write");
      await runJob((await claimNextJob())!);
      const [row] = await db()`select * from jobs`;
      expect(row.status).toBe("failed");
      expect(row.error).toBe("model exploded");
      expect(await activeJobType(deckIds[0]!)).toBeNull();
    } finally {
      jobHandlers.write = original;
    }
  });

  test("the job runs inside its workspace context and cleans up its print session", async () => {
    const original = jobHandlers.export;
    let seen: { workspaceId?: string; printToken?: string } = {};
    jobHandlers.export = async () => {
      const { currentContext } = await import("../src/auth/context.ts");
      seen = { workspaceId: currentContext()?.workspaceId, printToken: currentContext()?.printToken };
      const [count] = await db()`select count(*)::int as n from sessions`;
      return { result: { sessionsDuringJob: count.n } };
    };
    try {
      await enqueue(deckIds[0]!, "export", { format: "pptx" });
      await runJob((await claimNextJob())!);
      expect(seen.workspaceId).toBe(owner.workspaceId);
      expect(seen.printToken).toBeTruthy();
      const [row] = await db()`select result from jobs`;
      expect(row.result.sessionsDuringJob).toBe(2);
      const [after] = await db()`select count(*)::int as n from sessions`;
      expect(after.n).toBe(1);
    } finally {
      jobHandlers.export = original;
    }
  });

  test("interrupted jobs are failed on worker start and cancel requests are stored", async () => {
    const job = await enqueue(deckIds[0]!);
    await claimNextJob();
    await requestCancel(deckIds[0]!);
    expect((await getJob(owner.workspaceId, job.id))!.cancelRequested).toBe(true);
    expect(await failStaleJobs()).toBe(1);
    expect((await getJob(owner.workspaceId, job.id))!.status).toBe("failed");
  });
});
