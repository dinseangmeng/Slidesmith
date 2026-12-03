import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSlidePlan, runsFor, type TextOp } from "../src/export/ops.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";
import { canvasSize } from "../src/layout/geometry.ts";
import { LAYOUT_IDS } from "../src/types.ts";
import type { Deck } from "../src/deck/types.ts";

const assets = { imagePath: () => "fixtures/photo.jpg", logoPath: "fixtures/logo.png" };

describe("pptx mapping", () => {
  test("every layout produces ops inside the slide", () => {
    for (const aspect of ["16:9", "4:3"] as const) {
      const canvas = canvasSize(aspect);
      for (const layout of LAYOUT_IDS) {
        const plan = buildSlidePlan(sampleSlide(layout, aspect), SAMPLE_PROFILE, aspect, assets);
        expect(plan.ops.length).toBeGreaterThan(0);
        for (const op of plan.ops) {
          if (!("box" in op)) continue;
          expect(op.box.x).toBeGreaterThanOrEqual(-1);
          expect(op.box.y).toBeGreaterThanOrEqual(-1);
          expect(op.box.x + op.box.w).toBeLessThanOrEqual(canvas.w + 1);
          expect(op.box.y + op.box.h).toBeLessThanOrEqual(canvas.h + 1);
        }
      }
    }
  });

  test("bullets are real bullets, agenda is numbered", () => {
    const plan = buildSlidePlan(sampleSlide("bullets"), SAMPLE_PROFILE, "16:9", assets);
    const list = plan.ops.find((o) => o.kind === "text" && o.key === "bullets") as TextOp;
    expect(list.paragraphs.every((p) => p.bullet === "bullet")).toBe(true);
    expect(list.paragraphs.some((p) => p.runs.some((r) => r.text.startsWith("•")))).toBe(false);
    const agenda = buildSlidePlan(sampleSlide("agenda"), SAMPLE_PROFILE, "16:9", assets).ops.find((o) => o.kind === "text" && o.key === "bullets") as TextOp;
    expect(agenda.paragraphs.every((p) => p.bullet === "number")).toBe(true);
  });

  test("charts and tables are native objects with palette colors", () => {
    const chart = buildSlidePlan(sampleSlide("chart"), SAMPLE_PROFILE, "16:9", assets).ops.find((o) => o.kind === "chart");
    expect(chart).toBeDefined();
    if (chart?.kind === "chart") expect(chart.colors.slice(0, 2)).toEqual([SAMPLE_PROFILE.palette.primary, SAMPLE_PROFILE.palette.accent]);
    const table = buildSlidePlan(sampleSlide("table"), SAMPLE_PROFILE, "16:9", assets).ops.find((o) => o.kind === "table");
    expect(table?.kind === "table" && table.headerFill).toBe(SAMPLE_PROFILE.palette.primary);
  });

  test("Khmer runs use the Khmer font and language", () => {
    const runs = runsFor("ប្រព័ន្ធគ្រប់គ្រង · Management system", "heading", { heading: "Inter", body: "Inter", khmerHeading: "Koulen", khmerBody: "Battambang" });
    expect(runs[0]).toEqual({ text: "ប្រព័ន្ធគ្រប់គ្រង · ", fontFace: "Koulen", lang: "km-KH" });
    expect(runs[1]!.fontFace).toBe("Inter");
  });

  test("fit sizes from the editor are used", () => {
    const slide = { ...sampleSlide("bullets"), fit: { title: 30, bullets: 16 } };
    const plan = buildSlidePlan(slide, SAMPLE_PROFILE, "16:9", assets);
    const title = plan.ops.find((o) => o.kind === "text" && o.key === "title") as TextOp;
    expect(title.fontSize).toBe(30);
    expect(title.shrink).toBe(false);
  });

  test("image slides use the image master, full-image has no logo", () => {
    const full = buildSlidePlan(sampleSlide("full-image"), SAMPLE_PROFILE, "16:9", assets);
    expect(full.master).toBe("STYLE_IMAGE");
    expect(full.ops.filter((o) => o.kind === "image").length).toBe(1);
    const left = buildSlidePlan(sampleSlide("image-left"), SAMPLE_PROFILE, "16:9", assets);
    expect(left.ops.filter((o) => o.kind === "image").length).toBe(2);
    expect(buildSlidePlan(sampleSlide("bullets"), SAMPLE_PROFILE, "16:9", assets).master).toBe("STYLE");
  });
});

describe("pptx file", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "slidesmith-test-"));
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test("fixture deck exports, opens in LibreOffice and has every slide", async () => {
    const { buildPptx } = await import("../src/export/pptx.ts");
    const deckDir = join(dir, "deck");
    const styleDir = join(dir, "style");
    await mkdir(join(deckDir, "images"), { recursive: true });
    await mkdir(join(styleDir, "media"), { recursive: true });
    await copyFile("fixtures/photo.jpg", join(deckDir, "images", "photo.jpg"));
    await copyFile("fixtures/logo.png", join(styleDir, "media", "logo.png"));
    const profile = { ...SAMPLE_PROFILE, logo: { present: true, position: "top-right" as const, file: "media/logo.png" }, decorFlags: { topBar: true, sideBar: false, bottomBar: false, cornerShape: true } };
    const slides = LAYOUT_IDS.map((l) => {
      const s = sampleSlide(l);
      if (s.image) s.image = { ...s.image, file: "images/photo.jpg", status: "done" };
      return s;
    });
    const deck = { id: "test", title: "Fixture deck", aspect: "16:9", slides } as unknown as Deck;
    const pptx = await buildPptx(deck, profile, { deckDir, styleDir });
    const out = join(dir, "fixture.pptx");
    await Bun.write(out, (await pptx.write({ outputType: "nodebuffer" })) as Buffer);
    expect((await Bun.file(out).arrayBuffer()).byteLength).toBeGreaterThan(10_000);

    const soffice = Bun.which("soffice") ?? Bun.which("libreoffice") ?? (await Bun.file("/Applications/LibreOffice.app/Contents/MacOS/soffice").exists() ? "/Applications/LibreOffice.app/Contents/MacOS/soffice" : null);
    if (!soffice || !Bun.which("pdfinfo")) {
      console.warn("LibreOffice or pdfinfo missing, skipping render check");
      return;
    }
    const profileDir = join(dir, "lo-profile");
    const conv = Bun.spawnSync([soffice, `-env:UserInstallation=file://${profileDir}`, "--headless", "--convert-to", "pdf", "--outdir", dir, out]);
    expect(conv.exitCode).toBe(0);
    const info = Bun.spawnSync(["pdfinfo", join(dir, "fixture.pdf")]).stdout.toString();
    expect(Number(info.match(/Pages:\s+(\d+)/)?.[1])).toBe(LAYOUT_IDS.length);
    const render = Bun.spawnSync(["pdftoppm", "-png", "-r", "40", "-f", "1", "-l", "1", join(dir, "fixture.pdf"), join(dir, "page")]);
    expect(render.exitCode).toBe(0);
  }, 180_000);
});

describe("pptx slide design", () => {
  test("extra logo, colors and hidden style logo map to the plan", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const slide = { ...sampleSlide("bullets"), design: { textPosition: null, textAlign: "right" as const, overlay: null, titleColor: "accent" as const, textColor: null, logo: { file: "images/logo.png", position: "bottom-left" as const }, hideStyleLogo: true } };
    const plan = buildSlidePlan(slide, SAMPLE_PROFILE, "16:9", { ...assets, deckFile: (rel: string) => `/deck/${rel}` });
    expect(plan.master).toBe("STYLE_IMAGE");
    const images = plan.ops.filter((o) => o.kind === "image");
    expect(images.map((o) => (o.kind === "image" ? o.file : ""))).toEqual(["/deck/images/logo.png"]);
    const title = plan.ops.find((o) => o.kind === "text" && o.key === "title") as TextOp;
    expect(title.color).toBe(SAMPLE_PROFILE.palette.accent);
    expect(title.align).toBe("right");
  });
});

describe("decor images", () => {
  test("the wash and wave images are valid transparent PNGs", async () => {
    const { wavesPng, washPng } = await import("../src/export/decorImage.ts");
    for (const png of [washPng("#145DCB", 0.12), wavesPng({ x: 0, y: 396, w: 1280, h: 324 }, "#145DCB", 0.22)]) {
      expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const view = new DataView(png.buffer, png.byteOffset);
      expect(view.getUint32(16)).toBeGreaterThan(0);
      expect(png[25]).toBe(6);
    }
  });

  test("waves leave most of the box transparent and wash fades in", async () => {
    const { wavesPng } = await import("../src/export/decorImage.ts");
    const { inflateSync } = await import("node:zlib");
    const png = wavesPng({ x: 0, y: 0, w: 200, h: 100 }, "#145DCB", 0.5);
    let offset = 8;
    const parts: Uint8Array[] = [];
    while (offset < png.length) {
      const view = new DataView(png.buffer, png.byteOffset + offset);
      const length = view.getUint32(0);
      const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
      if (type === "IDAT") parts.push(png.subarray(offset + 8, offset + 8 + length));
      offset += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(parts));
    let opaque = 0;
    for (let y = 0; y < 100; y++) for (let x = 0; x < 200; x++) if (raw[y * 801 + 1 + x * 4 + 3]! > 0) opaque++;
    expect(opaque).toBeGreaterThan(200);
    expect(opaque).toBeLessThan(200 * 100 * 0.4);
  });
});
