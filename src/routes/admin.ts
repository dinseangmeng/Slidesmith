import { isAdminUser } from "../auth/users.ts";
import { db } from "../db/client.ts";
import { fail, json, readJsonBody, type AuthedContext } from "../http.ts";
import { mailConfigured } from "../mail/mailer.ts";
import { getSettings } from "../settings.ts";
import { findSoffice } from "../util/exec.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clampLimit(raw: string | null, fallback: number, max: number): number {
  const n = Number(raw ?? fallback);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export async function adminRoute({ req, url, parts, method: m, identity }: AuthedContext): Promise<Response | null> {
  if (parts[1] !== "admin") return null;
  if (!isAdminUser(identity.user)) return fail("Administrators only", 403);
  const sql = db();

  if (parts[2] === "overview" && parts.length === 3 && m === "GET") {
    const [counts] = await sql`
      select
        (select count(*) from users)::int as users,
        (select count(*) from users where created_at > now() - interval '7 days')::int as new_users_7d,
        (select count(*) from jobs where status in ('queued', 'running'))::int as active_jobs,
        (select count(*) from jobs where status = 'failed' and created_at > now() - interval '1 day')::int as failed_jobs_1d,
        (select coalesce(sum(ai_cost), 0) from jobs where created_at > now() - interval '30 days')::float as ai_cost_30d,
        (select count(*) from error_events where created_at > now() - interval '1 day')::int as errors_1d`;
    const [lastBackup] = await sql`select finished_at, ok, size_bytes, offsite, error from backup_runs where kind = 'backup' order by started_at desc limit 1`;
    const [lastRestore] = await sql`select finished_at, ok, error from backup_runs where kind = 'restore_test' order by started_at desc limit 1`;
    const settings = getSettings();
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
      system: { ai: Boolean(settings.openrouterApiKey), libreoffice: Boolean(findSoffice()), mail: mailConfigured() },
    });
  }

  if (parts[2] === "users" && parts.length === 3 && m === "GET") {
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
    const limit = clampLimit(url.searchParams.get("limit"), 50, 200);
    const pattern = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    const rows = await sql`
      select u.id, u.email, u.display_name, u.created_at, u.email_verified_at, u.suspended_at,
             w.id as workspace_id,
             (select count(*) from jobs j where j.workspace_id = w.id)::int as jobs
      from users u
      join workspace_members wm on wm.user_id = u.id
      join workspaces w on w.id = wm.workspace_id and w.kind = 'personal'
      where ${q ? sql`lower(u.email) like ${pattern} or lower(u.display_name) like ${pattern}` : sql`true`}
      order by u.created_at desc
      limit ${limit}`;
    return json(rows.map((r: Record<string, unknown>) => ({ id: r.id, email: r.email, displayName: r.display_name, createdAt: r.created_at, emailVerified: Boolean(r.email_verified_at), suspended: Boolean(r.suspended_at), workspaceId: r.workspace_id, jobs: r.jobs })));
  }

  if (parts[2] === "users" && parts.length === 5 && parts[4] === "suspend" && m === "POST") {
    const userId = parts[3]!;
    if (!UUID.test(userId)) return fail("Not found", 404);
    if (userId === identity.user.id) return fail("You cannot suspend your own account", 400);
    const body = await readJsonBody<{ suspended?: unknown }>(req, {});
    const suspended = body.suspended !== false;
    const rows = await sql`update users set suspended_at = ${suspended ? new Date() : null} where id = ${userId} returning id`;
    if (!rows.length) return fail("User not found", 404);
    if (suspended) await sql`delete from sessions where user_id = ${userId}`;
    return json({ ok: true, suspended });
  }

  if (parts[2] === "jobs" && parts.length === 3 && m === "GET") {
    const status = url.searchParams.get("status");
    const limit = clampLimit(url.searchParams.get("limit"), 50, 200);
    const rows = await sql`
      select j.id, j.type, j.status, j.error, j.ai_cost::float as ai_cost, j.created_at, j.finished_at, u.email
      from jobs j left join users u on u.id = j.user_id
      where ${status && ["queued", "running", "succeeded", "failed"].includes(status) ? sql`j.status = ${status}` : sql`true`}
      order by j.created_at desc limit ${limit}`;
    return json(rows.map((r: Record<string, unknown>) => ({ id: r.id, type: r.type, status: r.status, error: r.error, aiCost: r.ai_cost, createdAt: r.created_at, finishedAt: r.finished_at, email: r.email })));
  }

  if (parts[2] === "errors" && parts.length === 3 && m === "GET") {
    const limit = clampLimit(url.searchParams.get("limit"), 50, 200);
    const rows = await sql`select id, created_at, source, message, stack, path, request_id from error_events order by id desc limit ${limit}`;
    return json(rows.map((r: Record<string, unknown>) => ({ id: r.id, createdAt: r.created_at, source: r.source, message: r.message, stack: r.stack, path: r.path, requestId: r.request_id })));
  }

  return fail("Not found", 404);
}
