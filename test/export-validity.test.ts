import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectPptx } from "../src/eval/pptx.ts";
import { buildPptx, pptxBuffer, uniqueShapeIds } from "../src/export/pptx.ts";
import { ZipArchive } from "../src/util/zip.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";
import { LAYOUT_IDS, type LayoutId, type StyleProfile } from "../src/types.ts";
import type { Deck } from "../src/deck/types.ts";

const decorated: StyleProfile = {
  ...SAMPLE_PROFILE,
  decorFlags: { topBar: true, sideBar: true, bottomBar: true, cornerShape: true, wash: true, waves: true },
};

async function exportDeck(profile: StyleProfile, aspect: "16:9" | "4:3", layouts: readonly LayoutId[] = LAYOUT_IDS) {
  const dir = await mkdtemp(join(tmpdir(), "validity-"));
  try {
    const deck = { id: "validity", title: "Validity", aspect, slides: layouts.map((l) => sampleSlide(l, aspect)) } as unknown as Deck;
    const pptx = await buildPptx(deck, profile, { deckDir: dir, styleDir: dir });
    const file = join(dir, "deck.pptx");
    await Bun.write(file, await pptxBuffer(pptx));
    return { file, inspection: await inspectPptx(file), zip: await ZipArchive.open(file), count: deck.slides.length, cleanup: () => rm(dir, { recursive: true, force: true }) };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

describe("export validity", () => {
  for (const aspect of ["16:9", "4:3"] as const) {
    test(`every layout exports valid parts at ${aspect}, plain and fully decorated`, async () => {
      for (const profile of [SAMPLE_PROFILE, decorated]) {
        const out = await exportDeck(profile, aspect);
        try {
          expect(out.inspection.issues).toEqual([]);
          expect(out.inspection.slides.length).toBe(out.count);
        } finally {
          await out.cleanup();
        }
      }
    });
  }

  test("each layout alone is valid", async () => {
    for (const layout of LAYOUT_IDS) {
      const out = await exportDeck(decorated, "16:9", [layout]);
      try {
        expect(out.inspection.issues, layout).toEqual([]);
      } finally {
        await out.cleanup();
      }
    }
  });

  test("Khmer text carries the Khmer language tag and no XML control characters", async () => {
    const out = await exportDeck(SAMPLE_PROFILE, "16:9");
    try {
      let khmerRuns = 0;
      for (const name of out.zip.names().filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))) {
        const xml = out.zip.text(name) ?? "";
        expect(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(xml), name).toBe(false);
        for (const m of xml.matchAll(/<a:r>([\s\S]*?)<\/a:r>/g)) {
          if (/[ក-៿]/.test(m[1]!)) {
            khmerRuns++;
            expect(m[1]).toContain('lang="km-KH"');
          }
        }
      }
      expect(khmerRuns).toBeGreaterThan(0);
    } finally {
      await out.cleanup();
    }
  });
});

describe("shape ids", () => {
  test("a repeated id is renumbered and the first one is kept", () => {
    const fixed = uniqueShapeIds('<p:cNvPr id="2" name="a"/><p:cNvPr id="2" name="b"/><p:cNvPr id="5" name="c"/>');
    expect(fixed).toBe('<p:cNvPr id="2" name="a"/><p:cNvPr id="6" name="b"/><p:cNvPr id="5" name="c"/>');
  });
});
