import { handle } from "../../src/app.ts";
import { closeDb, db } from "../../src/db/client.ts";
import { migrate } from "../../src/db/migrate.ts";

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "";

export const hasTestDatabase = Boolean(testDatabaseUrl);

export async function prepareDatabase() {
  process.env.DATABASE_URL = testDatabaseUrl;
  await migrate();
  await resetDatabase();
}

export async function resetDatabase() {
  await db()`truncate users, workspaces, workspace_members, sessions, brand_styles, decks, uploads, jobs restart identity cascade`;
}

export async function shutdownDatabase() {
  await closeDb();
}

export type Client = { cookie: string; userId: string; workspaceId: string; email: string };

export async function call(method: string, path: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return handle(new Request(`http://localhost:3030${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }));
}

export function cookieFrom(res: Response): string {
  const header = res.headers.get("set-cookie") ?? "";
  return header.split(";")[0]!;
}

export async function signUpClient(email: string, password = "correct horse battery"): Promise<Client> {
  const res = await call("POST", "/api/auth/signup", { body: { email, password } });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { user: { id: string }; workspace: { id: string } };
  return { cookie: cookieFrom(res), userId: data.user.id, workspaceId: data.workspace.id, email };
}
