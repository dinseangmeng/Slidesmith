import { db } from "../db/client.ts";
import { fail, json, type AppContext } from "../http.ts";
import { workerAlive } from "../jobs/heartbeat.ts";
import { mailConfigured } from "../mail/mailer.ts";
import { activeApiKey } from "../settings.ts";
import { findSoffice } from "../util/exec.ts";

function clampLimit(raw: string | null, fallback: number, max: number): number {
  const n = Number(raw ?? fallback);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export async function adminRoute({ url, parts, method: m }: AppContext): Promise<Response | null> {
  if (parts[1] !== "admin") return null;
  const sql = db();

  if (parts[2] === "overview" && parts.length === 3 && m === "GET") {
    const [counts] = await sql`
      select
        (select count(*) from jobs where status in ('queued', 'running'))::int as active_jobs,
        (select count(*) from jobs where status = 'failed' and created_at > now() - interval '1 day')::int as failed_jobs_1d,
        (select coalesce(sum(ai_cost), 0) from jobs where created_at > now() - interval '30 days')::float as ai_cost_30d,
        (select count(*) from error_events where created_at > now() - interval '1 day')::int as errors_1d`;
    const [lastBackup] = await sql`select finished_at, ok, size_bytes, offsite, error from backup_runs where kind = 'backup' order by started_at desc limit 1`;
    const [lastRestore] = await sql`select finished_at, ok, error from backup_runs where kind = 'restore_test' order by started_at desc limit 1`;
    return json({
      ...counts,
      backup: {
        lastAt: lastBackup?.finished_at ?? null,
        ok: lastBackup ? Boolean(lastBackup.ok) : null,
        sizeBytes: lastBackup?.size_bytes ? Number(lastBackup.size_bytes) : null,
        offsite: lastBackup?.offsite ?? null,
        error: lastBackup?.error ?? null,
        restoreTestAt: lastRestore?.finished_at ?? null,
        restoreTestOk: lastRestore ? Boolean(lastRestore.ok) : null,
      },
      system: { ai: Boolean(activeApiKey()), libreoffice: Boolean(findSoffice()), mail: mailConfigured(), worker: await workerAlive() },
    });
  }

  if (parts[2] === "jobs" && parts.length === 3 && m === "GET") {
    const status = url.searchParams.get("status");
    const limit = clampLimit(url.searchParams.get("limit"), 50, 200);
    const rows = await sql`
      select j.id, j.type, j.status, j.error, j.ai_cost::float as ai_cost, j.created_at, j.finished_at
      from jobs j
      where ${status && ["queued", "running", "succeeded", "failed"].includes(status) ? sql`j.status = ${status}` : sql`true`}
      order by j.created_at desc limit ${limit}`;
    return json(rows.map((r: Record<string, unknown>) => ({ id: r.id, type: r.type, status: r.status, error: r.error, aiCost: r.ai_cost, createdAt: r.created_at, finishedAt: r.finished_at })));
  }

  if (parts[2] === "errors" && parts.length === 3 && m === "GET") {
    const limit = clampLimit(url.searchParams.get("limit"), 50, 200);
    const rows = await sql`select id, created_at, source, message, stack, path, request_id from error_events order by id desc limit ${limit}`;
    return json(rows.map((r: Record<string, unknown>) => ({ id: r.id, createdAt: r.created_at, source: r.source, message: r.message, stack: r.stack, path: r.path, requestId: r.request_id })));
  }

  return fail("Not found", 404);
}
