import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PptxGenJS from "pptxgenjs";
import { extractPptxFacts } from "../src/ingest/pptx.ts";
import { applyExactFacts, renderedBackground } from "../src/style/merge.ts";
import { normalizeAiStyle } from "../src/style/schema.ts";
import type { FileFacts, IngestedFile } from "../src/types.ts";

function factsWith(extra: Partial<FileFacts>): FileFacts {
  return { origin: "pptx", slideSize: null, theme: null, usedFonts: [], khmerFonts: [], usedColors: [], colorSource: "file", layoutUsage: [], slideLayouts: [], slideTexts: [], logoCandidates: [], ...extra };
}

function ingested(facts: FileFacts): IngestedFile {
  return { file: "ref.pptx", kind: "pptx", totalPages: 3, pages: [], facts, warnings: [] };
}

describe("rendered colors", () => {
  test("the background follows what the pages look like when it differs from the guess", () => {
    const ai = normalizeAiStyle({}, []);
    const files = [ingested(factsWith({ renderedColors: [{ hex: "#DCEBFA", count: 700 }, { hex: "#1F4E9C", count: 200 }] }))];
    expect(renderedBackground(files)).toBe("#DCEBFA");
    const result = applyExactFacts({ ...ai, palette: { ...ai.palette, background: "#FFFFFF" } }, files);
    expect(result.palette.background).toBe("#DCEBFA");
    expect(result.colorsSnapped.some((c) => c.startsWith("background"))).toBe(true);
  });

  test("a small rendered share does not become the background", () => {
    const files = [ingested(factsWith({ renderedColors: [{ hex: "#336699", count: 120 }, { hex: "#FFFFFF", count: 100 }] }))];
    expect(renderedBackground(files)).toBeNull();
  });

  test("a close background is left alone", () => {
    const ai = normalizeAiStyle({}, []);
    const files = [ingested(factsWith({ renderedColors: [{ hex: "#FEFEFE", count: 900 }] }))];
    const result = applyExactFacts({ ...ai, palette: { ...ai.palette, background: "#FFFFFF" } }, files);
    expect(result.colorsSnapped.some((c) => c.includes("measured on rendered pages"))).toBe(false);
  });
});

describe("logo candidates by content", () => {
  test("an image copied under a different name on every slide is a candidate", async () => {
    const dir = await mkdtemp(join(tmpdir(), "facts-logo-"));
    try {
      const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const deck = new PptxGenJS();
      for (let i = 0; i < 4; i++) {
        const slide = deck.addSlide();
        slide.addText(`Slide ${i}`, { x: 1, y: 1, w: 4, h: 1 });
        slide.addImage({ data: png, x: 8, y: 0.2, w: 1, h: 1 });
      }
      const file = join(dir, "ref.pptx");
      await Bun.write(file, (await deck.write({ outputType: "nodebuffer" })) as Buffer);
      const facts = await extractPptxFacts(file, join(dir, "media"));
      expect(facts.logoCandidates.length).toBe(1);
      expect(facts.logoCandidates[0]!.reason).toContain("4 of 4");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
