import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { officeToPdf } from "../ingest/index.ts";
import { pdfPageCount } from "../ingest/pdf.ts";
import { runOrThrow } from "../util/exec.ts";

export async function convertPptxToPdf(pptx: string, outDir: string): Promise<string> {
  await mkdir(outDir, { recursive: true });
  return officeToPdf(pptx, outDir);
}

export async function renderPages(pdf: string, outDir: string, opts: { dpi: number; format: "ppm" | "png" }): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const prefix = join(outDir, "page");
  const formatFlags = opts.format === "png" ? ["-png"] : [];
  await runOrThrow(["pdftoppm", "-r", String(opts.dpi), ...formatFlags, pdf, prefix], { timeoutMs: 120_000 });
  const files = (await readdir(outDir)).filter((f) => f.startsWith("page") && f.endsWith(opts.format === "png" ? ".png" : ".ppm"));
  return files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((f) => join(outDir, f));
}

export async function countPdfPages(pdf: string): Promise<number> {
  return pdfPageCount(pdf);
}
