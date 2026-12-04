import { config } from "../config.ts";
import { claimNextJob, failStaleJobs, repairDecksWithoutJobs } from "./queue.ts";
import { beatWorker, currentWorkerId, retireWorker } from "./heartbeat.ts";
import { runJob } from "./runner.ts";
import { recordError } from "../ops/log.ts";

const HEARTBEAT_MS = 5_000;

export type WorkerLoop = {
  id: string;
  stop: () => Promise<void>;
};

export async function startWorkerLoop(options: { retireOnStop?: boolean } = {}): Promise<WorkerLoop> {
  const id = currentWorkerId();
  const running = new Set<Promise<void>>();
  let stopping = false;

  const tick = async () => {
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
  };

  const stale = await failStaleJobs();
  if (stale) console.log(`[worker] marked ${stale} interrupted job(s) as failed`);
  const repaired = await repairDecksWithoutJobs();
  if (repaired) console.log(`[worker] moved ${repaired} interrupted deck(s) out of a running status`);
  await beatWorker();
  console.log(`[worker] started, concurrency ${config.worker.concurrency}`);

  const loop = setInterval(() => {
    tick().catch((e) => console.error(`[worker] poll failed: ${(e as Error).message}`));
  }, config.worker.pollMs);
  const heartbeat = setInterval(() => {
    beatWorker()
      .then(() => failStaleJobs())
      .catch((e) => console.error(`[worker] heartbeat failed: ${(e as Error).message}`));
  }, HEARTBEAT_MS);
  tick().catch((e) => console.error(`[worker] poll failed: ${(e as Error).message}`));

  return {
    id,
    stop: async () => {
      if (stopping) return;
      stopping = true;
      clearInterval(loop);
      clearInterval(heartbeat);
      await Promise.allSettled([...running]);
      if (options.retireOnStop !== false) await retireWorker();
    },
  };
}
