import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { handle } from "../src/app.ts";
import { db } from "../src/db/client.ts";
import { beginTracked } from "../src/jobs/tracked.ts";
import { call, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient, type Client } from "./support/db.ts";

async function createStyle(client: Client, name: string): Promise<Response> {
  const form = new FormData();
  form.set("name", name);
  form.set("ai", "false");
  form.append("files", Bun.file("fixtures/logo.png"), "reference.png");
  return handle(new Request("http://localhost:3030/api/styles", { method: "POST", headers: { cookie: client.cookie }, body: form }));
}

describe.skipIf(!hasTestDatabase)("styles and tracked jobs", () => {
  let alice: Client;
  const created: { client: Client; id: string }[] = [];

  const make = async (client: Client, name: string) => {
    const res = await createStyle(client, name);
    if (res.status === 202) created.push({ client, id: ((await res.json()) as { id: string }).id });
    return res;
  };

  beforeAll(prepareDatabase);
  beforeEach(async () => {
    await resetDatabase();
    alice = await signUpClient("alice@example.com");
  });
  afterEach(async () => {
    for (const { client, id } of created.splice(0)) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const res = await call("DELETE", `/api/styles/${id}`, { cookie: client.cookie }).catch(() => null);
        if (res && res.status !== 409 && res.status !== 500) break;
        await Bun.sleep(50);
      }
    }
  });
  afterAll(shutdownDatabase);

  test("there is no limit on brand styles", async () => {
    for (const name of ["One", "Two", "Three", "Four"]) expect((await make(alice, name)).status).toBe(202);
    expect(((await (await call("GET", "/api/styles", { cookie: alice.cookie })).json()) as unknown[]).length).toBe(4);
  });

  test("a style without AI analysis records no job", async () => {
    await make(alice, "Draft");
    const [jobs] = await db()`select count(*)::int as n from jobs where type = 'style'`;
    expect(jobs.n).toBe(0);
  });

  describe("an analysis tracked in the background", () => {
    const action = () => ({ workspaceId: alice.workspaceId, userId: alice.userId, deckId: null, type: "style" as const });
    const settled = async () => {
      for (let i = 0; i < 50; i++) {
        const [row] = await db()`select status from jobs where type = 'style' order by created_at desc limit 1`;
        if (row && row.status !== "running") return row.status as string;
        await Bun.sleep(20);
      }
      return "running";
    };

    test("succeeds with the real AI cost recorded", async () => {
      const job = await beginTracked(action());
      job.runInBackground(async () => ({ analysisCost: 0.21 }), (meta) => ({ aiCost: meta.analysisCost }));
      expect(await settled()).toBe("succeeded");
      const [row] = await db()`select ai_cost::float8 as cost from jobs where type = 'style'`;
      expect(row.cost).toBe(0.21);
    });

    test("an outcome with an error marks the job failed", async () => {
      const job = await beginTracked(action());
      job.runInBackground(async () => ({}), () => ({ error: "OpenRouter 401" }));
      expect(await settled()).toBe("failed");
    });

    test("an analysis that throws marks the job failed", async () => {
      const job = await beginTracked(action());
      job.runInBackground(async () => {
        throw new Error("ingest crashed");
      });
      expect(await settled()).toBe("failed");
    });

    test("cancelling marks the job failed with the reason", async () => {
      const job = await beginTracked(action());
      await job.cancel("could not save the files");
      const [row] = await db()`select status, error from jobs where id = ${job.jobId}`;
      expect(row).toEqual({ status: "failed", error: "could not save the files" });
    });
  });
});
