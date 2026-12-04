import { db, isUniqueViolation } from "../db/client.ts";
import { HttpError } from "../http.ts";
import { WORKER_HEARTBEAT_STALE_MS, currentWorkerId } from "./heartbeat.ts";
import { repairInterruptedDeck } from "./repair.ts";

export const JOB_TYPES = ["outline", "write", "images", "comments", "deck-comments", "agent", "export", "regenerate", "slide-comments", "layout", "plan", "style"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const INLINE_JOB_TYPES = ["regenerate", "slide-comments", "layout", "plan", "style"] as const;
export type InlineJobType = (typeof INLINE_JOB_TYPES)[number];
export type WorkerJobType = Exclude<JobType, InlineJobType>;
export type JobStatus = "queued" | "running" | "succeeded" | "failed";

export type JobProgress = { stage: string; done: number; total: number; message?: string };

export type JobRecord = {
  id: string;
  workspaceId: string;
  userId: string | null;
  deckId: string | null;
  type: JobType;
  status: JobStatus;
  payload: Record<string, unknown>;
  progress: JobProgress | null;
  result: Record<string, unknown> | null;
  error: string | null;
  cancelRequested: boolean;
  aiCost: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type Row = Record<string, any>;

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function asObject(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined) return null;
  const parsed = typeof v === "string" ? JSON.parse(v) : v;
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
}

export function toJob(row: Row): JobRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    deckId: row.deck_id,
    type: row.type,
    status: row.status,
    payload: asObject(row.payload) ?? {},
    progress: asObject(row.progress) as JobProgress | null,
    result: asObject(row.result),
    error: row.error,
    cancelRequested: Boolean(row.cancel_requested),
    aiCost: Number(row.ai_cost ?? 0),
    createdAt: iso(row.created_at)!,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

export type EnqueueInput = {
  workspaceId: string;
  userId: string | null;
  deckId: string | null;
  type: JobType;
  payload?: Record<string, unknown>;
  startNow?: boolean;
};

export async function enqueueJob(input: EnqueueInput): Promise<JobRecord> {
  try {
    const rows = await db()`
      insert into jobs (id, workspace_id, user_id, deck_id, type, payload, status, started_at)
      values (${crypto.randomUUID()}, ${input.workspaceId}, ${input.userId}, ${input.deckId}, ${input.type}, ${JSON.stringify(input.payload ?? {})}::text::jsonb, ${input.startNow ? "running" : "queued"}, ${input.startNow ? new Date() : null})
      returning *`;
    return toJob(rows[0]);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, "This deck is busy with another job");
    throw e;
  }
}

export async function claimNextJob(): Promise<JobRecord | null> {
  const workerId = currentWorkerId();
  const rows = await db()`
    update jobs set status = 'running', started_at = now(), worker_id = ${workerId}
    where id = (select id from jobs where status = 'queued' order by created_at limit 1 for update skip locked)
    returning *`;
  return rows[0] ? toJob(rows[0]) : null;
}

export async function saveProgress(jobId: string, progress: JobProgress) {
  await db()`update jobs set progress = ${JSON.stringify(progress)}::text::jsonb where id = ${jobId}`;
}

export async function finishJob(jobId: string, outcome: { error?: string | null; result?: Record<string, unknown> | null; aiCost?: number }) {
  await db()`
    update jobs set
      status = ${outcome.error ? "failed" : "succeeded"},
      error = ${outcome.error ?? null},
      result = ${outcome.result ? JSON.stringify(outcome.result) : null}::text::jsonb,
      ai_cost = ${outcome.aiCost ?? 0},
      finished_at = now()
    where id = ${jobId} and status in ('queued', 'running')`;
}

export async function failStaleJobs(scope: "worker" | "inline" = "worker"): Promise<number> {
  const inline = [...INLINE_JOB_TYPES] as string[];
  const cutoff = new Date(Date.now() - WORKER_HEARTBEAT_STALE_MS);
  const rows = await db()`
    select j.id, j.type, j.deck_id from jobs j
    where j.status = 'running'
      and (j.worker_id is null or not exists (select 1 from worker_heartbeats h where h.id = j.worker_id and h.heard_at > ${cutoff}))`;
  const stale = rows.filter((row: { type: string }) => (scope === "inline") === inline.includes(row.type));
  for (const row of stale) {
    await finishJob(row.id, { error: scope === "inline" ? "The server restarted before this finished" : "The worker stopped before this job finished" });
    if (row.deck_id && !(await activeJob(row.deck_id))) await repairInterruptedDeck(row.deck_id);
  }
  return stale.length;
}

export async function repairDecksWithoutJobs(): Promise<number> {
  const rows = await db()`
    select id from decks d
    where not exists (select 1 from jobs j where j.deck_id = d.id and j.status in ('queued', 'running'))`;
  let repaired = 0;
  for (const row of rows) if (await repairInterruptedDeck(row.id)) repaired++;
  return repaired;
}

export async function activeJob(deckId: string): Promise<{ id: string; type: JobType; status: JobStatus } | null> {
  const rows = await db()`select id, type, status from jobs where deck_id = ${deckId} and status in ('queued', 'running') limit 1`;
  return rows[0] ?? null;
}

export async function activeJobType(deckId: string): Promise<string | null> {
  return (await activeJob(deckId))?.type ?? null;
}

export async function requireIdleDeck(deckId: string) {
  const job = await activeJob(deckId);
  if (job) throw new HttpError(409, `This deck is busy (${job.type})`);
}

export async function getJob(workspaceId: string, jobId: string): Promise<JobRecord | null> {
  if (!/^[0-9a-f-]{36}$/.test(jobId)) return null;
  const rows = await db()`select * from jobs where id = ${jobId} and workspace_id = ${workspaceId}`;
  return rows[0] ? toJob(rows[0]) : null;
}

export async function latestJobForDeck(deckId: string): Promise<JobRecord | null> {
  const rows = await db()`select * from jobs where deck_id = ${deckId} order by created_at desc limit 1`;
  return rows[0] ? toJob(rows[0]) : null;
}

export async function listJobs(workspaceId: string, limit = 50): Promise<JobRecord[]> {
  const rows = await db()`select * from jobs where workspace_id = ${workspaceId} order by created_at desc limit ${Math.min(Math.max(limit, 1), 200)}`;
  return rows.map(toJob);
}

export async function requestCancel(deckId: string): Promise<{ queued: number; running: number; abandoned: number }> {
  const sql = db();
  const inline = [...INLINE_JOB_TYPES] as string[];
  const cutoff = new Date(Date.now() - WORKER_HEARTBEAT_STALE_MS);
  const queued = await sql`
    update jobs set status = 'failed', cancel_requested = true, error = 'Stopped by the author.', finished_at = now()
    where deck_id = ${deckId} and status = 'queued'
    returning id`;
  const orphaned = await sql`
    select id from jobs
    where deck_id = ${deckId} and status = 'running' and type not in ${sql(inline)}
      and (worker_id is null or not exists (select 1 from worker_heartbeats h where h.id = jobs.worker_id and h.heard_at > ${cutoff}))`;
  const abandoned = orphaned.length
    ? await sql`
        update jobs set status = 'failed', cancel_requested = true, error = 'Stopped by the author.', finished_at = now()
        where id in ${sql(orphaned.map((row: { id: string }) => row.id))}
        returning id`
    : [];
  const running = await sql`
    update jobs set cancel_requested = true
    where deck_id = ${deckId} and status = 'running'
    returning id`;
  if (!(await activeJob(deckId))) await repairInterruptedDeck(deckId);
  return { queued: queued.length, running: running.length, abandoned: abandoned.length };
}

export async function isCancelRequested(jobId: string): Promise<boolean> {
  const rows = await db()`select cancel_requested from jobs where id = ${jobId}`;
  return Boolean(rows[0]?.cancel_requested);
}
