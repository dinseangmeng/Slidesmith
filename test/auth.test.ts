import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db } from "../src/db/client.ts";
import { call, cookieFrom, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient } from "./support/db.ts";

describe.skipIf(!hasTestDatabase)("auth", () => {
  beforeAll(prepareDatabase);
  beforeEach(resetDatabase);
  afterAll(shutdownDatabase);

  test("signup creates a user, a personal workspace and a session", async () => {
    const client = await signUpClient("Ada@Example.com");
    expect(client.cookie).toStartWith("sm_session=");
    const me = await call("GET", "/api/auth/me", { cookie: client.cookie });
    expect(me.status).toBe(200);
    const data = (await me.json()) as { user: { email: string }; workspace: { id: string } };
    expect(data.user.email).toBe("ada@example.com");
    expect(data.workspace.id).toBe(client.workspaceId);
    const [counts] = await db()`select (select count(*) from workspaces)::int as workspaces, (select count(*) from workspace_members where role = 'owner')::int as owners`;
    expect(counts).toEqual({ workspaces: 1, owners: 1 });
  });

  test("session cookie is httpOnly and the raw token is not stored", async () => {
    const res = await call("POST", "/api/auth/signup", { body: { email: "a@example.com", password: "password123" } });
    const header = res.headers.get("set-cookie")!;
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    const token = decodeURIComponent(cookieFrom(res).split("=")[1]!);
    const rows = await db()`select token_hash from sessions`;
    expect(rows.length).toBe(1);
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].token_hash).toHaveLength(64);
  });

  test("duplicate emails are rejected case-insensitively", async () => {
    await signUpClient("dup@example.com");
    const res = await call("POST", "/api/auth/signup", { body: { email: "DUP@example.com", password: "password123" } });
    expect(res.status).toBe(409);
  });

  test("rejects invalid email and short passwords", async () => {
    expect((await call("POST", "/api/auth/signup", { body: { email: "nope", password: "password123" } })).status).toBe(400);
    expect((await call("POST", "/api/auth/signup", { body: { email: "x@example.com", password: "short" } })).status).toBe(400);
    expect((await call("POST", "/api/auth/signup", { body: { email: "x@example.com", password: "x".repeat(200) } })).status).toBe(400);
  });

  test("login works with the right password and fails with the wrong one", async () => {
    await signUpClient("login@example.com", "password123");
    const good = await call("POST", "/api/auth/login", { body: { email: "LOGIN@example.com", password: "password123" } });
    expect(good.status).toBe(200);
    const bad = await call("POST", "/api/auth/login", { body: { email: "login@example.com", password: "wrong-password" } });
    expect(bad.status).toBe(401);
    const unknown = await call("POST", "/api/auth/login", { body: { email: "ghost@example.com", password: "password123" } });
    expect(unknown.status).toBe(401);
    expect(((await bad.json()) as { error: string }).error).toBe(((await unknown.json()) as { error: string }).error);
  });

  test("logout invalidates the session", async () => {
    const client = await signUpClient("out@example.com");
    expect((await call("POST", "/api/auth/logout", { cookie: client.cookie })).status).toBe(200);
    expect((await call("GET", "/api/auth/me", { cookie: client.cookie })).status).toBe(401);
  });

  test("expired sessions are rejected", async () => {
    const client = await signUpClient("old@example.com");
    await db()`update sessions set expires_at = now() - interval '1 minute'`;
    expect((await call("GET", "/api/decks", { cookie: client.cookie })).status).toBe(401);
  });

  test("API routes need a session", async () => {
    for (const path of ["/api/decks", "/api/styles", "/api/jobs", "/api/settings"]) {
      expect((await call("GET", path)).status).toBe(401);
    }
    expect((await call("GET", "/api/health")).status).toBe(200);
  });

  test("state-changing requests from another origin are blocked", async () => {
    const client = await signUpClient("csrf@example.com");
    const res = await call("POST", "/api/auth/logout", { cookie: client.cookie, headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect((await call("GET", "/api/auth/me", { cookie: client.cookie })).status).toBe(200);
  });

  test("only administrators can change settings", async () => {
    const client = await signUpClient("member@example.com");
    expect((await call("PUT", "/api/settings", { cookie: client.cookie, body: {} })).status).toBe(403);
  });
});
