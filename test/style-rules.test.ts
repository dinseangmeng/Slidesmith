import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFiles } from "../src/ingest/index.ts";
import { bulletGlyphOf, bulletText, describeMetrics, measureDesignMetrics, mergeMetrics, parseBboxLayout } from "../src/ingest/layoutfacts.ts";
import { measuredMargins, typeScale } from "../src/layout/geometry.ts";
import { normalizeMetrics, normalizeRules, validateProfile } from "../src/style/schema.ts";
import { measuredMetrics } from "../src/style/measure.ts";
import { slidesSystemPrompt } from "../src/deck/prompts.ts";
import { SAMPLE_PROFILE } from "../src/layout/samples.ts";
import type { DesignMetrics, PdfPageLayout, StyleProfile } from "../src/types.ts";

const PAGE = 540;

function page(lines: { x0: number; y0: number; x1: number; y1: number; text: string }[], width = 960, height = PAGE): PdfPageLayout {
  return { widthPt: width, heightPt: height, lines };
}

const title = (text = "Results") => ({ x0: 64, y0: 50, x1: 300, y1: 92, text });
const body = (y: number, text = "• A supporting statement with ordinary words") => ({ x0: 64, y0: y, x1: 420, y1: y + 22, text });

function metricsFixture(extra: Partial<DesignMetrics> = {}): DesignMetrics {
  return {
    pageWidthPt: 960,
    pageHeightPt: 540,
    sampledPages: 3,
    marginTopPt: 50,
    marginRightPt: 96,
    marginBottomPt: 40,
    marginLeftPt: 64,
    columns: 1,
    gutterPt: 0,
    titlePt: 30,
    subtitlePt: 20,
    bodyPt: 16,
    captionPt: 11,
    numberPt: 0,
    lineHeight: 1.4,
    bulletGlyph: "dot",
    bulletIndentPt: 12,
    bulletGapPt: 4,
    centeredTitles: false,
    pageNumberCorner: "none",
    ...extra,
  };
}

describe("measuring a reference page", () => {
  test("the bbox output gives one entry per line with its real box", () => {
    const xml = `<page width="960.0" height="540.0"><flow><block xMin="64.0" yMin="50.0" xMax="300.0" yMax="92.0">
      <line xMin="64.0" yMin="50.0" xMax="300.0" yMax="92.0"><word xMin="64.0" yMin="50.0" xMax="180.0" yMax="92.0">Results</word></line>
    </block></flow></page>`;
    const pages = parseBboxLayout(xml);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.widthPt).toBe(960);
    expect(pages[0]!.lines[0]!.text).toBe("Results");
    expect(pages[0]!.lines[0]!.y1 - pages[0]!.lines[0]!.y0).toBe(42);
  });

  test("margins come from the outermost text, titles from the tallest heading", () => {
    const pages = [
      page([title(), body(150), body(178)]),
      page([title("Objectives"), body(140), body(168), body(196)]),
      page([title("Findings"), body(130), body(158)]),
    ];
    const m = measureDesignMetrics(pages)!;
    expect(m.marginLeftPt).toBe(64);
    expect(m.marginTopPt).toBe(50);
    expect(m.titlePt).toBeGreaterThan(m.bodyPt);
    expect(m.sampledPages).toBe(3);
  });

  test("bullet markers, indentation and line pitch are read from the list", () => {
    const pages = [page([title(), body(150, "• First point"), body(178, "• Second point"), body(206, "• Third point")])];
    const m = measureDesignMetrics(pages)!;
    expect(m.bulletGlyph).toBe("dot");
    expect(m.lineHeight).toBeGreaterThan(1);
  });

  test("a dash list and a numbered list are told apart", () => {
    expect(bulletGlyphOf("– A dash item")).toBe("dash");
    expect(bulletGlyphOf("1. Numbered")).toBe("number");
    expect(bulletGlyphOf("Plain sentence")).toBeNull();
    expect(bulletText("• Text after the dot")).toBe("Text after the dot");
    expect(bulletText("2. Second")).toBe("Second");
  });

  test("a big number is not mistaken for a title", () => {
    const pages = [page([{ x0: 64, y0: 60, x1: 200, y1: 98, text: "Result" }, body(160), { x0: 64, y0: 240, x1: 300, y1: 330, text: "42%" }])];
    const m = measureDesignMetrics(pages)!;
    expect(m.numberPt).toBeGreaterThan(m.titlePt);
  });

  test("pages with no text measure to nothing instead of guessing", () => {
    expect(measureDesignMetrics([page([])])).toBeNull();
    expect(measureDesignMetrics([])).toBeNull();
  });

  test("several references merge into one weighted rule set", () => {
    const merged = mergeMetrics([metricsFixture({ sampledPages: 2, bodyPt: 16 }), metricsFixture({ sampledPages: 6, bodyPt: 20 })])!;
    expect(merged.sampledPages).toBe(8);
    expect(merged.bodyPt).toBeGreaterThan(16);
    expect(merged.bodyPt).toBeLessThanOrEqual(20);
    expect(mergeMetrics([])).toBeNull();
  });

  test("the measured numbers are written out for the model to copy", () => {
    const text = describeMetrics(metricsFixture()).join("\n");
    expect(text).toContain("title 30pt");
    expect(text).toContain("line height 1.4x");
    expect(text).toContain("dot");
  });
});

describe("measured rules reach the renderer", () => {
  test("the measured type scale replaces the size guess", () => {
    const guessed = typeScale({ typography: SAMPLE_PROFILE.typography, rules: null });
    const measured = typeScale({ typography: SAMPLE_PROFILE.typography, rules: metricsFixture({ titlePt: 54, bodyPt: 24 }) });
    expect(measured.body).toBe(24);
    expect(measured.body).not.toBe(guessed.body);
    expect(measured.title).toBeGreaterThan(measured.body);
  });

  test("a reference at another page size is scaled to the slide", () => {
    const metrics = metricsFixture({ pageHeightPt: 540, titlePt: 54 });
    expect(typeScale({ typography: SAMPLE_PROFILE.typography, rules: metrics }).title).toBe(54);
  });

  test("margins keep the same proportions as the reference", () => {
    const margins = measuredMargins(metricsFixture({ marginLeftPt: 64, marginRightPt: 96 }), "16:9")!;
    expect(margins.left).toBeCloseTo((64 / 960) * 1280, 0);
    expect(margins.right).toBeCloseTo((96 / 960) * 1280, 0);
    expect(margins.left).toBeLessThan(margins.right);
  });

  test("no metrics keeps the built-in margins and sizes", () => {
    expect(measuredMargins(null, "16:9")).toBeNull();
    const fallback = typeScale({ typography: SAMPLE_PROFILE.typography, rules: null });
    expect(fallback.body).toBe(20);
  });
});

describe("the export follows the measured rules", () => {
  const assets = { imagePath: () => null, logoPath: null };
  const withMetrics = (metrics: DesignMetrics | null): StyleProfile => ({ ...SAMPLE_PROFILE, rules: { ...SAMPLE_PROFILE.rules, source: metrics ? "mixed" : "default", metrics } });

  test("titles, bullets and margins match the reference instead of the defaults", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const { sampleSlide } = await import("../src/layout/samples.ts");
    const plan = buildSlidePlan(sampleSlide("bullets"), withMetrics(metricsFixture({ titlePt: 30, bodyPt: 16, marginLeftPt: 64 })), "16:9", assets);
    const title = plan.ops.find((o) => o.kind === "text" && o.key === "title");
    const bullets = plan.ops.find((o) => o.kind === "text" && o.key === "bullets");
    expect(title && title.kind === "text" ? title.fontSize : 0).toBe(30);
    expect(bullets && bullets.kind === "text" ? bullets.fontSize : 0).toBe(16);
    expect(title && title.kind === "text" ? title.box.x : 0).toBeCloseTo(85, 0);
  });

  test("a dash marker reaches the exported paragraphs", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const { sampleSlide } = await import("../src/layout/samples.ts");
    const plan = buildSlidePlan(sampleSlide("bullets"), withMetrics(metricsFixture({ bulletGlyph: "dash" })), "16:9", assets);
    const bullets = plan.ops.find((o) => o.kind === "text" && o.key === "bullets");
    expect(bullets && bullets.kind === "text" ? bullets.paragraphs[0]!.bulletGlyph : null).toBe("dash");
  });

  test("a style that hides the marker exports no bullet", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const { sampleSlide } = await import("../src/layout/samples.ts");
    const plan = buildSlidePlan(sampleSlide("bullets"), withMetrics(metricsFixture({ bulletGlyph: "none" })), "16:9", assets);
    const bullets = plan.ops.find((o) => o.kind === "text" && o.key === "bullets");
    expect(bullets && bullets.kind === "text" ? bullets.paragraphs[0]!.bullet : "absent").toBeUndefined();
  });

  test("the measured body line height reaches the exported text", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const { sampleSlide } = await import("../src/layout/samples.ts");
    const measured = buildSlidePlan(sampleSlide("bullets"), withMetrics(metricsFixture({ lineHeight: 1.8 })), "16:9", assets);
    const plain = buildSlidePlan(sampleSlide("bullets"), withMetrics(null), "16:9", assets);
    const lineOf = (plan: ReturnType<typeof buildSlidePlan>) => {
      const op = plan.ops.find((o) => o.kind === "text" && o.key === "bullets");
      return op && op.kind === "text" ? op.lineSpacingMultiple : 0;
    };
    expect(lineOf(measured)).toBeGreaterThan(lineOf(plain));
  });
});

describe("normalizing the rules block", () => {
  test("a full rules block survives", () => {
    const rules = normalizeRules({ typography: "Titles 36pt", titlePlacement: "top left", spacing: "64pt", bulletStyle: "round dot", numberStyle: "huge", imageStyle: "bleed", colorRoles: ["a", "b"], constraints: ["c"] });
    expect(rules.typography).toBe("Titles 36pt");
    expect(rules.colorRoles).toEqual(["a", "b"]);
    expect(rules.constraints).toEqual(["c"]);
    expect(rules.source).toBe("ai");
  });

  test("missing or junk fields fall back instead of throwing", () => {
    for (const raw of [null, undefined, 42, "text", [], { colorRoles: "not an array", constraints: [1, null, "ok"] }]) {
      const rules = normalizeRules(raw);
      expect(typeof rules.typography).toBe("string");
      expect(Array.isArray(rules.constraints)).toBe(true);
    }
    expect(normalizeRules({ constraints: [1, null, "ok"] }).constraints).toEqual(["ok"]);
  });

  test("metrics are clamped to believable ranges", () => {
    const metrics = normalizeMetrics({ pageWidthPt: 960, pageHeightPt: 540, titlePt: 900, bodyPt: -5, columns: 9, lineHeight: 9, bulletGlyph: "blob", pageNumberCorner: "middle" })!;
    expect(metrics.titlePt).toBeLessThanOrEqual(400);
    expect(metrics.bodyPt).toBeGreaterThanOrEqual(6);
    expect(metrics.columns).toBe(4);
    expect(metrics.lineHeight).toBeLessThanOrEqual(2.4);
    expect(metrics.bulletGlyph).toBe("dot");
    expect(metrics.pageNumberCorner).toBe("none");
  });

  test("metrics without a page size are dropped", () => {
    expect(normalizeMetrics({ titlePt: 30 })).toBeNull();
    expect(normalizeMetrics(null)).toBeNull();
  });

  test("an old profile without rules loads with safe defaults", () => {
    const { rules, ...withoutRules } = SAMPLE_PROFILE;
    const { profile, errors } = validateProfile(withoutRules);
    expect(errors).toEqual([]);
    expect(profile).not.toBeNull();
    expect(profile!.rules.source).toBe("default");
    expect(profile!.rules.metrics).toBeNull();
  });

  test("a stored measured profile round-trips unchanged", () => {
    const stored: StyleProfile = {
      ...SAMPLE_PROFILE,
      rules: { source: "mixed", metrics: metricsFixture({ bodyPt: 17.5 }), titlePlacement: "top left", bulletStyle: "dot", numberStyle: "huge", imageStyle: "bleed", spacing: "64pt", typography: "T36 B18", colorRoles: ["primary: titles"], constraints: ["never centre body"] },
    };
    const { profile, errors } = validateProfile(JSON.parse(JSON.stringify(stored)));
    expect(errors).toEqual([]);
    expect(profile!.rules.source).toBe("mixed");
    expect(profile!.rules.metrics?.bodyPt).toBe(17.5);
    expect(profile!.rules.constraints).toEqual(["never centre body"]);
  });
});

describe("the writer sees the rules", () => {
  test("learned rules are added next to the style brief", () => {
    const profile: StyleProfile = { ...SAMPLE_PROFILE, rules: { ...SAMPLE_PROFILE.rules, source: "ai", typography: "Titles 36pt bold", constraints: ["never centre body"] } };
    const prompt = slidesSystemPrompt(profile, { slideCount: 5, language: "en", audience: "", goal: "", instructions: "" } as never, ["title", "bullets", "closing"]);
    expect(prompt).toContain("Design rules learned from the reference deck");
    expect(prompt).toContain("Titles 36pt bold");
  });

  test("a style with no learned rules adds nothing", () => {
    const prompt = slidesSystemPrompt(SAMPLE_PROFILE, { slideCount: 5, language: "en", audience: "", goal: "", instructions: "" } as never, ["title", "bullets", "closing"]);
    expect(prompt).not.toContain("Design rules learned");
  });
});

describe("references on disk", () => {
  test("ingesting a pdf measures its pages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rules-"));
    const files = await ingestFiles(dir, [join(import.meta.dir, "..", "fixtures", "sample-report.pdf")]);
    expect(files[0]!.facts?.pageLayouts?.length).toBe(files[0]!.pages.length);
    const { metrics } = measuredMetrics(files);
    expect(metrics).not.toBeNull();
    expect(metrics!.marginLeftPt).toBeGreaterThan(0);
    expect(metrics!.titlePt).toBeGreaterThan(metrics!.bodyPt);
  });
});
