import { config } from "../config.ts";
import { db } from "../db/client.ts";

export type AuthUser = { id: string; email: string; displayName: string; emailVerified: boolean };
export type Identity = { user: AuthUser; workspace: { id: string; name: string } };

export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

export async function createSession(userId: string, ttlMs = config.auth.sessionTtlDays * 86_400_000): Promise<string> {
  const token = newToken();
  await db()`insert into sessions (user_id, token_hash, expires_at) values (${userId}, ${hashToken(token)}, ${new Date(Date.now() + ttlMs)})`;
  return token;
}

export async function deleteSession(token: string) {
  await db()`delete from sessions where token_hash = ${hashToken(token)}`;
}

export async function deleteExpiredSessions() {
  await db()`delete from sessions where expires_at < now()`;
}

export async function identityForToken(token: string): Promise<Identity | null> {
  const rows = await db()`
    select u.id as user_id, u.email, u.display_name, u.email_verified_at, w.id as workspace_id, w.name as workspace_name
    from sessions s
    join users u on u.id = s.user_id
    join workspace_members m on m.user_id = u.id
    join workspaces w on w.id = m.workspace_id
    where s.token_hash = ${hashToken(token)} and s.expires_at > now() and u.suspended_at is null
    order by (w.kind = 'personal') desc, m.created_at asc
    limit 1`;
  const row = rows[0];
  if (!row) return null;
  return { user: { id: row.user_id, email: row.email, displayName: row.display_name, emailVerified: Boolean(row.email_verified_at) }, workspace: { id: row.workspace_id, name: row.workspace_name } };
}

export async function identityForUser(tx: ReturnType<typeof db>, userId: string): Promise<Identity | null> {
  const rows = await tx`
    select u.id as user_id, u.email, u.display_name, u.email_verified_at, w.id as workspace_id, w.name as workspace_name
    from users u
    join workspace_members m on m.user_id = u.id
    join workspaces w on w.id = m.workspace_id
    where u.id = ${userId}
    order by (w.kind = 'personal') desc, m.created_at asc
    limit 1`;
  const row = rows[0];
  if (!row) return null;
  return { user: { id: row.user_id, email: row.email, displayName: row.display_name, emailVerified: Boolean(row.email_verified_at) }, workspace: { id: row.workspace_id, name: row.workspace_name } };
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

export function sessionCookie(token: string, maxAgeSeconds = config.auth.sessionTtlDays * 86_400): string {
  const parts = [`${config.auth.cookieName}=${encodeURIComponent(token)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
  if (config.auth.cookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearedSessionCookie(): string {
  return sessionCookie("", 0);
}

export async function identityForRequest(req: Request): Promise<{ identity: Identity; token: string } | null> {
  const token = readCookie(req, config.auth.cookieName);
  if (!token) return null;
  const identity = await identityForToken(token);
  return identity ? { identity, token } : null;
}
