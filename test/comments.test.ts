import { describe, expect, test } from "bun:test";
import { openComments } from "../src/deck/generate.ts";
import { commentInstruction, slideForPrompt } from "../src/deck/prompts.ts";
import { DEFAULT_RULES, normalizeComments, normalizeSlide } from "../src/deck/schema.ts";
import { remapLayout } from "../src/deck/generate.ts";
import { sampleSlide } from "../src/layout/samples.ts";

const comment = (id: string, text: string, status: "open" | "applied" | "resolved" = "open") => ({ id, text, status, createdAt: "2026-10-01T00:00:00.000Z", appliedAt: null, attachments: [] as string[], changes: null, diff: null, kind: "comment" as const });

describe("slide comments", () => {
  test("normalizer keeps valid comments and drops empty ones", () => {
    const out = normalizeComments([{ id: "a", text: " shorter title ", status: "open" }, { text: "" }, { text: "x", status: "weird" }, "nope"]);
    expect(out.length).toBe(2);
    expect(out[0]).toMatchObject({ id: "a", text: "shorter title", status: "open", appliedAt: null });
    expect(out[1]!.status).toBe("open");
    expect(normalizeComments(undefined)).toEqual([]);
  });

  test("normalizeSlide keeps comments, AI output without comments gets none", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ ...sampleSlide("bullets"), comments: [comment("c1", "add budget")] }, DEFAULT_RULES, issues);
    expect(s.comments.map((c) => c.id)).toEqual(["c1"]);
    expect(normalizeSlide({ layout: "bullets", title: "t", bullets: ["a"] }, DEFAULT_RULES, issues).comments).toEqual([]);
  });

  test("comments are never sent to the model as slide content", () => {
    const s = { ...sampleSlide("bullets"), comments: [comment("c1", "secret")] };
    expect(JSON.stringify(slideForPrompt(s))).not.toContain("secret");
  });

  test("instruction lists every comment", () => {
    expect(commentInstruction([{ text: "Shorter title" }])).toBe("Apply this review comment from the author: Shorter title");
    const many = commentInstruction([{ text: "A" }, { text: "B" }]);
    expect(many).toContain("1. A");
    expect(many).toContain("2. B");
  });

  test("openComments filters by status and id", () => {
    const s = { ...sampleSlide("bullets"), comments: [comment("a", "x"), comment("b", "y", "applied"), comment("c", "z")] };
    expect(openComments(s).map((c) => c.id)).toEqual(["a", "c"]);
    expect(openComments(s, ["c", "b"]).map((c) => c.id)).toEqual(["c"]);
  });

  test("layout changes keep comments", () => {
    const s = { ...sampleSlide("bullets"), comments: [comment("a", "x")] };
    expect(remapLayout(s, "cards", { ...DEFAULT_RULES }, []).comments.map((c) => c.id)).toEqual(["a"]);
  });
});

describe("comment attachments", () => {
  test("only attachment paths inside the deck are kept", () => {
    const out = normalizeComments([{ text: "use this", attachments: ["attachments/abc.png", "../../etc/passwd", "images/x.png", "attachments/a b.png"] }, { text: "", attachments: ["attachments/only.jpg"] }]);
    expect(out[0]!.attachments).toEqual(["attachments/abc.png"]);
    expect(out[1]!.attachments).toEqual(["attachments/only.jpg"]);
  });

  test("instruction labels attachments", () => {
    const labels = new Map([["attachments/a.png", "A1"], ["attachments/b.png", "A2"]]);
    const text = commentInstruction([{ text: "Use my photo", attachments: ["attachments/a.png"] }, { text: "", attachments: ["attachments/b.png"] }], labels);
    expect(text).toContain("1. Use my photo [attached: A1]");
    expect(text).toContain("2. (see attached image) [attached: A2]");
  });
});

describe("revision schema and design merge", () => {
  test("every AI schema stays within 16 union-typed parameters", async () => {
    const { slideRevisionSchema, slidesSchema, slideSchema, outlineSchema } = await import("../src/deck/prompts.ts");
    const { AI_STYLE_SCHEMA } = await import("../src/style/schema.ts");
    const { LAYOUT_IDS } = await import("../src/types.ts");
    const count = (schema: unknown) => {
      let n = 0;
      const walk = (x: unknown) => {
        if (!x || typeof x !== "object") return;
        const o = x as Record<string, unknown>;
        if (o.anyOf || Array.isArray(o.type)) n++;
        for (const v of Object.values(o)) walk(v);
      };
      walk(schema);
      return n;
    };
    for (const s of [slideRevisionSchema([...LAYOUT_IDS]), slidesSchema([...LAYOUT_IDS]), slideSchema([...LAYOUT_IDS]), outlineSchema([...LAYOUT_IDS]), AI_STYLE_SCHEMA]) expect(count(s)).toBeLessThanOrEqual(16);
  });

  test("design patch: keep, default and values", async () => {
    const { mergeDesign } = await import("../src/deck/generate.ts");
    const current = { textPosition: "left" as const, textAlign: null, overlay: "dark-scrim" as const, titleColor: null, textColor: null, logo: null, hideStyleLogo: false };
    const merged = await mergeDesign("unused", current, { textPosition: "right", textAlign: "right", overlay: "none", titleColor: "primary", textColor: "keep", logo: { source: "keep", position: "top-left" }, styleLogo: "keep" }, new Map(), new Map(), "");
    expect(merged).toMatchObject({ textPosition: "right", textAlign: "right", overlay: "none", titleColor: "primary", textColor: null, logo: null, hideStyleLogo: false });
    const reset = await mergeDesign("unused", current, { textPosition: "default", textAlign: "keep", overlay: "default", titleColor: "keep", textColor: "keep", logo: { source: "", position: "top-left" }, styleLogo: "keep" }, new Map(), new Map(), "");
    expect(reset).toBeNull();
  });
});

describe("slide history", () => {
  test("history block lists finished requests with their changes, oldest first", async () => {
    const { historyBlock } = await import("../src/deck/prompts.ts");
    const text = historyBlock([
      { text: "make it 5 problems", status: "applied", changes: "Added a fifth card about DICOM storage.", appliedAt: "2026-10-01T04:51:14.077Z", createdAt: "2026-10-01T04:50:55.212Z", kind: "comment" },
      { text: "fix typo", status: "resolved", changes: null, appliedAt: null, createdAt: "2026-10-01T05:00:00.000Z", kind: "comment" },
      { text: "shorter", status: "applied", changes: "Shortened all card texts.", appliedAt: "2026-10-01T05:10:00.000Z", createdAt: "2026-10-01T05:09:00.000Z", kind: "instruction" },
      { text: "still open", status: "open", changes: null, appliedAt: null, createdAt: "2026-10-01T05:20:00.000Z", kind: "comment" },
    ]);
    expect(text).toContain("1. [2026-10-01 04:51] Comment: make it 5 problems -> changed: Added a fifth card about DICOM storage.");
    expect(text).toContain("2. [2026-10-01 05:00] Comment: fix typo -> resolved by the author by hand");
    expect(text).toContain("3. [2026-10-01 05:10] AI instruction: shorter -> changed: Shortened all card texts.");
    expect(text).not.toContain("still open");
    expect(historyBlock([])).toBe("Revision history: none yet.");
  });

  test("old comments without changes or kind load fine", () => {
    const [c] = normalizeComments([{ id: "x", text: "old", status: "applied" }]);
    expect(c).toMatchObject({ changes: null, kind: "comment" });
  });
});

describe("slide diff", () => {
  test("reports concrete facts", async () => {
    const { describeSlideDiff } = await import("../src/deck/diff.ts");
    const before = sampleSlide("cards");
    before.cards = before.cards.slice(0, 4).concat([]);
    while (before.cards.length < 4) before.cards.push({ heading: `Extra ${before.cards.length}`, text: "t", icon: null });
    const after = structuredClone(before);
    after.cards.push({ heading: "Storage", text: "Images cannot be kept long term", icon: "database" });
    after.design = { textPosition: "right", textAlign: null, overlay: "none", titleColor: null, textColor: null, logo: { file: "images/l.png", position: "top-left" }, hideStyleLogo: false };
    const diff = describeSlideDiff(before, after);
    expect(diff).toContain('cards 4 → 5, added "Storage"');
    expect(diff).toContain("1 card icon(s) set");
    expect(diff).toContain("textPosition default → right");
    expect(diff).toContain("overlay default → none");
    expect(diff).toContain("logo added (top-left)");
    expect(describeSlideDiff(before, structuredClone(before))).toBe("no visible change");
    const relaid = { ...structuredClone(before), layout: "bullets" as const };
    expect(describeSlideDiff(before, relaid)).toContain("layout cards → bullets");
  });
});

describe("AI size changes", () => {
  test("applySizes merges font scales, grid and boxes with keep values", async () => {
    const { applySizes } = await import("../src/deck/generate.ts");
    const { emptyDesign } = await import("../src/deck/schema.ts");
    const base = emptyDesign();
    applySizes(base, { cardColumns: 2, cardHeight: 150, fontScales: [{ element: "title", scale: 1.4 }, { element: "nope", scale: 2 }], boxes: [{ element: "title", x: -1, y: 30, w: 900, h: -1 }, { element: "ghost", x: 1, y: 1, w: 10, h: 10 }], reset: "none" }, { title: { x: 64, y: 64, w: 1152, h: 110 } });
    expect(base.cardColumns).toBe(2);
    expect(base.cardHeight).toBe(150);
    expect(base.fontScale).toEqual({ title: 1.4 });
    expect(base.boxes).toEqual({ title: { x: 64, y: 30, w: 900, h: 110 } });
    applySizes(base, { cardColumns: -1, cardHeight: 0, fontScales: [{ element: "title", scale: 1 }], boxes: [], reset: "none" }, {});
    expect(base.cardColumns).toBeNull();
    expect(base.cardHeight).toBe(150);
    expect(base.fontScale).toBeNull();
    applySizes(base, { cardColumns: 0, cardHeight: 0, fontScales: [], boxes: [], reset: "all" }, {});
    expect(base.boxes).toBeNull();
    expect(base.cardHeight).toBeNull();
  });

  test("measurements list every element with its box", async () => {
    const { measurements } = await import("../src/deck/generate.ts");
    const { SAMPLE_PROFILE } = await import("../src/layout/samples.ts");
    const m = measurements(sampleSlide("cards"), SAMPLE_PROFILE, "16:9");
    expect(m.text).toContain("canvas 1280×720");
    expect(m.text).toMatch(/card0: x \d+ y \d+ w \d+ h \d+/);
    expect(m.text).toContain("Card grid: 3 cards, 3 columns");
    expect(Object.keys(m.boxes)).toContain("title");
  });
});

describe("slide problems", () => {
  test("detects overflow, empty card text and sentence-long card titles", async () => {
    const { slideProblems } = await import("../src/deck/prompts.ts");
    const slide = sampleSlide("cards");
    slide.cards = [
      { heading: "ភ្ជាប់ជាមួយប្រព័ន្ធព័ត៌មានមន្ទីរពេទ្យ មិនចាំបាច់វាយព័ត៌មានជំងឺពីរដង", text: "", icon: "db" },
      { heading: "Short", text: "fine", icon: null },
    ];
    slide.overflow = ["cardHeading0", "title"];
    const problems = slideProblems(slide).join("\n");
    expect(problems).toContain("card 1 title, slide title");
    expect(problems).toContain("Card 1 has no description text");
    expect(problems).toContain("Card 1 has a title that is a long sentence");
    expect(slideProblems(sampleSlide("bullets"))).toEqual([]);
  });

  test("overflow survives normalization, prompts never see it as content", async () => {
    const { normalizeStoredDeck } = await import("../src/deck/schema.ts");
    const { slideForPrompt } = await import("../src/deck/prompts.ts");
    const deck = normalizeStoredDeck({ id: "d", slides: [{ ...sampleSlide("bullets"), overflow: ["bullets", "../x"] }] });
    expect(deck.slides[0]!.overflow).toEqual(["bullets"]);
    expect(JSON.stringify(slideForPrompt(deck.slides[0]!))).not.toContain("overflow");
  });
});

describe("concurrent comment saves", () => {
  test("a stale save never drops comments it did not delete", async () => {
    const { keepServerComments } = await import("../src/deck/store.ts");
    const c = (id: string, at: string) => ({ id, text: id, status: "open" as const, createdAt: at, appliedAt: null, attachments: [], changes: null, diff: null, kind: "comment" as const });
    const server = [c("a", "1"), c("b", "2"), c("c", "3")];
    const client = [c("a", "1"), c("d", "4")];
    expect(keepServerComments(client, server, new Set(["c"])).map((x) => x.id)).toEqual(["a", "b", "d"]);
  });
});

describe("diff covers nested text", () => {
  test("column bullets and timeline texts", async () => {
    const { describeSlideDiff } = await import("../src/deck/diff.ts");
    const cols = sampleSlide("two-column");
    const translated = structuredClone(cols);
    translated.columns[0]!.bullets = ["ឯកសារក្រដាស", "ជួររង់ចាំវែង", "គ្មានការតាមដាន"];
    expect(describeSlideDiff(cols, translated)).toContain("column 1 bullets edited (3)");
    const tl = sampleSlide("timeline");
    const tl2 = structuredClone(tl);
    tl2.timeline[0]!.text = "សាកល្បងក្នុងខេត្តចំនួន ៣";
    expect(describeSlideDiff(tl, tl2)).toContain("timeline texts edited");
  });

  test("planner sees column and card text, not just headings", async () => {
    const { compactSlideForPlan } = await import("../src/deck/prompts.ts");
    expect(String(compactSlideForPlan(sampleSlide("two-column"), 1).content)).toContain("Access: Paper records / Long queues");
    expect(String(compactSlideForPlan(sampleSlide("cards"), 1).content)).toContain("Access: Clinics within 10 km");
  });
});

describe("image action parsing", () => {
  test("accepts type, action and kind keys", async () => {
    const { parseImageAction } = await import("../src/deck/generate.ts");
    expect(parseImageAction({ type: "regenerate", prompt: "x", attachment: "" }).type).toBe("regenerate");
    expect(parseImageAction({ action: "edit_current", prompt: "labels added" })).toMatchObject({ type: "edit_current", prompt: "labels added" });
    expect(parseImageAction({ kind: "Edit current" }).type).toBe("edit_current");
    expect(parseImageAction({ type: "explode" }).type).toBe("keep");
    expect(parseImageAction(null).type).toBe("keep");
  });
});

describe("revision extras", () => {
  test("parses JSON text, objects and junk", async () => {
    const { parseExtras } = await import("../src/deck/generate.ts");
    expect(parseExtras('{"design":{"textPosition":"right"},"hidden":{"mode":"replace","names":["subtitle"]}}')).toEqual({ design: { textPosition: "right" }, hidden: { mode: "replace", names: ["subtitle"] } });
    expect(parseExtras({ design: {} })).toEqual({ design: {} });
    expect(parseExtras("{}")).toEqual({});
    expect(parseExtras("not json")).toEqual({});
    expect(parseExtras(undefined)).toEqual({});
  });
});
