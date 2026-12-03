import { getSettings } from "../settings.ts";
import { config } from "../config.ts";
import { db, isUniqueViolation } from "../db/client.ts";
import { HttpError } from "../http.ts";
import type { Identity } from "./sessions.ts";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const dummyHash = await Bun.password.hash("not-a-real-password");

export function normalizeEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) throw new HttpError(400, "Enter a valid email address");
  return email;
}

export function canonicalEmail(email: string): string {
  const [local = "", domain = ""] = email.trim().toLowerCase().split("@");
  const withoutTag = local.split("+")[0]!;
  if (domain === "gmail.com" || domain === "googlemail.com") return `${withoutTag.replaceAll(".", "")}@gmail.com`;
  return `${withoutTag}@${domain}`;
}

export function checkPassword(raw: unknown): string {
  const password = typeof raw === "string" ? raw : "";
  if (password.length < config.auth.minPasswordLength) throw new HttpError(400, `Password must be at least ${config.auth.minPasswordLength} characters`);
  if (password.length > 128) throw new HttpError(400, "Password must be at most 128 characters");
  return password;
}

export function cleanDisplayName(raw: unknown, email: string): string {
  const name = typeof raw === "string" ? raw.trim().slice(0, 80) : "";
  return name || email.split("@")[0]!;
}

export async function insertUserWithWorkspace(tx: ReturnType<typeof db>, input: { email: string; passwordHash: string; displayName: string; emailVerified?: boolean }): Promise<Identity> {
  const verifiedAt = input.emailVerified ? new Date() : null;
  const canonical = canonicalEmail(input.email);
  await tx`select pg_advisory_xact_lock(hashtext(${canonical}))`;
  if ((await tx`select 1 from users where email_canonical = ${canonical} limit 1`).length) throw new HttpError(409, "An account with this email already exists");
  const [user] = await tx`insert into users (email, email_canonical, password_hash, display_name, email_verified_at) values (${input.email}, ${canonical}, ${input.passwordHash}, ${input.displayName}, ${verifiedAt}) returning id, email, display_name, email_verified_at`;
  const [workspace] = await tx`insert into workspaces (name, kind) values (${`${input.displayName}'s workspace`}, 'personal') returning id, name`;
  await tx`insert into workspace_members (workspace_id, user_id, role) values (${workspace.id}, ${user.id}, 'owner')`;
  return { user: { id: user.id, email: user.email, displayName: user.display_name, emailVerified: Boolean(user.email_verified_at) }, workspace: { id: workspace.id, name: workspace.name } };
}

export async function createUserWithWorkspace(input: { email: string; passwordHash: string; displayName: string }): Promise<Identity> {
  try {
    return await db().begin((tx) => insertUserWithWorkspace(tx, input));
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, "An account with this email already exists");
    throw e;
  }
}

export async function signUp(input: { email: unknown; password: unknown; displayName: unknown }): Promise<Identity> {
  const email = normalizeEmail(input.email);
  const password = checkPassword(input.password);
  const passwordHash = await Bun.password.hash(password);
  return createUserWithWorkspace({ email, passwordHash, displayName: cleanDisplayName(input.displayName, email) });
}

export async function verifyLogin(input: { email: unknown; password: unknown }): Promise<Identity> {
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password.slice(0, 128) : "";
  const rows = await db()`
    select u.id, u.email, u.display_name, u.password_hash, u.email_verified_at, u.suspended_at, w.id as workspace_id, w.name as workspace_name
    from users u
    join workspace_members m on m.user_id = u.id
    join workspaces w on w.id = m.workspace_id
    where lower(u.email) = ${email}
    order by (w.kind = 'personal') desc, m.created_at asc
    limit 1`;
  const row = rows[0];
  const ok = await Bun.password.verify(password, row?.password_hash ?? dummyHash).catch(() => false);
  if (!row || !row.password_hash || !ok) throw new HttpError(401, "Invalid email or password");
  if (row.suspended_at) throw new HttpError(403, "This account has been suspended. Contact support.");
  return { user: { id: row.id, email: row.email, displayName: row.display_name, emailVerified: Boolean(row.email_verified_at) }, workspace: { id: row.workspace_id, name: row.workspace_name } };
}

export function isAdminEmail(email: string): boolean {
  const lower = email.toLowerCase();
  return config.adminEmails.includes(lower) || getSettings().adminEmails.includes(lower);
}

export function isAdminUser(user: { email: string; emailVerified: boolean }): boolean {
  return user.emailVerified && isAdminEmail(user.email);
}

export function chosenModel(identity: Identity, requested: unknown): string | undefined {
  if (typeof requested !== "string" || !requested.trim()) return undefined;
  return isAdminUser(identity.user) ? requested.trim() : undefined;
}
