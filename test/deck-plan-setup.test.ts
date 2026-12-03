import { describe, expect, test } from "bun:test";
import { fallbackPlan, normalizeDeckPlan, sourceExcerpt, PLAN_SOURCE_CHARS_EACH, PLAN_SOURCE_CHARS_TOTAL } from "../src/deck/plan.ts";
import type { StyleProfile } from "../src/types.ts";

const profile = { tone: { languages: ["Khmer", "English"] }, aspect: "16:9" } as unknown as StyleProfile;
const fallback = fallbackPlan(profile, { prompt: "Quarterly review for the board\nmore" });

describe("normalizeDeckPlan", () => {
  test("fallback comes from style and prompt", () => {
    expect(fallback.language).toBe("km+en");
    expect(fallback.aspect).toBe("16:9");
    expect(fallback.title).toBe("Quarterly review for the board");
  });

  test("never throws on garbage and returns the fallback", () => {
    for (const raw of [null, undefined, 3, "x", []]) {
      const issues: string[] = [];
      expect(normalizeDeckPlan(raw, fallback, issues)).toEqual(fallback);
      expect(issues.length).toBe(1);
    }
  });

  test("coerces and clamps fields", () => {
    const issues: string[] = [];
    const plan = normalizeDeckPlan({ title: " T ", language: "de", aspect: "1:1", slideCount: "99", audience: 5, outlinePreview: "a\n- b" }, fallback, issues);
    expect(plan.title).toBe("T");
    expect(plan.language).toBe("km+en");
    expect(plan.aspect).toBe("16:9");
    expect(plan.slideCount).toBe(40);
    expect(plan.audience).toBe("5");
    expect(plan.outlinePreview).toEqual(["a", "b"]);
  });

  test("author title wins over the model title", () => {
    expect(normalizeDeckPlan({ title: "Model" }, fallback, [], "Mine").title).toBe("Mine");
  });
});

describe("sourceExcerpt", () => {
  test("limits each source and the total", () => {
    const big = { file: "a.txt", kind: "text" as const, text: "x".repeat(50_000) };
    const out = sourceExcerpt([big, { ...big, file: "b.txt" }, { ...big, file: "c.txt" }, { ...big, file: "d.txt" }]);
    expect(out.length).toBeLessThan(PLAN_SOURCE_CHARS_TOTAL + 1000);
    expect(out).toContain("excerpt");
    expect(PLAN_SOURCE_CHARS_EACH).toBeLessThan(PLAN_SOURCE_CHARS_TOTAL);
  });
});
