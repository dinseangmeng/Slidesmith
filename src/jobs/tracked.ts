import { getDeck } from "../deck/store.ts";
import { enqueueJob, finishJob, type JobType } from "./queue.ts";

export type TrackedAction = {
  workspaceId: string;
  userId: string | null;
  deckId: string | null;
  type: JobType;
  payload?: Record<string, unknown>;
};

async function deckCost(deckId: string | null): Promise<number> {
  if (!deckId) return 0;
  return (await getDeck(deckId).catch(() => null))?.usage.cost ?? 0;
}

/** Runs an inline AI action as a job row, so it shows in job history with its AI cost and blocks other jobs on the deck. */
export async function runTracked<T>(action: TrackedAction, fn: () => Promise<T>): Promise<T> {
  const job = await enqueueJob({ ...action, startNow: true });
  const before = await deckCost(action.deckId);
  try {
    const value = await fn();
    await finishJob(job.id, { aiCost: Math.max(0, (await deckCost(action.deckId)) - before) });
    return value;
  } catch (e) {
    await finishJob(job.id, { error: (e as Error).message.slice(0, 2000), aiCost: Math.max(0, (await deckCost(action.deckId)) - before) });
    throw e;
  }
}

export type TrackedOutcome = { error?: string | null; aiCost?: number };

export type TrackedHandle = {
  jobId: string;
  cancel: (reason: string) => Promise<void>;
  runInBackground: <T>(fn: () => Promise<T>, outcome?: (value: T) => TrackedOutcome) => void;
};

export async function beginTracked(action: TrackedAction): Promise<TrackedHandle> {
  const job = await enqueueJob({ ...action, startNow: true });
  const settle = (outcome: TrackedOutcome) => finishJob(job.id, { error: outcome.error ? outcome.error.slice(0, 2000) : null, aiCost: outcome.aiCost ?? 0 });
  return {
    jobId: job.id,
    cancel: (reason) => settle({ error: reason }),
    runInBackground: (fn, outcome) => {
      fn()
        .then((value) => settle(outcome?.(value) ?? {}))
        .catch((e: Error) => settle({ error: e.message }))
        .catch((e: Error) => console.error(`[jobs] could not finish job ${job.id}: ${e.message}`));
    },
  };
}
