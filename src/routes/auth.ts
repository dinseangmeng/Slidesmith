import { addStarterStyle } from "../style/library.ts";
import { accountExtras, changePassword, deleteAccount, updateDisplayName } from "../auth/account.ts";
import { clearedSessionCookie, createSession, deleteSession, identityForRequest, readCookie, sessionCookie, type Identity } from "../auth/sessions.ts";
import { consumeAuthToken, createAuthToken } from "../auth/tokens.ts";
import { checkPassword, isAdminUser, normalizeEmail, signUp, verifyLogin } from "../auth/users.ts";
import { config } from "../config.ts";
import { db } from "../db/client.ts";
import { fail, json, readJsonBody, type RouteContext } from "../http.ts";
import { actionMail, mailConfigured, sendMail } from "../mail/mailer.ts";
import { hit } from "../ops/ratelimit.ts";

export async function publicIdentity(identity: Identity) {
  const extras = await accountExtras(identity.user.id);
  return { user: { ...identity.user, ...extras, isAdmin: isAdminUser({ email: identity.user.email, emailVerified: extras.emailVerified }) }, workspace: identity.workspace, emailRequired: mailConfigured() };
}

function limited(key: string, max: number, windowMs: number): Response | null {
  const result = hit(key, max, windowMs);
  if (result.ok) return null;
  return json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429, { "Retry-After": String(result.retryAfterSeconds) });
}

export async function sendVerificationEmail(identity: Identity) {
  const token = await createAuthToken(identity.user.id, "verify_email");
  const url = `${config.appOrigin}/verify-email?token=${encodeURIComponent(token)}`;
  await sendMail(actionMail(identity.user.email, "Confirm your email for Slidesmith", "Confirm your email address to finish setting up your account.", "Confirm email", url, "If you did not create this account you can ignore this message. The link works for 3 days."));
}

export async function authRoute({ req, parts, method: m, ip }: RouteContext): Promise<Response | null> {
  if (parts[1] !== "auth") return null;

  if (parts.length !== 3) return null;
  const action = parts[2];


  if (action === "me" && m === "GET") {
    const current = await identityForRequest(req);
    if (!current) return json({ error: "Not signed in" }, 401);
    return json(await publicIdentity(current.identity));
  }

  if (action === "signup" && m === "POST") {
    const blocked = limited(`signup:${ip}`, 8, 60 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    const identity = await signUp({ email: body.email, password: body.password, displayName: body.displayName });
    const token = await createSession(identity.user.id);
    await addStarterStyle(identity.workspace.id, identity.user.id);
    sendVerificationEmail(identity).catch(() => {});
    return json(await publicIdentity(identity), 201, { "Set-Cookie": sessionCookie(token) });
  }

  if (action === "login" && m === "POST") {
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 254) : "";
    const blocked = limited(`login-ip:${ip}`, 20, 15 * 60_000) ?? limited(`login-email:${email}`, 8, 15 * 60_000);
    if (blocked) return blocked;
    const identity = await verifyLogin({ email: body.email, password: body.password });
    const token = await createSession(identity.user.id);
    return json(await publicIdentity(identity), 200, { "Set-Cookie": sessionCookie(token) });
  }

  if (action === "logout" && m === "POST") {
    const token = readCookie(req, config.auth.cookieName);
    if (token) await deleteSession(token);
    return json({ ok: true }, 200, { "Set-Cookie": clearedSessionCookie() });
  }

  if (action === "verify-email" && m === "POST") {
    const blocked = limited(`verify:${ip}`, 30, 15 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    const userId = await consumeAuthToken(body.token, "verify_email");
    if (!userId) return fail("This confirmation link is invalid or has expired. Request a new one from your account page.", 400);
    await db()`update users set email_verified_at = coalesce(email_verified_at, now()) where id = ${userId}`;
    return json({ ok: true });
  }

  if (action === "forgot-password" && m === "POST") {
    const blocked = limited(`forgot-ip:${ip}`, 10, 60 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    let email: string;
    try {
      email = normalizeEmail(body.email);
    } catch {
      return json({ ok: true });
    }
    if (limited(`forgot-email:${email}`, 3, 60 * 60_000)) return json({ ok: true });
    const [user] = await db()`select id, email from users where lower(email) = ${email} and suspended_at is null`;
    if (user) {
      const token = await createAuthToken(user.id, "reset_password");
      const url = `${config.appOrigin}/reset-password?token=${encodeURIComponent(token)}`;
      void sendMail(actionMail(user.email, "Reset your Slidesmith password", "Someone asked to reset the password for this account. Use the button to choose a new one.", "Choose a new password", url, "If this was not you, ignore this message and your password stays the same. The link works for one hour.")).catch(() => {});
    }
    return json({ ok: true });
  }

  if (action === "reset-password" && m === "POST") {
    const blocked = limited(`reset:${ip}`, 10, 15 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    const password = checkPassword(body.password);
    const userId = await consumeAuthToken(body.token, "reset_password");
    if (!userId) return fail("This reset link is invalid or has expired. Request a new one.", 400);
    await db()`update users set password_hash = ${await Bun.password.hash(password)}, email_verified_at = coalesce(email_verified_at, now()) where id = ${userId}`;
    await db()`delete from sessions where user_id = ${userId}`;
    return json({ ok: true });
  }

  const current = await identityForRequest(req);

  if (action === "resend-verification" && m === "POST") {
    if (!current) return fail("Sign in to continue", 401);
    const blocked = limited(`resend:${current.identity.user.id}`, 3, 60 * 60_000);
    if (blocked) return blocked;
    if (!current.identity.user.emailVerified) await sendVerificationEmail(current.identity);
    return json({ ok: true, sent: mailConfigured() });
  }

  if (action === "profile" && m === "PUT") {
    if (!current) return fail("Sign in to continue", 401);
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    await updateDisplayName(current.identity, body.displayName);
    const refreshed = await identityForRequest(req);
    return json(await publicIdentity(refreshed!.identity));
  }

  if (action === "change-password" && m === "POST") {
    if (!current) return fail("Sign in to continue", 401);
    const blocked = limited(`change-password:${current.identity.user.id}`, 10, 15 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    await changePassword(current.identity, body.currentPassword, body.newPassword, current.token);
    return json({ ok: true });
  }

  if (action === "account" && m === "DELETE") {
    if (!current) return fail("Sign in to continue", 401);
    const blocked = limited(`delete-account:${current.identity.user.id}`, 5, 15 * 60_000);
    if (blocked) return blocked;
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    await deleteAccount(current.identity, { confirmEmail: body.confirmEmail, password: body.password });
    return json({ ok: true }, 200, { "Set-Cookie": clearedSessionCookie() });
  }

  return null;
}
