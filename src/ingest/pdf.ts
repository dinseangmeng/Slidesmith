import { join } from "node:path";
import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { config } from "../config.ts";
import { run, runOrThrow } from "../util/exec.ts";

export async function pdfPageCount(pdf: string): Promise<number> {
  const out = await runOrThrow(["pdfinfo", pdf]);
  const m = out.match(/^Pages:\s+(\d+)/m);
  if (!m) throw new Error("Could not read PDF page count");
  return Number(m[1]);
}

export async function pdfPageTexts(pdf: string): Promise<string[]> {
  const res = await run(["pdftotext", "-layout", "-enc", "UTF-8", pdf, "-"]);
  if (res.code !== 0) return [];
  return res.stdout.split("\f").map((t) => t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
}

export async function renderPdfPage(pdf: string, pageNumber: number, outFileNoExt: string): Promise<string> {
  await runOrThrow([
    "pdftoppm",
    "-jpeg",
    "-jpegopt",
    "quality=85",
    "-scale-to-x",
    String(config.ingest.renderWidth),
    "-scale-to-y",
    "-1",
    "-f",
    String(pageNumber),
    "-l",
    String(pageNumber),
    "-singlefile",
    pdf,
    outFileNoExt,
  ]);
  return `${outFileNoExt}.jpg`;
}

export function pickPages(total: number, want: number): number[] {
  if (total <= 0) return [];
  if (total <= want) return Array.from({ length: total }, (_, i) => i + 1);
  if (want <= 1) return [1];
  const picks = new Set<number>([1, total]);
  const inner = want - 2;
  for (let i = 1; i <= inner; i++) {
    picks.add(Math.round(1 + (i * (total - 1)) / (inner + 1)));
  }
  return [...picks].sort((a, b) => a - b);
}

export async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true });
}

export async function cleanDir(dir: string, keep: (name: string) => boolean = () => false) {
  try {
    for (const f of await readdir(dir)) if (!keep(f)) await unlink(join(dir, f)).catch(() => {});
  } catch {}
}

export async function moveFile(from: string, to: string) {
  await rename(from, to);
}
