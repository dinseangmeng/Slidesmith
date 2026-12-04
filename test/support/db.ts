import { handle } from "../../src/app.ts";
import { closeDb, db } from "../../src/db/client.ts";
import { migrate } from "../../src/db/migrate.ts";
import { ensureLocalWorkspace, LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "../../src/workspace/local.ts";

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "";

export const hasTestDatabase = Boolean(testDatabaseUrl);

export async function prepareDatabase() {
  process.env.DATABASE_URL = testDatabaseUrl;
  await migrate();
  await resetDatabase();
}

export async function resetDatabase() {
  await db()`truncate users, workspaces, workspace_members, brand_styles, decks, uploads, jobs, worker_heartbeats restart identity cascade`;
  await ensureLocalWorkspace();
}

export async function shutdownDatabase() {
  await closeDb();
}

export type Client = { cookie: string; userId: string; workspaceId: string };

export function localClient(): Client {
  return { cookie: "", userId: LOCAL_USER_ID, workspaceId: LOCAL_WORKSPACE_ID };
}

export async function call(method: string, path: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return handle(new Request(`http://localhost:3030${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }));
}
