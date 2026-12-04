import { join } from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { config } from "../config.ts";
import { run, runOrThrow } from "../util/exec.ts";
import { canonicalFamily, isKhmerFamily, parsePdfFontName } from "../util/fonts.ts";
import { readPnmFile } from "../util/pnm.ts";
import { encodePng, rasterToRgba } from "../util/png.ts";
import { aspectLabel } from "./pptx.ts";
import { pdfPageLayouts } from "./layoutfacts.ts";
import { pickPages } from "./pdf.ts";
import type { FileFacts } from "../types.ts";

const KHMER = /[ក-៿᧠-᧿]/;
const FONT_SCAN_PAGES = 40;
const COLOR_SAMPLE_WIDTH = 480;
const COLOR_MERGE_DISTANCE = 40;
const COLOR_MIN_SHARE = 0.001;
const MAX_COLORS = 12;
const PT_TO_EMU = 12700;

type ImageRow = { page: number; type: string; width: number; height: number; object: number; index: number };

function redmean(a: number, b: number): number {
  const r1 = a >> 16, g1 = (a >> 8) & 255, b1 = a & 255;
  const r2 = b >> 16, g2 = (b >> 8) & 255, b2 = b & 255;
  const rm = (r1 + r2) / 2;
  return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2);
}

const hex = (c: number) => `#${c.toString(16).padStart(6, "0").toUpperCase()}`;

async function pageSize(pdf: string): Promise<FileFacts["slideSize"]> {
  const out = await runOrThrow(["pdfinfo", pdf]);
  const m = out.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return { widthEmu: Math.round(w * PT_TO_EMU), heightEmu: Math.round(h * PT_TO_EMU), aspect: aspectLabel(w, h) };
}

async function fontUsage(pdf: string, totalPages: number, hasKhmer: boolean) {
  const pages = pickPages(totalPages, FONT_SCAN_PAGES);
  const perFamily = new Map<string, { pages: Set<number>; bold: boolean }>();
  for (const p of pages) {
    const res = await run(["pdffonts", "-f", String(p), "-l", String(p), pdf]);
    if (res.code !== 0) continue;
    for (const line of res.stdout.split("\n").slice(2)) {
      const raw = line.trim().split(/\s+/)[0];
      if (!raw) continue;
      const parsed = parsePdfFontName(raw);
      if (!parsed) continue;
      const fam = await canonicalFamily(parsed.family);
      const cur = perFamily.get(fam) ?? { pages: new Set<number>(), bold: false };
      cur.pages.add(p);
      cur.bold ||= parsed.bold;
      perFamily.set(fam, cur);
    }
  }
  const all = [...perFamily.entries()].map(([name, v]) => ({ name, count: v.pages.size, bold: v.bold })).sort((a, b) => b.count - a.count);
  const khmer = hasKhmer ? all.filter((f) => isKhmerFamily(f.name)).map(({ name, count }) => ({ name, count })) : [];
  return { usedFonts: all.slice(0, 8), khmerFonts: khmer.slice(0, 4) };
}

export async function measureColors(pdf: string, pages: number[]): Promise<{ hex: string; count: number }[]> {
  const dir = await mkdtemp(join(tmpdir(), "slidesmith-px-"));
  const counts = new Map<number, number>();
  let total = 0;
  try {
    for (const p of pages) {
      const base = join(dir, `p${p}`);
      const res = await run(["pdftoppm", "-aa", "no", "-aaVector", "no", "-f", String(p), "-l", String(p), "-singlefile", "-scale-to-x", String(COLOR_SAMPLE_WIDTH), "-scale-to-y", "-1", pdf, base]);
      if (res.code !== 0) continue;
      const img = await readPnmFile(`${base}.ppm`);
      const n = img.width * img.height;
      for (let i = 0; i < n; i++) {
        const c = img.channels === 3 ? (img.data[i * 3]! << 16) | (img.data[i * 3 + 1]! << 8) | img.data[i * 3 + 2]! : img.data[i]! * 0x010101;
        counts.set(c, (counts.get(c) ?? 0) + 1);
      }
      total += n;
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  if (!total) return [];

  const sortedColors = [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]);
  const clusters: { center: number; count: number }[] = [];
  for (const [color, n] of sortedColors) {
    const near = clusters.find((c) => redmean(c.center, color) < COLOR_MERGE_DISTANCE);
    if (near) near.count += n;
    else if (n / total >= COLOR_MIN_SHARE / 4) clusters.push({ center: color, count: n });
    if (clusters.length > 200) break;
  }
  return clusters
    .filter((c) => c.count / total >= COLOR_MIN_SHARE)
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_COLORS)
    .map((c) => ({ hex: hex(c.center), count: Math.round((c.count / total) * 1000) }));
}

async function listImages(pdf: string): Promise<ImageRow[]> {
  const res = await run(["pdfimages", "-list", pdf]);
  if (res.code !== 0) return [];
  const rows: ImageRow[] = [];
  const perPage = new Map<number, number>();
  for (const line of res.stdout.split("\n").slice(2)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 12) continue;
    const page = Number(c[0]);
    const index = perPage.get(page) ?? 0;
    perPage.set(page, index + 1);
    rows.push({ page, type: c[2]!, width: Number(c[3]), height: Number(c[4]), object: Number(c[10]), index });
  }
  return rows;
}

async function extractImage(pdf: string, row: ImageRow, mask: ImageRow | null, outPath: string): Promise<number | null> {
  const dir = await mkdtemp(join(tmpdir(), "slidesmith-img-"));
  try {
    const res = await run(["pdfimages", "-f", String(row.page), "-l", String(row.page), pdf, join(dir, "x")]);
    if (res.code !== 0) return null;
    const files = (await readdir(dir)).sort();
    const pick = (r: ImageRow) => files.find((f) => f.startsWith(`x-${String(r.index).padStart(3, "0")}.`));
    const imgFile = pick(row);
    if (!imgFile || !/\.(ppm|pgm)$/.test(imgFile)) return null;
    const img = await readPnmFile(join(dir, imgFile));
    const maskFile = mask ? pick(mask) : undefined;
    const m = maskFile && /\.(ppm|pgm)$/.test(maskFile) ? await readPnmFile(join(dir, maskFile)) : null;
    const png = encodePng(img.width, img.height, rasterToRgba(img, m));
    await Bun.write(outPath, png);
    return png.length;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function logoCandidates(pdf: string, totalPages: number, mediaDir: string, prefix: string): Promise<FileFacts["logoCandidates"]> {
  const rows = await listImages(pdf);
  const byObject = new Map<number, { first: ImageRow; mask: ImageRow | null; pages: Set<number> }>();
  rows.forEach((r, i) => {
    if (r.type !== "image") return;
    const next = rows[i + 1];
    const mask = next && next.type === "smask" && next.page === r.page ? next : null;
    const cur = byObject.get(r.object);
    if (cur) cur.pages.add(r.page);
    else byObject.set(r.object, { first: r, mask, pages: new Set([r.page]) });
  });

  const threshold = Math.max(2, Math.ceil(totalPages * 0.5));
  const candidates = [...byObject.values()]
    .filter((c) => c.pages.size >= threshold)
    .filter((c) => {
      const { width: w, height: h } = c.first;
      return Math.min(w, h) >= 16 && Math.max(w, h) / Math.min(w, h) <= 5;
    })
    .sort((a, b) => a.first.width * a.first.height - b.first.width * b.first.height);

  const out: FileFacts["logoCandidates"] = [];
  for (const c of candidates) {
    if (out.length >= config.ingest.maxLogoCandidates) break;
    const name = `${prefix}-obj${c.first.object}.png`;
    const bytes = await extractImage(pdf, c.first, c.mask, join(mediaDir, name));
    if (bytes) out.push({ file: `media/${name}`, bytes, reason: `repeated on ${c.pages.size} of ${totalPages} pages${c.mask ? ", has transparency" : ""}` });
  }
  return out;
}

export async function extractPdfFacts(opts: {
  pdf: string;
  totalPages: number;
  samplePages: number[];
  pageTexts: string[];
  mediaDir: string;
  prefix: string;
}): Promise<FileFacts> {
  const hasKhmer = opts.pageTexts.some((t) => KHMER.test(t));
  const [slideSize, fonts, usedColors, logos, layouts] = await Promise.all([
    pageSize(opts.pdf),
    fontUsage(opts.pdf, opts.totalPages, hasKhmer),
    measureColors(opts.pdf, opts.samplePages),
    logoCandidates(opts.pdf, opts.totalPages, opts.mediaDir, opts.prefix),
    pdfPageLayouts(opts.pdf).catch(() => []),
  ]);
  const wanted = new Set(opts.samplePages);
  return {
    origin: "pdf",
    colorSource: "pixels",
    slideSize,
    theme: null,
    usedFonts: fonts.usedFonts,
    khmerFonts: fonts.khmerFonts,
    usedColors,
    layoutUsage: [],
    slideLayouts: [],
    slideTexts: [],
    pageLayouts: layouts.filter((_, i) => wanted.has(i + 1)),
    logoCandidates: logos,
  };
}
