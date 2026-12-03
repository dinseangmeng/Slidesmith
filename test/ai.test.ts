import { afterEach, beforeAll, describe, expect, test } from "bun:test";

const realFetch = globalThis.fetch;

function reply(content: string, cost: number) {
  return new Response(JSON.stringify({ model: "test/model", choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, cost } }), { status: 200 });
}

describe("chatJson retry", () => {
  beforeAll(() => {
    process.env.OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || "test-key";
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a reply that is not JSON is retried once and the costs add up", async () => {
    const { chatJson } = await import("../src/ai/openrouter.ts");
    let calls = 0;
    globalThis.fetch = (async () => (++calls === 1 ? reply("Sorry, here you go: no json", 0.002) : reply('{"ok":true}', 0.003))) as unknown as typeof fetch;
    const result = await chatJson({ model: "m", system: "s", content: [{ type: "text", text: "go" }] });
    expect(calls).toBe(2);
    expect(result.data).toEqual({ ok: true });
    expect(result.usage?.cost).toBeCloseTo(0.005, 6);
  });

  test("two unreadable replies give up with the parse error", async () => {
    const { chatJson } = await import("../src/ai/openrouter.ts");
    let calls = 0;
    globalThis.fetch = (async () => (++calls, reply("still not json", 0.001))) as unknown as typeof fetch;
    await expect(chatJson({ model: "m", system: "s", content: [{ type: "text", text: "go" }] })).rejects.toThrow(/did not contain JSON/);
    expect(calls).toBe(2);
  });
});
