import { requestStop } from "../agent/supervisor.ts";
import { runWithContext } from "../auth/context.ts";
import { createSession, deleteSession } from "../auth/sessions.ts";
import { getDeck, onDeckEvent } from "../deck/store.ts";
import { jobHandlers } from "./handlers.ts";
import { finishJob, isCancelRequested, saveProgress, type JobRecord, type WorkerJobType } from "./queue.ts";

const PRINT_SESSION_MS = 30 * 60_000;
const PROGRESS_THROTTLE_MS = 700;
const CANCEL_POLL_MS = 1500;

export async function runJob(job: JobRecord): Promise<void> {
  const deckId = job.deckId;
  if (!deckId) {
    await finishJob(job.id, { error: "Job has no deck" });
    return;
  }
  const costBefore = (await getDeck(deckId).catch(() => null))?.usage.cost ?? 0;
  let lastProgressAt = 0;
  const offEvents = onDeckEvent(deckId, (event) => {
    if (event.type !== "progress") return;
    const now = Date.now();
    const final = event.done >= event.total;
    if (!final && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
    lastProgressAt = now;
    saveProgress(job.id, { stage: event.stage, done: event.done, total: event.total, message: event.message }).catch(() => {});
  });
  const cancelTimer = setInterval(() => {
    isCancelRequested(job.id)
      .then((requested) => requested && requestStop(deckId))
      .catch(() => {});
  }, CANCEL_POLL_MS);
  const printToken = job.userId ? await createSession(job.userId, PRINT_SESSION_MS) : undefined;
  try {
    const handler = jobHandlers[job.type as WorkerJobType];
    if (!handler) throw new Error(`No worker handler for ${job.type}`);
    const outcome = await runWithContext({ userId: job.userId ?? "", workspaceId: job.workspaceId, printToken }, () => handler({ ...job, deckId }));
    const costAfter = (await getDeck(deckId).catch(() => null))?.usage.cost ?? costBefore;
    const aiCost = Math.max(0, costAfter - costBefore);
    await finishJob(job.id, { result: outcome.result, aiCost });
  } catch (e) {
    const costAfter = (await getDeck(deckId).catch(() => null))?.usage.cost ?? costBefore;
    const aiCost = Math.max(0, costAfter - costBefore);
    await finishJob(job.id, { error: (e as Error).message.slice(0, 2000), aiCost });
  } finally {
    offEvents();
    clearInterval(cancelTimer);
    if (printToken) await deleteSession(printToken).catch(() => {});
  }
}
