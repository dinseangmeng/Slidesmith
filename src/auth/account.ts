import { db } from "../db/client.ts";
import { deleteDeck } from "../deck/store.ts";
import { HttpError } from "../http.ts";
import { deleteStyle } from "../store.ts";
import { checkPassword, cleanDisplayName } from "./users.ts";
import type { Identity } from "./sessions.ts";

export type AccountExtras = { emailVerified: boolean };

export async function accountExtras(userId: string): Promise<AccountExtras> {
  const [row] = await db()`
    select (u.email_verified_at is not null) as verified
    from users u where u.id = ${userId}`;
  return { emailVerified: Boolean(row?.verified) };
}

export async function updateDisplayName(identity: Identity, raw: unknown): Promise<string> {
  const name = cleanDisplayName(raw, identity.user.email);
  await db()`update users set display_name = ${name} where id = ${identity.user.id}`;
  return name;
}

async function passwordMatches(userId: string, given: unknown): Promise<boolean> {
  const [row] = await db()`select password_hash from users where id = ${userId}`;
  if (!row?.password_hash || typeof given !== "string") return false;
  return Bun.password.verify(given.slice(0, 128), row.password_hash).catch(() => false);
}

export async function changePassword(identity: Identity, currentPassword: unknown, nextPassword: unknown, keepToken: string | null) {
  const next = checkPassword(nextPassword);
  if (!(await passwordMatches(identity.user.id, currentPassword))) throw new HttpError(403, "Your current password is not correct");
  await db()`update users set password_hash = ${await Bun.password.hash(next)} where id = ${identity.user.id}`;
  if (keepToken) {
    const { hashToken } = await import("./sessions.ts");
    await db()`delete from sessions where user_id = ${identity.user.id} and token_hash <> ${hashToken(keepToken)}`;
  }
}

export async function deleteAccount(identity: Identity, input: { confirmEmail: unknown; password: unknown }) {
  const sql = db();
  if (typeof input.confirmEmail !== "string" || input.confirmEmail.trim().toLowerCase() !== identity.user.email.toLowerCase()) {
    throw new HttpError(400, "Type your email address to confirm");
  }
  if (!(await passwordMatches(identity.user.id, input.password))) throw new HttpError(403, "Your password is not correct");
  const workspaceId = identity.workspace.id;
  const busy = await sql`select 1 from jobs where workspace_id = ${workspaceId} and status in ('queued', 'running') limit 1`;
  if (busy.length) throw new HttpError(409, "A job is still running. Wait for it to finish, then try again.");

  const decks = await sql`select id from decks where workspace_id = ${workspaceId}`;
  const styles = await sql`select id from brand_styles where workspace_id = ${workspaceId}`;
  for (const d of decks) await deleteDeck(d.id);
  for (const s of styles) await deleteStyle(s.id);
  await sql.begin(async (tx) => {
    await tx`delete from decks where workspace_id = ${workspaceId}`;
    await tx`delete from brand_styles where workspace_id = ${workspaceId}`;
    await tx`delete from uploads where workspace_id = ${workspaceId}`;
    await tx`update workspaces set name = 'Deleted workspace' where id = ${workspaceId}`;
    await tx`delete from users where id = ${identity.user.id}`;
  });
}
