import { basename, extname, join } from "node:path";
import { copyFile, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { config } from "../config.ts";
import { findSoffice, runOrThrow } from "../util/exec.ts";
import { BUNDLED_FONT_DIR, missingFonts } from "../util/fonts.ts";
import { extractPdfFacts, measureColors } from "./pdffacts.ts";
import { pdfPageLayouts } from "./layoutfacts.ts";
import { ensureDir, pdfPageCount, pdfPageTexts, pickPages, renderPdfPage } from "./pdf.ts";
import { extractPptxFacts } from "./pptx.ts";
import type { IngestedFile, FileFacts, ReferencePage } from "../types.ts";

const OOXML = new Set([".pptx", ".potx", ".ppsx", ".pptm"]);
const OFFICE = new Set([".ppt", ".pps", ".odp", ".key"]);
const IMAGES = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const PDF = new Set([".pdf"]);

export const SUPPORTED_EXTENSIONS = [...PDF, ...OOXML, ...OFFICE, ...IMAGES];

type Prepared = {
  source: string;
  kind: IngestedFile["kind"];
  pdf: string | null;
  totalPages: number;
  facts: FileFacts | null;
  warnings: string[];
};

export function classify(file: string): IngestedFile["kind"] | null {
  const ext = extname(file).toLowerCase();
  if (PDF.has(ext)) return "pdf";
  if (OOXML.has(ext)) return "pptx";
  if (OFFICE.has(ext)) return "office";
  if (IMAGES.has(ext)) return "image";
  return null;
}

export async function officeToPdf(file: string, outDir: string): Promise<string> {
  const soffice = findSoffice();
  if (!soffice) throw new Error("LibreOffice (soffice) is required to render PowerPoint files. Install it or export the deck to PDF.");
  const profile = await mkdtemp(join(tmpdir(), "slidesmith-lo-"));
  try {
    const profileFonts = join(profile, "user", "fonts");
    await mkdir(profileFonts, { recursive: true });
    await cp(BUNDLED_FONT_DIR, profileFonts, { recursive: true }).catch(() => {});
    await runOrThrow(
      [soffice, `-env:UserInstallation=${pathToFileURL(profile).href}`, "--headless", "--convert-to", "pdf", "--outdir", outDir, file],
      { timeoutMs: config.ingest.sofficeTimeoutMs },
    );
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  const pdf = join(outDir, `${basename(file, extname(file))}.pdf`);
  if (!(await Bun.file(pdf).exists())) throw new Error(`LibreOffice did not produce a PDF for ${basename(file)}`);
  return pdf;
}

async function prepare(file: string, workDir: string, mediaDir: string): Promise<Prepared> {
  const kind = classify(file);
  if (!kind) throw new Error(`Unsupported file type: ${basename(file)} (supported: ${SUPPORTED_EXTENSIONS.join(", ")})`);
  const warnings: string[] = [];
  if (kind === "image") return { source: file, kind, pdf: null, totalPages: 1, facts: null, warnings };

  let facts: FileFacts | null = null;
  if (kind === "pptx") {
    try {
      facts = await extractPptxFacts(file, mediaDir);
    } catch (e) {
      warnings.push(`Could not read PowerPoint theme data: ${(e as Error).message}`);
    }
  }
  const pdf = kind === "pdf" ? file : await officeToPdf(file, workDir);
  const totalPages = await pdfPageCount(pdf);
  if (facts && facts.slideLayouts.length && facts.slideLayouts.length !== totalPages) {
    warnings.push(`Slide count (${facts.slideLayouts.length}) differs from rendered pages (${totalPages}); hidden slides may be skipped.`);
  }
  if (facts) {
    const missing = await missingFonts([...facts.usedFonts, ...facts.khmerFonts].map((f) => f.name));
    if (missing.length) {
      warnings.push(`Fonts not installed on this machine, page previews may look different: ${missing.join(", ")}`);
    }
  }
  return { source: file, kind, pdf, totalPages, facts, warnings };
}

function allocate(prepared: Prepared[], budget: number): number[] {
  const alloc = prepared.map(() => 0);
  let remaining = Math.max(budget, prepared.length);
  prepared.forEach((p, i) => {
    alloc[i] = 1;
    remaining--;
  });
  while (remaining > 0) {
    let best = -1;
    let bestScore = -Infinity;
    prepared.forEach((p, i) => {
      if (alloc[i]! >= p.totalPages) return;
      const score = p.totalPages / (alloc[i]! + 1);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best < 0) break;
    alloc[best]!++;
    remaining--;
  }
  return alloc;
}

export async function ingestFiles(styleDir: string, files: string[]): Promise<IngestedFile[]> {
  const workDir = join(styleDir, "work");
  const pagesDir = join(styleDir, "pages");
  const mediaDir = join(styleDir, "media");
  await Promise.all([ensureDir(workDir), ensureDir(pagesDir), ensureDir(mediaDir)]);

  const prepared: Prepared[] = [];
  for (const f of files) prepared.push(await prepare(f, workDir, mediaDir));

  const alloc = allocate(prepared, config.ingest.maxReferencePages);
  const results: IngestedFile[] = [];

  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]!;
    const tag = String(i + 1).padStart(2, "0");
    const pages: ReferencePage[] = [];

    if (p.kind === "image") {
      const ext = extname(p.source).toLowerCase().replace(".jpeg", ".jpg");
      const rel = `pages/${tag}-p001${ext}`;
      await copyFile(p.source, join(styleDir, rel));
      pages.push({ sourceFile: basename(p.source), pageNumber: 1, image: rel, text: "", layoutName: null });
    } else if (p.pdf) {
      const texts = await pdfPageTexts(p.pdf);
      const selected = pickPages(p.totalPages, alloc[i]!);
      if (!p.facts) {
        try {
          p.facts = await extractPdfFacts({ pdf: p.pdf, totalPages: p.totalPages, samplePages: selected, pageTexts: texts, mediaDir, prefix: tag });
        } catch (e) {
          p.warnings.push(`Could not read PDF fonts/colors: ${(e as Error).message}`);
        }
      }
      if (p.facts && p.kind !== "pdf") {
        p.facts.renderedColors = await measureColors(p.pdf, selected).catch(() => []);
      }
      if (p.facts && !p.facts.pageLayouts?.length) {
        const measured = await pdfPageLayouts(p.pdf).catch(() => []);
        const wanted = new Set(selected);
        p.facts.pageLayouts = measured.filter((_, idx) => wanted.has(idx + 1));
      }
      for (const n of selected) {
        const base = `${tag}-p${String(n).padStart(3, "0")}`;
        await renderPdfPage(p.pdf, n, join(pagesDir, base));
        pages.push({
          sourceFile: basename(p.source),
          pageNumber: n,
          image: `pages/${base}.jpg`,
          text: (p.facts?.slideTexts[n - 1] || texts[n - 1] || "").slice(0, config.ingest.maxTextCharsPerPage),
          layoutName: p.facts?.slideLayouts[n - 1] ?? null,
        });
      }
    }

    results.push({
      file: basename(p.source),
      kind: p.kind,
      totalPages: p.totalPages,
      pages,
      facts: p.facts,
      warnings: p.warnings,
    });
  }

  await rm(workDir, { recursive: true, force: true }).catch(() => {});
  return results;
}
