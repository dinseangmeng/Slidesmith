import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../src/db/client.ts";
import { blankSlideFor, normalizeStoredDeck } from "../src/deck/schema.ts";
import { deckDir, getDeck } from "../src/deck/store.ts";
import { beatWorker, currentWorkerId, forgetWorkerCache, workerAlive } from "../src/jobs/heartbeat.ts";
import { activeJobType, enqueueJob, failStaleJobs, getJob, repairDecksWithoutJobs, requestCancel } from "../src/jobs/queue.ts";
import { INTERRUPTED_JOB_ERROR } from "../src/jobs/repair.ts";
import { registerDeck } from "../src/workspace/access.ts";
import { hasTestDatabase, localClient, prepareDatabase, resetDatabase, shutdownDatabase, type Client } from "./support/db.ts";

const suffix = crypto.randomUUID().slice(0, 8);
const deckIds = [`worker-alive-a-${suffix}`, `worker-alive-b-${suffix}`, `worker-alive-c-${suffix}`, `worker-alive-d-${suffix}`];

async function writeDeck(id: string, patch: Record<string, unknown> = {}) {
  await mkdir(deckDir(id), { recursive: true });
  const deck = { id, title: id, styleId: "s", status: "draft", slides: [], ...patch };
  await Bun.write(join(deckDir(id), "deck.json"), JSON.stringify(normalizeStoredDeck(deck)));
}

function slides(n: number) {
  return Array.from({ length: n }, (_, i) => ({ ...blankSlideFor("bullets", "16:9"), id: `s${i}`, title: `Slide ${i}` }));
}

describe.skipIf(!hasTestDatabase)("worker liveness", () => {
  let owner: Client;

  beforeAll(prepareDatabase);
  beforeEach(async () => {
    await resetDatabase();
    forgetWorkerCache();
    owner = localClient();
    for (const id of deckIds) {
      await writeDeck(id);
      await registerDeck({ id, workspaceId: owner.workspaceId, userId: owner.userId, title: id, styleId: "s" });
    }
  });
  afterAll(async () => {
    for (const id of deckIds) await rm(deckDir(id), { recursive: true, force: true });
    await shutdownDatabase();
  });

  test("no heartbeat means no worker, a fresh heartbeat means one is alive", async () => {
    expect(await workerAlive()).toBe(false);
    await beatWorker();
    forgetWorkerCache();
    expect(await workerAlive()).toBe(true);
  });

  test("an old heartbeat no longer counts as a live worker", async () => {
    await db()`insert into worker_heartbeats (id, heard_at) values ('dead-worker', now() - interval '1 minute')`;
    forgetWorkerCache();
    expect(await workerAlive()).toBe(false);
  });

  test("stopping a queued job frees the deck instead of leaving it waiting", async () => {
    const job = await enqueueJob({ workspaceId: owner.workspaceId, userId: owner.userId, deckId: deckIds[0]!, type: "agent", payload: { message: "hi" } });
    expect(await activeJobType(deckIds[0]!)).toBe("agent");
    const cancelled = await requestCancel(deckIds[0]!);
    expect(cancelled).toEqual({ queued: 1, running: 0, abandoned: 0 });
    const stored = (await getJob(owner.workspaceId, job.id))!;
    expect(stored.status).toBe("failed");
    expect(stored.error).toBe("Stopped by the author.");
    expect(stored.cancelRequested).toBe(true);
    expect(await activeJobType(deckIds[0]!)).toBeNull();
  });

  test("stopping a job whose worker is alive only asks it to stop", async () => {
    await beatWorker();
    const job = await enqueueJob({ workspaceId: owner.workspaceId, userId: owner.userId, deckId: deckIds[1]!, type: "write", payload: {} });
    await db()`update jobs set status = 'running', started_at = now(), worker_id = ${currentWorkerId()} where id = ${job.id}`;
    const cancelled = await requestCancel(deckIds[1]!);
    expect(cancelled).toEqual({ queued: 0, running: 1, abandoned: 0 });
    const stored = (await getJob(owner.workspaceId, job.id))!;
    expect(stored.status).toBe("running");
    expect(stored.cancelRequested).toBe(true);
  });

  test("stopping a job whose worker is gone ends it and lets the deck be edited", async () => {
    const job = await enqueueJob({ workspaceId: owner.workspaceId, userId: owner.userId, deckId: deckIds[2]!, type: "write", payload: {} });
    await db()`update jobs set status = 'running', started_at = now(), worker_id = 'dead-worker' where id = ${job.id}`;
    await writeDeck(deckIds[2]!, { status: "writing", slides: slides(2) });
    const cancelled = await requestCancel(deckIds[2]!);
    expect(cancelled).toEqual({ queued: 0, running: 0, abandoned: 1 });
    expect((await getJob(owner.workspaceId, job.id))!.status).toBe("failed");
    const deck = (await getDeck(deckIds[2]!))!;
    expect(deck.status).toBe("written");
    expect(deck.error).toBe(INTERRUPTED_JOB_ERROR);
  });

  test("stale jobs are failed and their deck stops looking busy", async () => {
    const job = await enqueueJob({ workspaceId: owner.workspaceId, userId: owner.userId, deckId: deckIds[3]!, type: "write", payload: {} });
    await db()`update jobs set status = 'running', started_at = now(), worker_id = 'dead-worker' where id = ${job.id}`;
    await writeDeck(deckIds[3]!, { status: "writing", slides: slides(3) });
    expect(await failStaleJobs()).toBe(1);
    const deck = (await getDeck(deckIds[3]!))!;
    expect(deck.status).toBe("written");
    expect(deck.error).toBe(INTERRUPTED_JOB_ERROR);
  });

  test("a deck left running without a job is repaired at worker start", async () => {
    await writeDeck(deckIds[0]!, { status: "outlining", outline: [{ id: "o1", title: "One", bullets: [], layout: "bullets" }] });
    expect(await repairDecksWithoutJobs()).toBe(1);
    const deck = (await getDeck(deckIds[0]!))!;
    expect(deck.status).toBe("outlined");
    expect(deck.error).toBe(INTERRUPTED_JOB_ERROR);
    expect(await repairDecksWithoutJobs()).toBe(0);
  });

  test("interrupted writing and imaging settle where they stopped", async () => {
    await writeDeck(deckIds[0]!, { status: "writing", slides: slides(2) });
    await writeDeck(deckIds[1]!, { status: "imaging", slides: slides(2) });
    await writeDeck(deckIds[2]!, { status: "outlining" });
    expect(await repairDecksWithoutJobs()).toBe(3);
    expect((await getDeck(deckIds[0]!))!.status).toBe("written");
    expect((await getDeck(deckIds[0]!))!.error).toBe(INTERRUPTED_JOB_ERROR);
    expect((await getDeck(deckIds[1]!))!.status).toBe("ready");
    expect((await getDeck(deckIds[2]!))!.status).toBe("draft");
  });

  test("a deck that is not mid-job is left alone", async () => {
    await writeDeck(deckIds[0]!, { status: "ready", slides: slides(1) });
    expect(await repairDecksWithoutJobs()).toBe(0);
    expect((await getDeck(deckIds[0]!))!.error).toBeNull();
  });
});
