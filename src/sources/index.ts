import { basename, extname } from "node:path";
import { pdfPageTexts } from "../ingest/pdf.ts";
import { pptxSlideTexts } from "../ingest/pptx.ts";
import { decodeEntities } from "../util/xml.ts";
import { ZipArchive } from "../util/zip.ts";

export type SourceKind = "text" | "markdown" | "pdf" | "docx" | "pptx" | "pasted" | "meeting-notes";

export type SourceText = { file: string; kind: SourceKind; text: string };

export const SOURCE_EXTENSIONS = [".txt", ".md", ".markdown", ".pdf", ".docx", ".pptx"];

export function sourceKind(name: string): SourceKind | null {
  const ext = extname(name).toLowerCase();
  if (ext === ".txt") return "text";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".pptx") return "pptx";
  return null;
}

export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function docxXmlToText(xml: string): string {
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? xml;
  const paragraphs: string[] = [];
  for (const p of body.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    const inner = p[1]!;
    let line = "";
    for (const token of inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
      if (token[1] !== undefined) line += decodeEntities(token[1]);
      else if (token[0] === "<w:tab/>") line += "\t";
      else line += "\n";
    }
    const isListItem = /<w:numPr>/.test(inner);
    const heading = inner.match(/<w:pStyle w:val="(Heading\d|Title)"/)?.[1];
    if (heading && line.trim()) line = `${heading === "Title" ? "#" : "#".repeat(Math.min(6, Number(heading.slice(7)) + 1))} ${line}`;
    else if (isListItem && line.trim()) line = `- ${line}`;
    paragraphs.push(line);
  }
  return cleanText(paragraphs.join("\n"));
}

export async function extractDocx(path: string): Promise<string> {
  const zip = await ZipArchive.open(path);
  const xml = zip.text("word/document.xml");
  if (!xml) throw new Error("Not a Word document (word/document.xml missing)");
  return docxXmlToText(xml);
}

export async function extractSource(path: string, name = basename(path), kindOverride?: SourceKind): Promise<SourceText> {
  const kind = kindOverride ?? sourceKind(name);
  if (!kind) throw new Error(`Unsupported source file: ${name}. Use ${SOURCE_EXTENSIONS.join(", ")}`);
  let text = "";
  switch (kind) {
    case "text":
    case "markdown":
    case "meeting-notes":
    case "pasted":
      text = await Bun.file(path).text();
      break;
    case "pdf":
      text = (await pdfPageTexts(path)).map((t, i) => (t ? `[Page ${i + 1}]\n${t}` : "")).filter(Boolean).join("\n\n");
      break;
    case "docx":
      text = await extractDocx(path);
      break;
    case "pptx":
      text = (await pptxSlideTexts(path)).map((t, i) => (t ? `[Slide ${i + 1}]\n${t}` : "")).filter(Boolean).join("\n\n");
      break;
  }
  return { file: name, kind, text: cleanText(text) };
}

export function chunkText(text: string, size: number): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(" ", size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks;
}
