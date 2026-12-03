import { describe, expect, test } from "bun:test";
import { normalizePlan } from "../src/deck/deckComments.ts";
import { compactSlideForPlan, deckPlanSchema } from "../src/deck/prompts.ts";
import { blankSlideFor, normalizeStoredDeck } from "../src/deck/schema.ts";
import { sampleSlide } from "../src/layout/samples.ts";
import { LAYOUT_IDS } from "../src/types.ts";

const base = { slide: 0, after: 0, layout: "keep", instruction: "", attachments: [], design: {}, styleId: "", title: "" };

describe("deck plan", () => {
  test("keeps valid operations and drops broken ones", () => {
    const issues: string[] = [];
    const plan = normalizePlan(
      {
        summary: "Translate and add a slide",
        operations: [
          { ...base, type: "edit", slide: 2, instruction: "Translate to Khmer" },
          { ...base, type: "edit", slide: 9, instruction: "nope" },
          { ...base, type: "edit", slide: 1, instruction: "" },
          { ...base, type: "insert", after: 7, layout: "cards", instruction: "Pricing", attachments: ["a1"] },
          { ...base, type: "delete", slide: 3 },
          { ...base, type: "explode" },
          { ...base, type: "retitle_deck", title: "New title" },
          { ...base, type: "restyle", styleId: "" },
          { ...base, type: "design_all", design: { titleColor: "primary", overlay: "keep", bogus: 3 } },
        ],
      },
      4,
      issues,
    );
    expect(plan.summary).toBe("Translate and add a slide");
    expect(plan.operations.map((o) => o.type)).toEqual(["edit", "insert", "delete", "retitle_deck", "design_all"]);
    expect(plan.operations[1]!.after).toBe(4);
    expect(plan.operations[1]!.layout).toBe("cards");
    expect(plan.operations[1]!.attachments).toEqual(["A1"]);
    expect(plan.operations[4]!.design).toEqual({ titleColor: "primary", overlay: "keep" });
    expect(issues.length).toBe(3);
    expect(normalizePlan(null, 3, []).operations).toEqual([]);
  });

  test("plan schema has no union-typed fields", () => {
    let n = 0;
    const walk = (x: unknown) => {
      if (!x || typeof x !== "object") return;
      const o = x as Record<string, unknown>;
      if (o.anyOf || Array.isArray(o.type)) n++;
      Object.values(o).forEach(walk);
    };
    walk(deckPlanSchema([...LAYOUT_IDS]));
    expect(n).toBe(0);
  });

  test("compact slide summary and blank slides", () => {
    const c = compactSlideForPlan(sampleSlide("cards"), 3);
    expect(c.n).toBe(3);
    expect(String(c.content)).toContain("cards: Access");
    const blank = blankSlideFor("image-right", "16:9");
    expect(blank.image?.slot).toBe("right-half");
    expect(blankSlideFor("bullets", "16:9").image).toBeNull();
  });

  test("decks load deck comments, older decks get none", () => {
    expect(normalizeStoredDeck({ id: "d" }).comments).toEqual([]);
    const d = normalizeStoredDeck({ id: "d", comments: [{ id: "c", text: "translate everything", status: "open" }] });
    expect(d.comments[0]).toMatchObject({ text: "translate everything", status: "open", kind: "comment" });
  });
});

describe("design_slide", () => {
  test("is kept with a slide number and a change", () => {
    const issues: string[] = [];
    const plan = normalizePlan({ summary: "", operations: [
      { ...base, type: "design_slide", slide: 1, design: { decor: "hide" } },
      { ...base, type: "design_slide", slide: 7, design: { decor: "hide" } },
      { ...base, type: "design_slide", slide: 2, design: { decor: "keep" } },
    ] }, 3, issues);
    expect(plan.operations.map((o) => [o.type, o.slide])).toEqual([["design_slide", 1]]);
    expect(issues.length).toBe(2);
  });

  test("diff reports background, decoration color and hidden decorations", async () => {
    const { describeSlideDiff } = await import("../src/deck/diff.ts");
    const before = sampleSlide("bullets");
    const after = { ...structuredClone(before), design: { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false, background: "white" as const, decorColor: "primary" as const, hideDecor: true } };
    const diff = describeSlideDiff(before, after);
    expect(diff).toContain("background default → white");
    expect(diff).toContain("decorColor default → primary");
    expect(diff).toContain("decorations hidden");
  });
});
