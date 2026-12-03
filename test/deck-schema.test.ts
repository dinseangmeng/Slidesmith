import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES, normalizeOutline, normalizeSlide, normalizeStoredDeck, resolveLayoutId } from "../src/deck/schema.ts";
import { sampleSlide } from "../src/layout/samples.ts";
import { LAYOUT_IDS } from "../src/types.ts";

const rules = { ...DEFAULT_RULES, maxBullets: 4, maxWordsPerBullet: 8 };

describe("normalizeSlide", () => {
  test("sample slides pass the layout contract without issues", () => {
    for (const layout of LAYOUT_IDS) {
      const issues: string[] = [];
      const s = normalizeSlide(sampleSlide(layout), { ...DEFAULT_RULES, maxBullets: 7, maxWordsPerBullet: 14 }, issues);
      expect(s.layout).toBe(layout);
      expect(issues).toEqual([]);
    }
  });

  test("never throws on garbage", () => {
    for (const raw of [null, undefined, 42, "text", [], { layout: 7 }, { bullets: "a\nb" }, { chart: { series: "x" } }]) {
      const issues: string[] = [];
      expect(() => normalizeSlide(raw, rules, issues)).not.toThrow();
    }
  });

  test("unknown layout is inferred from content", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ layout: "fancy", title: "T", chart: { type: "bar", labels: ["a", "b"], series: [{ name: "x", values: [1, "2"] }] } }, rules, issues);
    expect(s.layout).toBe("chart");
    expect(s.chart!.series[0]!.values).toEqual([1, 2]);
    expect(issues.some((i) => i.includes("unknown"))).toBe(true);
  });

  test("layout aliases resolve", () => {
    expect(resolveLayoutId("Two Column")).toBe("two-column");
    expect(resolveLayoutId("KPI")).toBe("big-number");
    expect(resolveLayoutId("thank-you")).toBe("closing");
  });

  test("extra bullets go to notes", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ layout: "bullets", title: "T", bullets: ["a", "b", "c", "d", "e", "f"] }, rules, issues);
    expect(s.bullets).toEqual(["a", "b", "c", "d"]);
    expect(s.notes).toContain("- e");
    expect(s.notes).toContain("- f");
    expect(issues.length).toBeGreaterThan(0);
  });

  test("long Latin bullets are shortened with the original in notes", () => {
    const issues: string[] = [];
    const long = "one two three four five six seven eight nine ten eleven";
    const s = normalizeSlide({ layout: "bullets", title: "T", bullets: [long] }, rules, issues);
    expect(s.bullets[0]).toBe("one two three four five six seven eight…");
    expect(s.notes).toContain(long);
  });

  test("long Khmer bullets are kept and reported", () => {
    const issues: string[] = [];
    const km = "ការចុះឈ្មោះអ្នកជំងឺតាមប្រព័ន្ធឌីជីថលនៅមន្ទីរពេទ្យខេត្តទាំងអស់ក្នុងប្រទេសកម្ពុជា";
    const s = normalizeSlide({ layout: "bullets", title: "T", bullets: [km] }, rules, issues);
    expect(s.bullets[0]).toBe(km);
    expect(issues.length).toBe(1);
  });

  test("fields outside the contract are cleared into notes", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ layout: "quote", title: "T", quote: { text: "Q", author: "A" }, bullets: ["x"], table: { headers: ["a"], rows: [["1"]] } }, rules, issues);
    expect(s.bullets).toEqual([]);
    expect(s.table).toBeNull();
    expect(s.notes).toContain("- x");
    expect(issues.filter((i) => i.includes("not used")).length).toBe(2);
  });

  test("image slot follows the layout", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ layout: "image-left", title: "T", bullets: ["a"], image: { prompt: "a field", slot: "full-bg", status: "generating" } }, rules, issues);
    expect(s.image!.slot).toBe("left-half");
    expect(s.image!.status).toBe("none");
    const none = normalizeSlide({ layout: "bullets", title: "T", bullets: ["a"], image: { prompt: "x" } }, rules, issues);
    expect(none.image).toBeNull();
    const fullImage = normalizeSlide({ layout: "full-image", title: "Sunrise" }, rules, issues);
    expect(fullImage.image!.prompt).toBe("Sunrise");
  });

  test("tables are clipped and padded", () => {
    const issues: string[] = [];
    const rows = Array.from({ length: 10 }, (_, i) => [String(i)]);
    const s = normalizeSlide({ layout: "table", title: "T", table: { headers: ["a", "b", "c", "d", "e", "f", "g"], rows } }, rules, issues);
    expect(s.table!.headers.length).toBe(6);
    expect(s.table!.rows.length).toBe(8);
    expect(s.table!.rows[0]!.length).toBe(6);
  });

  test("cards, columns and timeline limits", () => {
    const issues: string[] = [];
    const cards = normalizeSlide({ layout: "cards", title: "T", cards: Array.from({ length: 14 }, (_, i) => ({ heading: `h${i}`, text: "t" })) }, rules, issues);
    expect(cards.cards.length).toBe(12);
    const cols = normalizeSlide({ layout: "two-column", title: "T", columns: [{ heading: "a", bullets: ["x"] }] }, rules, issues);
    expect(cols.columns.length).toBe(2);
    const tl = normalizeSlide({ layout: "timeline", title: "T", timeline: Array.from({ length: 8 }, (_, i) => ({ label: `${i}`, text: "t" })) }, rules, issues);
    expect(tl.timeline.length).toBe(6);
  });

  test("layout outside the style falls back", () => {
    const issues: string[] = [];
    const s = normalizeSlide({ layout: "chart", title: "T", chart: { labels: ["a"], series: [{ name: "s", values: [1] }] } }, { ...rules, allowedLayouts: ["title", "bullets", "big-number", "closing"] }, issues);
    expect(s.layout).toBe("big-number");
  });
});

describe("normalizeOutline", () => {
  test("forces title first, closing last and breaks long runs", () => {
    const issues: string[] = [];
    const raw = { title: "Deck", outline: ["bullets", "bullets", "bullets", "bullets", "bullets"].map((layout, i) => ({ layout, title: `S${i}`, keyPoints: ["k"] })) };
    const { title, outline } = normalizeOutline(raw, { slideCount: 5 }, issues);
    expect(title).toBe("Deck");
    expect(outline[0]!.layout).toBe("title");
    expect(outline[4]!.layout).toBe("closing");
    for (let i = 2; i < outline.length; i++) expect(outline[i]!.layout === outline[i - 1]!.layout && outline[i]!.layout === outline[i - 2]!.layout).toBe(false);
  });

  test("accepts a bare array", () => {
    const issues: string[] = [];
    const { outline } = normalizeOutline([{ layout: "title", title: "A" }, { layout: "nonsense", title: "B" }, { layout: "closing", title: "C" }], {}, issues);
    expect(outline.map((o) => o.layout)).toEqual(["title", "bullets", "closing"]);
  });
});

describe("normalizeStoredDeck", () => {
  test("keeps image state of stored slides", () => {
    const deck = normalizeStoredDeck({ id: "d", slides: [{ layout: "full-image", title: "x", image: { prompt: "p", status: "generating" } }] });
    expect(deck.slides[0]!.image!.status).toBe("generating");
    expect(deck.usage.calls).toBe(0);
  });
});

describe("deck jobs", () => {
  test("startDeckJob runs a job that takes the lock itself and blocks a second one", async () => {
    const { runDeckJob, startDeckJob, deckJob } = await import("../src/deck/store.ts");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let ran = false;
    startDeckJob("job-test", "outline", () =>
      runDeckJob("job-test", "outline", async () => {
        ran = true;
        await gate;
      }),
    );
    expect(deckJob("job-test")).toBe("outline");
    expect(() => startDeckJob("job-test", "write", () => runDeckJob("job-test", "write", async () => {}))).toThrow(/busy/);
    release();
    await Bun.sleep(5);
    expect(ran).toBe(true);
    expect(deckJob("job-test")).toBeNull();
  });
});
