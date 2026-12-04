import { describe, expect, test } from "bun:test";
import { stepCheckpoint, trimHistory } from "../src/agent/supervisor.ts";
import { TOOL_SPECS } from "../src/agent/tools.ts";
import type { AgentMessage } from "../src/ai/openrouter.ts";

describe("supervisor", () => {
  test("history trimming starts at a user message, never inside a tool exchange", () => {
    const msgs: AgentMessage[] = [];
    for (let i = 0; i < 30; i++) {
      msgs.push({ role: "user", content: `u${i}` });
      msgs.push({ role: "assistant", content: null, tool_calls: [{ id: `c${i}`, type: "function", function: { name: "deck_overview", arguments: "{}" } }] });
      msgs.push({ role: "tool", tool_call_id: `c${i}`, content: "ok" });
      msgs.push({ role: "assistant", content: `a${i}` });
    }
    const trimmed = trimHistory(msgs, 10);
    expect(trimmed[0]!.role).toBe("user");
    expect(trimmed.length).toBeLessThanOrEqual(10);
    expect(trimHistory(msgs.slice(0, 4), 10).length).toBe(4);
  });

  test("tool specs are valid function definitions with unique names", () => {
    const names = TOOL_SPECS.map((t) => t.function.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOL_SPECS) {
      expect(t.type).toBe("function");
      expect(t.function.description.length).toBeGreaterThan(10);
      expect((t.function.parameters as { type: string }).type).toBe("object");
    }
    expect(names).toEqual(expect.arrayContaining(["deck_overview", "read_slide", "view_slide", "edit_slide", "edit_image", "set_design", "insert_slide", "delete_slide"]));
  });
});

describe("step limit", () => {
  test("off asks the author to continue at the first checkpoint", () => {
    const next = stepCheckpoint({ maxSteps: 30, continuations: 0, autoContinue: false });
    expect(next.continue).toBe(false);
    expect(next.message).toBe("I reached my step limit before finishing. Tell me to continue if you want me to keep going.");
  });

  test("on keeps going and grows the budget one round at a time", () => {
    const first = stepCheckpoint({ maxSteps: 30, continuations: 0, autoContinue: true });
    expect(first.continue).toBe(true);
    expect(first.continuations).toBe(1);
    expect(first.budget).toBe(60);
    const second = stepCheckpoint({ maxSteps: 30, continuations: 1, autoContinue: true });
    expect(second.budget).toBe(90);
    expect(second.continuations).toBe(2);
  });

  test("on stops after the last round and reports the real step count", () => {
    const last = stepCheckpoint({ maxSteps: 30, continuations: 4, autoContinue: true });
    expect(last.continue).toBe(false);
    expect(last.message).toBe("I stopped after 150 steps before finishing. Tell me to continue if you want me to keep going.");
  });

  test("auto continue never runs forever", () => {
    let continuations = 0;
    let budget = 10;
    let rounds = 0;
    while (rounds < 50) {
      rounds++;
      const next = stepCheckpoint({ maxSteps: 10, continuations, autoContinue: true });
      if (!next.continue) break;
      continuations = next.continuations;
      budget = next.budget;
    }
    expect(continuations).toBe(4);
    expect(budget).toBe(50);
    expect(rounds).toBe(5);
  });
});
