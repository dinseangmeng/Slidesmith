import { config } from "./config.ts";
import { closeDb } from "./db/client.ts";
import { migrate } from "./db/migrate.ts";
import { claimNextJob, failStaleJobs } from "./jobs/queue.ts";
import { runJob } from "./jobs/runner.ts";
import { deleteExpiredSessions } from "./auth/sessions.ts";
import { recordError } from "./ops/log.ts";

process.on("unhandledRejection", (reason) => {
  recordError(reason, { source: "worker" }).catch(() => {});
});

const running = new Set<Promise<void>>();
let stopping = false;

async function tick() {
  while (!stopping && running.size < config.worker.concurrency) {
    const job = await claimNextJob();
    if (!job) return;
    console.log(`[worker] ${job.type} ${job.id} deck ${job.deckId}`);
    const task: Promise<void> = runJob(job)
      .catch((e) => recordError(e, { source: "worker", path: `job ${job.type} ${job.id}` }))
      .finally(() => {
        running.delete(task);
      });
    running.add(task);
  }
}

async function main() {
  await migrate();
  const stale = await failStaleJobs();
  if (stale) console.log(`[worker] marked ${stale} interrupted job(s) as failed`);
  console.log(`[worker] started, concurrency ${config.worker.concurrency}`);
  const loop = setInterval(() => {
    tick().catch((e) => console.error(`[worker] poll failed: ${(e as Error).message}`));
  }, config.worker.pollMs);
  const cleanup = setInterval(() => {
    deleteExpiredSessions().catch(() => {});
  }, 3_600_000);

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(loop);
    clearInterval(cleanup);
    console.log("[worker] stopping, waiting for running jobs");
    await Promise.allSettled([...running]);
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

await main();
