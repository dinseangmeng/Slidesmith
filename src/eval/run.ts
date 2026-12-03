import { copyFile, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Deck } from "../deck/types.ts";
import { buildPptx, pptxBuffer } from "../export/pptx.ts";
import { readPnmFile, type Raster } from "../util/pnm.ts";
import { colorPresence, paletteAdherence, presenceScore, referenceCoverage } from "./color.ts";
import { colorExtractionScore, fontExtractionScore } from "./extraction.ts";
import { renderedColorsOf } from "../style/merge.ts";
import { fontAvailability, profileFontNames } from "./fonts.ts";
import { judgeStyleMatch } from "./judge.ts";
import { fileHash, inspectPptx } from "./pptx.ts";
import { isPass, type ProfileSummary, type ReferenceResult } from "./report.ts";
import { convertPptxToPdf, countPdfPages, renderPages } from "./render.ts";
import { buildSampleDeck, EVAL_BRIEF } from "./sample.ts";
import { exportScore, fontScore, layoutScore, logoScore, totalScore, type EvalMetrics } from "./score.ts";

export type EvalReference = { name: string; files: string[] };

export type EvalOptions = { outDir: string; analyze: boolean; write: boolean; judge: boolean; images: boolean; removeStyle?: boolean };

export function slugOf(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "reference";
}

function emptyResult(ref: EvalReference, mode: string): ReferenceResult {
  return { name: ref.name, sources: ref.files.map((f) => basename(f)), mode, status: "ok", error: null, styleId: null, profile: null, fontsInstalled: null, metrics: null, score: 0, pass: false, issues: [], colors: [], slides: [], referencePages: [], aiCost: 0, judge: null, seconds: 0 };
}

export async function evaluateReference(ref: EvalReference, opts: EvalOptions): Promise<ReferenceResult> {
  const started = Date.now();
  const mode = [opts.analyze ? "analyzed" : "draft", opts.write ? "AI-written" : "sample slides"].join(", ");
  const result = emptyResult(ref, mode);
  const dir = join(opts.outDir, slugOf(ref.name));
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const store = await import("../store.ts");
  let styleId: string | null = null;
  try {
    const meta = await store.createStyle(ref.name, ref.files.map((path) => ({ name: basename(path), path })));
    styleId = meta.id;
    result.styleId = meta.id;
    const processed = await store.processStyle(meta.id, { ai: opts.analyze });
    if (processed.status === "failed") throw new Error(processed.error ?? "Style processing failed");
    result.aiCost += processed.analysisCost ?? 0;
    result.issues.push(...processed.warnings.map((w) => `style: ${w}`));
    const record = await store.getStyle(meta.id);
    const profile = record?.profile;
    if (!profile) throw new Error("The style has no profile");
    const styleDir = store.styleDir(meta.id);

    const summary: ProfileSummary = {
      analyzed: opts.analyze,
      palette: { ...profile.palette },
      fonts: { heading: profile.fonts.heading, body: profile.fonts.body, khmerHeading: profile.fonts.khmerHeading, khmerBody: profile.fonts.khmerBody },
      layouts: profile.layouts.map((l) => l.id),
      logo: { present: profile.logo.present, position: profile.logo.position },
    };
    result.profile = summary;
    result.fontsInstalled = await fontAvailability(profile);

    const refDir = join(dir, "reference");
    await mkdir(refDir, { recursive: true });
    const refPages: string[] = [];
    for (const file of record.ingest ?? []) {
      for (const page of file.pages) {
        if (refPages.length >= 4) break;
        const target = join(refDir, `${refPages.length + 1}${page.image.slice(page.image.lastIndexOf("."))}`);
        await copyFile(join(styleDir, page.image), target).catch(() => {});
        refPages.push(target);
      }
    }
    result.referencePages = refPages.map((p) => p.slice(opts.outDir.length + 1));

    const deckDir = join(dir, "deck");
    await mkdir(join(deckDir, "images"), { recursive: true });
    let deck: Deck;
    let exportDeckDir = deckDir;
    if (opts.write) {
      const { createDeck, requireDeck, deckDir: storedDeckDir } = await import("../deck/store.ts");
      const { generateOutline, writeSlides } = await import("../deck/generate.ts");
      const langs = profile.tone.languages.map((l) => l.toLowerCase());
      const created = await createDeck({ title: "Quarterly review", styleId: meta.id, language: langs.some((l) => l.startsWith("km")) ? "km+en" : "en", aspect: profile.aspect === "4:3" ? "4:3" : "16:9", slideCount: 8, text: EVAL_BRIEF }, []);
      const outlined = await generateOutline(created.id, {});
      if (outlined.error) throw new Error(`outline: ${outlined.error}`);
      const written = await writeSlides(created.id, {});
      if (written.error) throw new Error(`write: ${written.error}`);
      if (opts.images) {
        const { generateDeckImages } = await import("../deck/images.ts");
        await generateDeckImages(created.id, {});
      }
      deck = await requireDeck(created.id);
      exportDeckDir = storedDeckDir(created.id);
      result.aiCost += deck.usage.cost;
    } else {
      deck = buildSampleDeck(profile, "Style evaluation sample").deck;
    }

    const pptx = await buildPptx(deck, profile, { deckDir: exportDeckDir, styleDir });
    const pptxPath = join(dir, "deck.pptx");
    await Bun.write(pptxPath, await pptxBuffer(pptx));
    const inspection = await inspectPptx(pptxPath);
    result.issues.push(...inspection.issues.map((i) => `file: ${i}`));

    let converted = false;
    let pagesMatch = false;
    const rasters: Raster[] = [];
    try {
      const pdf = await convertPptxToPdf(pptxPath, join(dir, "pdf"));
      converted = true;
      pagesMatch = (await countPdfPages(pdf)) === deck.slides.length;
      if (!pagesMatch) result.issues.push("render: LibreOffice produced a different number of pages than slides");
      for (const file of (await renderPages(pdf, join(dir, "raster"), { dpi: 40, format: "ppm" })).slice(0, 14)) rasters.push(await readPnmFile(file));
      const pngs = await renderPages(pdf, join(dir, "slides"), { dpi: 70, format: "png" });
      result.slides = pngs.slice(0, 6).map((p) => p.slice(opts.outDir.length + 1));
    } catch (e) {
      result.issues.push(`render: ${(e as Error).message}`);
    }

    const palette = paletteAdherence(rasters, Object.values(profile.palette));
    result.colors = palette.colors;
    const presence = colorPresence(rasters, [profile.palette.primary, profile.palette.secondary, profile.palette.accent]);
    const paletteScore = rasters.length ? Math.round(0.5 * palette.score + 0.5 * presenceScore(presence)) : 0;
    const usedColors = (record.ingest ?? []).flatMap((f) => f.facts?.usedColors ?? []);
    const usedFonts = (record.ingest ?? []).flatMap((f) => [...(f.facts?.usedFonts ?? []), ...(f.facts?.khmerFonts ?? [])]);

    let logo: number | null = null;
    if (profile.logo.present && !profile.logo.file) {
      logo = 0;
      result.issues.push("logo: the style says the reference has a logo but no logo file was chosen, so exports show none");
    } else if (profile.logo.present && profile.logo.file) {
      const bytes = await Bun.file(join(styleDir, profile.logo.file)).bytes().catch(() => null);
      if (bytes) {
        const hash = fileHash(bytes);
        const eligible = deck.slides.map((s, i) => ({ layout: s.layout, i })).filter((s) => s.layout !== "full-image");
        const withLogo = eligible.filter((s) => inspection.slides[s.i]?.mediaHashes.includes(hash)).length;
        logo = logoScore(withLogo, eligible.length);
      }
    }

    const metrics: EvalMetrics = {
      palette: paletteScore,
      refColors: colorExtractionScore(profile.palette, usedColors),
      renderColors: referenceCoverage(rasters, (record.ingest ?? []).flatMap((f) => renderedColorsOf(f))).score,
      refFonts: fontExtractionScore(profile.fonts, usedFonts),
      fonts: fontScore(inspection.fonts, profileFontNames(profile)),
      layouts: layoutScore(deck.slides.map((s) => s.layout), profile.layouts.map((l) => l.id)),
      logo,
      export: exportScore({ converted, pagesMatch, structureIssues: inspection.issues.length }),
    };
    result.metrics = metrics;
    result.score = totalScore(metrics);

    if (opts.judge && result.slides.length && refPages.length) {
      const referenceImages = refPages.filter((p) => /\.(png|jpe?g|webp)$/i.test(p)).slice(0, 3);
      const slideImages = result.slides.slice(0, 3).map((p) => join(opts.outDir, p));
      for (let attempt = 1; attempt <= 2 && !result.judge; attempt++) {
        try {
          const judged = await judgeStyleMatch({ referenceImages, slideImages });
          result.judge = judged.result;
          result.aiCost += judged.cost;
        } catch (e) {
          if (attempt === 2) result.issues.push(`judge: ${(e as Error).message}`);
        }
      }
    }
    result.pass = isPass(result.score, "ok");
  } catch (e) {
    result.status = "failed";
    result.error = (e as Error).message;
    result.pass = false;
  } finally {
    if (opts.removeStyle && styleId) await store.deleteStyle(styleId).catch(() => {});
    result.seconds = Number(((Date.now() - started) / 1000).toFixed(1));
  }
  return result;
}
