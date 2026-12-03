import { describe, expect, test } from "bun:test";
import { trimHistory } from "../src/agent/supervisor.ts";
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
