import { db } from "../db/client.ts";
import { hashToken, newToken } from "./sessions.ts";

export type TokenKind = "verify_email" | "reset_password";

const TTL_MS: Record<TokenKind, number> = { verify_email: 3 * 86_400_000, reset_password: 60 * 60_000 };

export async function createAuthToken(userId: string, kind: TokenKind): Promise<string> {
  await db()`update auth_tokens set used_at = now() where user_id = ${userId} and kind = ${kind} and used_at is null`;
  const token = newToken();
  await db()`insert into auth_tokens (user_id, kind, token_hash, expires_at) values (${userId}, ${kind}, ${hashToken(token)}, ${new Date(Date.now() + TTL_MS[kind])})`;
  return token;
}

export async function consumeAuthToken(token: unknown, kind: TokenKind): Promise<string | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const rows = await db()`
    update auth_tokens set used_at = now()
    where token_hash = ${hashToken(token)} and kind = ${kind} and used_at is null and expires_at > now()
    returning user_id`;
  return rows[0]?.user_id ?? null;
}
