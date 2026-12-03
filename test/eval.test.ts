import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { colorPresence, deltaE, hexToRgb, paletteAdherence, presenceScore, referenceCoverage, rgbToHex } from "../src/eval/color.ts";
import { estimateCost } from "../src/eval/estimate.ts";
import { colorExtractionScore, fontExtractionScore } from "../src/eval/extraction.ts";
import { normalizeJudge } from "../src/eval/judge.ts";
import { countFonts, fileHash, inspectPptx, xmlIssues } from "../src/eval/pptx.ts";
import { isPass, summarize, toContactSheet, toCsv, toMarkdown, type ReferenceResult } from "../src/eval/report.ts";
import { buildSampleDeck, sampleLayouts } from "../src/eval/sample.ts";
import { exportScore, fontScore, layoutScore, logoScore, PASS_SCORE, totalScore } from "../src/eval/score.ts";
import { SAMPLE_PROFILE } from "../src/layout/samples.ts";
import type { Raster } from "../src/util/pnm.ts";

const solid = (hex: string, width = 40, height = 40): Raster => {
  const [r, g, b] = hexToRgb(hex)!;
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) data.set([r, g, b], i * 3);
  return { width, height, channels: 3, data };
};

const withPatch = (base: string, patch: string, fraction: number): Raster => {
  const raster = solid(base);
  const [r, g, b] = hexToRgb(patch)!;
  const pixels = Math.round(raster.width * raster.height * fraction);
  for (let i = 0; i < pixels; i++) raster.data.set([r, g, b], i * 3);
  return raster;
};

const palette = ["#1F4E79", "#2E75B6", "#F2A93B", "#FFFFFF", "#F3F5F7", "#1F2933", "#6B7785"];

describe("color metrics", () => {
  test("hex and distance basics", () => {
    expect(hexToRgb("#1F4E79")).toEqual([31, 78, 121]);
    expect(hexToRgb("nope")).toBeNull();
    expect(rgbToHex([31, 78, 121])).toBe("#1F4E79");
    expect(deltaE([255, 255, 255], [255, 255, 255])).toBe(0);
    expect(deltaE([255, 255, 255], [0, 0, 0])).toBeGreaterThan(90);
  });

  test("a slide drawn in the brand palette scores high, a foreign color scores low", () => {
    expect(paletteAdherence([solid("#1F4E79")], palette).score).toBe(100);
    expect(paletteAdherence([solid("#D62828")], palette).score).toBeLessThan(40);
  });

  test("white and gray count as neutral, so adherence alone cannot tell a branded slide from a blank one", () => {
    expect(paletteAdherence([solid("#FFFFFF")], palette).score).toBe(100);
  });

  test("presence catches a blank slide: brand colors must actually appear", () => {
    const blank = colorPresence([solid("#FFFFFF")], ["#1F4E79", "#2E75B6", "#F2A93B"]);
    expect(blank.every((p) => p.share === 0)).toBe(true);
    expect(presenceScore(blank)).toBe(0);
    const branded = colorPresence([withPatch("#FFFFFF", "#1F4E79", 0.05)], ["#1F4E79", "#2E75B6", "#F2A93B"]);
    expect(branded.find((p) => p.hex === "#1F4E79")!.score).toBe(1);
    expect(presenceScore(branded)).toBeGreaterThan(30);
    expect(presenceScore(branded)).toBeLessThan(100);
  });

  test("neutral brand colors are not required to appear", () => {
    expect(colorPresence([solid("#FFFFFF")], ["#FFFFFF", "#808080"])).toEqual([]);
    expect(presenceScore([])).toBe(100);
  });
});

describe("extraction metrics", () => {
  const used = [{ hex: "#145DCB", count: 900 }, { hex: "#047857", count: 300 }, { hex: "#FFFFFF", count: 5000 }];

  test("learned colors close to the reference's real colors score high", () => {
    expect(colorExtractionScore({ ...SAMPLE_PROFILE.palette, primary: "#145DCB", secondary: "#047857", accent: "#145DCB" }, used)).toBe(100);
    expect(colorExtractionScore({ ...SAMPLE_PROFILE.palette, primary: "#D62828", secondary: "#FFB703", accent: "#8338EC" }, used)).toBeLessThan(50);
    expect(colorExtractionScore(SAMPLE_PROFILE.palette, [])).toBeNull();
  });

  test("fonts are scored by how much of the reference's text they cover", () => {
    const fonts = { ...SAMPLE_PROFILE.fonts, heading: "Koulen", body: "Battambang", khmerHeading: null, khmerBody: null, alsoUsed: [] };
    expect(fontExtractionScore(fonts, [{ name: "Koulen", count: 30 }, { name: "Battambang", count: 70 }])).toBe(100);
    expect(fontExtractionScore(fonts, [{ name: "Koulen", count: 25 }, { name: "Arial", count: 75 }])).toBe(25);
    expect(fontExtractionScore(fonts, [])).toBeNull();
  });
});

describe("scoring", () => {
  test("the total ignores metrics that do not apply and uses the weights", () => {
    const all = { palette: 100, fonts: 100, layouts: 100, logo: 100, export: 100, refColors: 100, refFonts: 100, renderColors: 100 };
    expect(totalScore(all)).toBe(100);
    expect(totalScore({ ...all, logo: null, refColors: null, refFonts: null, renderColors: null })).toBe(100);
    expect(totalScore({ ...all, export: 0 })).toBe(75);
    expect(totalScore({ palette: 0, fonts: 0, layouts: 0, logo: null, export: 0, refColors: null, refFonts: null })).toBe(0);
  });

  test("component scores", () => {
    expect(fontScore({ Koulen: 6, Arial: 4 }, ["koulen"])).toBe(60);
    expect(fontScore({}, ["Koulen"])).toBe(0);
    expect(layoutScore(["title", "bullets", "closing"], ["title", "bullets", "cards", "timeline", "closing"])).toBe(33);
    expect(layoutScore(["bullets"], ["title", "closing"])).toBe(100);
    expect(logoScore(3, 6)).toBe(50);
    expect(logoScore(0, 0)).toBe(0);
    expect(exportScore({ converted: false, pagesMatch: true, structureIssues: 0 })).toBe(0);
    expect(exportScore({ converted: true, pagesMatch: true, structureIssues: 0 })).toBe(100);
    expect(exportScore({ converted: true, pagesMatch: false, structureIssues: 2 })).toBe(50);
    expect(exportScore({ converted: true, pagesMatch: true, structureIssues: 9 })).toBe(70);
  });

  test("the pass mark", () => {
    expect(PASS_SCORE).toBe(80);
    expect(isPass(80, "ok")).toBe(true);
    expect(isPass(79, "ok")).toBe(false);
    expect(isPass(100, "failed")).toBe(false);
  });
});

describe("pptx checks", () => {
  test("well-formedness problems are reported", () => {
    expect(xmlIssues("<a><b/></a>", "x")).toEqual([]);
    expect(xmlIssues("<a><b></a>", "x")[0]).toContain("mismatched");
    expect(xmlIssues("<a><b>", "x")[0]).toContain("unclosed");
    expect(xmlIssues("<a>\u0001</a>", "x")[0]).toContain("control characters");
    expect(xmlIssues('<?xml version="1.0"?><!-- c --><a t="1>2"/>', "x")).toEqual([]);
  });

  test("fonts are counted from text runs and theme fonts are ignored", () => {
    const xml = '<a:rPr><a:latin typeface="Koulen"/><a:ea typeface="Battambang"/><a:cs typeface="Battambang"/></a:rPr><a:rPr><a:latin typeface="+mj-lt"/></a:rPr>';
    expect(countFonts(xml)).toEqual({ Koulen: 1, Battambang: 2 });
  });

  test("an exported deck is valid, uses the style fonts and embeds the logo unchanged", async () => {
    const { buildPptx } = await import("../src/export/pptx.ts");
    const dir = await mkdtemp(join(tmpdir(), "slide-eval-"));
    try {
      const deckDir = join(dir, "deck");
      const styleDir = join(dir, "style");
      await mkdir(join(deckDir, "images"), { recursive: true });
      await mkdir(join(styleDir, "media"), { recursive: true });
      await copyFile("fixtures/logo.png", join(styleDir, "media", "logo.png"));
      const profile = { ...SAMPLE_PROFILE, fonts: { ...SAMPLE_PROFILE.fonts, heading: "Koulen", body: "Battambang", khmerHeading: "Koulen", khmerBody: "Battambang" }, logo: { present: true, position: "top-right" as const, file: "media/logo.png" } };
      const { deck } = buildSampleDeck(profile, "Eval test");
      const pptx = await buildPptx(deck, profile, { deckDir, styleDir });
      const out = join(dir, "deck.pptx");
      await Bun.write(out, (await pptx.write({ outputType: "nodebuffer" })) as Buffer);
      const inspection = await inspectPptx(out);
      expect(inspection.issues).toEqual([]);
      expect(inspection.slides.length).toBe(deck.slides.length);
      expect(Object.keys(inspection.fonts).some((f) => ["Koulen", "Battambang"].includes(f))).toBe(true);
      const hash = fileHash(await Bun.file("fixtures/logo.png").bytes());
      const withLogo = inspection.slides.filter((s) => s.mediaHashes.includes(hash)).length;
      expect(withLogo).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("sample decks, estimates and the judge", () => {
  test("the sample deck uses the style's layouts between a title and a closing slide", () => {
    const layouts = sampleLayouts({ layouts: [{ id: "bullets", description: "", frequency: "often" }, { id: "bullets", description: "", frequency: "often" }, { id: "cards", description: "", frequency: "sometimes" }, { id: "title", description: "", frequency: "often" }] });
    expect(layouts).toEqual(["title", "bullets", "cards", "closing"]);
    expect(sampleLayouts(SAMPLE_PROFILE).length).toBeLessThanOrEqual(10);
    const { deck } = buildSampleDeck({ ...SAMPLE_PROFILE, aspect: "4:3" }, "T");
    expect(deck.aspect).toBe("4:3");
    expect(deck.slides[0]!.layout).toBe("title");
  });

  test("the cost estimate names what is spent and is zero without AI flags", () => {
    expect(estimateCost(10, { analyze: false, write: false, judge: false, images: false })).toEqual({ total: 0, lines: [] });
    const full = estimateCost(10, { analyze: true, write: true, judge: true, images: true });
    expect(full.lines).toHaveLength(4);
    expect(full.total).toBeGreaterThan(2);
    expect(estimateCost(2, { analyze: true, write: false, judge: false, images: false }).total).toBeCloseTo(0.01);
  });

  test("judge answers are clamped and defaulted", () => {
    expect(normalizeJudge({ color: 9, font: 0, layout: "4", spacing: 3.6, logo: null, overall: 5, notes: "x".repeat(900) })).toMatchObject({ color: 5, font: 1, layout: 4, overall: 5 });
    expect(normalizeJudge(null)).toEqual({ color: 1, font: 1, layout: 1, spacing: 1, logo: 1, overall: 1, notes: "" });
    expect(normalizeJudge({ notes: "x".repeat(900) }).notes).toHaveLength(600);
  });
});

describe("reports", () => {
  const result = (patch: Partial<ReferenceResult> = {}): ReferenceResult => ({
    name: "Brand, <one>",
    sources: ["a.pptx"],
    mode: "draft, sample slides",
    status: "ok",
    error: null,
    styleId: "s1",
    profile: { analyzed: false, palette: { primary: "#1F4E79" }, fonts: { heading: "Koulen", body: "Battambang", khmerHeading: null, khmerBody: null }, layouts: ["title", "bullets"], logo: { present: true, position: "top-left" } },
    fontsInstalled: [{ name: "Koulen", installed: false }],
    metrics: { palette: 80, fonts: 100, layouts: 100, logo: 50, export: 100, refColors: 90, refFonts: null },
    score: 88,
    pass: true,
    issues: ["file: something odd"],
    colors: [{ hex: "#1F4E79", share: 0.2, nearest: "#1F4E79", deltaE: 0, neutral: false }],
    slides: ["brand/slides/page-1.png"],
    referencePages: ["brand/reference/1.jpg"],
    aiCost: 0.1234,
    judge: null,
    seconds: 3,
    ...patch,
  });

  test("the CSV quotes fields with commas and keeps one row per reference", () => {
    const csv = toCsv([result(), result({ name: "Second", status: "failed", error: "no profile", score: 0, pass: false, metrics: null })]);
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toStartWith('"Brand, <one>",ok,88,true');
    expect(lines[2]).toContain("no profile");
  });

  test("the markdown report states the pass count, flags fonts and lists failures", () => {
    const md = toMarkdown([result(), result({ name: "Broken", status: "failed", error: "LibreOffice crashed", pass: false, metrics: null, profile: null })], { startedAt: "now", flags: { analyze: false }, refsDir: "eval/refs", estimatedCost: 0 });
    expect(md).toContain("**1 of 2**");
    expect(md).toContain("free sample mode");
    expect(md).toContain("Fonts not installed on this machine");
    expect(md).toContain("failed: LibreOffice crashed");
    expect(md).toContain("n/a");
  });

  test("the contact sheet escapes names and shows both rows", () => {
    const html = toContactSheet([result()]);
    expect(html).toContain("Brand, &lt;one&gt;");
    expect(html).not.toContain("<one>");
    expect(html).toContain('src="brand/reference/1.jpg"');
    expect(html).toContain('src="brand/slides/page-1.png"');
  });

  test("the summary counts passes, failures and cost", () => {
    expect(summarize([result(), result({ score: 60, pass: false, aiCost: 1 }), result({ status: "failed", pass: false, score: 0, aiCost: 0 })])).toEqual({ total: 3, passed: 1, failed: 1, averageScore: 74, cost: 1.1234 });
  });
});

describe("the evaluation command", () => {
  const tools = Boolean(Bun.which("pdftoppm")) && Boolean(Bun.which("soffice") ?? Bun.which("libreoffice") ?? (Bun.file("/Applications/LibreOffice.app/Contents/MacOS/soffice").size > 0 ? "x" : null));
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "slide-eval-cli-"));
    await mkdir(join(dir, "refs"), { recursive: true });
    await copyFile("fixtures/sample-deck.pptx", join(dir, "refs", "fixture.pptx"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("a run that would call an AI model stops with the estimate unless --yes is given", async () => {
    const proc = Bun.spawn(["bun", "scripts/eval-styles.ts", "--refs", join(dir, "refs"), "--out", join(dir, "out-gate"), "--analyze", "--judge"], {
      env: { ...process.env, OPENROUTER_API_KEY: "test-key-not-used" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(2);
    expect(stdout).toContain("Estimated AI cost");
    expect(stdout).toContain("Nothing was spent");
    expect(await Bun.file(join(dir, "out-gate", "report.md")).exists()).toBe(false);
  }, 60_000);

  test("an empty references folder is a clear error", async () => {
    await mkdir(join(dir, "empty"), { recursive: true });
    const proc = Bun.spawn(["bun", "scripts/eval-styles.ts", "--refs", join(dir, "empty"), "--out", join(dir, "out-empty")], { stdout: "pipe", stderr: "pipe" });
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(1);
    expect(stderr).toContain("No references found");
  }, 60_000);

  test.skipIf(!tools)("free mode evaluates a reference end to end and writes every report file", async () => {
    const proc = Bun.spawn(["bun", "scripts/eval-styles.ts", "--refs", join(dir, "refs"), "--out", join(dir, "out-free")], { stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    expect(stdout).toContain("Free mode");
    for (const file of ["report.md", "scores.csv", "index.html", "results.json"]) expect(await Bun.file(join(dir, "out-free", file)).exists()).toBe(true);
    const data = (await Bun.file(join(dir, "out-free", "results.json")).json()) as { results: ReferenceResult[] };
    const first = data.results[0]!;
    expect(first.status).toBe("ok");
    expect(first.aiCost).toBe(0);
    expect(first.metrics!.export).toBe(100);
    expect(first.slides.length).toBeGreaterThan(0);
    expect(await Bun.file(join(dir, "out-free", first.slides[0]!)).exists()).toBe(true);
    expect(await Bun.file(join(dir, "out-free", "fixture", "deck.pptx")).exists()).toBe(true);
  }, 240_000);
});

describe("render-to-render coverage", () => {
  const solid = (rgb: [number, number, number], size = 20): Raster => {
    const data = new Uint8Array(size * size * 3);
    for (let i = 0; i < size * size; i++) data.set(rgb, i * 3);
    return { width: size, height: size, channels: 3, data };
  };

  test("a white export does not cover a blue reference", () => {
    const reference = [{ hex: "#DCEBFA", count: 800 }, { hex: "#FFFFFF", count: 200 }];
    expect(referenceCoverage([solid([255, 255, 255])], reference).score).toBeLessThan(40);
  });

  test("an export in the reference colors scores high", () => {
    const reference = [{ hex: "#DCEBFA", count: 800 }, { hex: "#FFFFFF", count: 200 }];
    expect(referenceCoverage([solid([220, 235, 250])], reference).score).toBeGreaterThanOrEqual(75);
  });

  test("no usable reference colors gives no score", () => {
    expect(referenceCoverage([solid([0, 0, 0])], []).score).toBeNull();
  });
});

describe("inherited media", () => {
  test("a logo placed on the slide master counts for every slide", async () => {
    const dir = await mkdtemp(join(tmpdir(), "inherit-"));
    try {
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const logoPath = join(dir, "logo.png");
      await Bun.write(logoPath, png);
      const { buildPptx } = await import("../src/export/pptx.ts");
      const built = buildSampleDeck(SAMPLE_PROFILE, "Inherit");
      const profile = { ...SAMPLE_PROFILE, logo: { present: true, position: "top-right" as const, file: "logo.png" } };
      const pptx = await buildPptx(built.deck, profile, { deckDir: dir, styleDir: dir });
      const file = join(dir, "deck.pptx");
      await Bun.write(file, (await pptx.write({ outputType: "nodebuffer" })) as Buffer);
      const inspection = await inspectPptx(file);
      const hash = fileHash(png);
      const withLogo = inspection.slides.filter((s) => s.mediaHashes.includes(hash)).length;
      expect(withLogo).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
