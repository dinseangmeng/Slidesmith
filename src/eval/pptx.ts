import { ZipArchive } from "../util/zip.ts";
import { parseRels, relsPathFor, resolvePartPath } from "../util/xml.ts";

export type SlideInspection = { part: string; fonts: Record<string, number>; mediaHashes: string[]; issues: string[] };

export type PptxInspection = { slides: SlideInspection[]; fonts: Record<string, number>; issues: string[] };

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

export function xmlIssues(xml: string, label: string): string[] {
  const issues: string[] = [];
  if (CONTROL_CHARS.test(xml)) issues.push(`${label}: contains control characters`);
  const stripped = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  const stack: string[] = [];
  for (const m of stripped.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g)) {
    const [, closing, name, , selfClosing] = m;
    if (selfClosing) continue;
    if (!closing) stack.push(name!);
    else if (stack.pop() !== name) {
      issues.push(`${label}: mismatched tag </${name}>`);
      return issues;
    }
  }
  if (stack.length) issues.push(`${label}: unclosed tag <${stack[stack.length - 1]}>`);
  return issues;
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export function countFonts(xml: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of xml.matchAll(/<a:(?:latin|ea|cs) typeface="([^"]+)"/g)) {
    const name = m[1]!;
    if (name.startsWith("+")) continue;
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

export function inspectPptxArchive(zip: ZipArchive): PptxInspection {
  const issues: string[] = [];
  for (const required of ["[Content_Types].xml", "ppt/presentation.xml"]) if (!zip.has(required)) issues.push(`missing part ${required}`);
  const slideParts = zip
    .names()
    .map((name) => ({ name, n: Number(name.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1] ?? NaN) }))
    .filter((p) => !Number.isNaN(p.n))
    .sort((a, b) => a.n - b.n);
  const slides: SlideInspection[] = [];
  const total: Record<string, number> = {};
  for (const { name } of slideParts) {
    const xml = zip.text(name) ?? "";
    const slideIssues = xmlIssues(xml, name);
    const ids = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]!);
    if (new Set(ids).size !== ids.length) slideIssues.push(`${name}: duplicate shape ids`);
    const rels = parseRels(zip.text(relsPathFor(name)));
    for (const m of xml.matchAll(/r:(?:embed|link|id)="([^"]+)"/g)) {
      if (!rels.has(m[1]!)) slideIssues.push(`${name}: relationship ${m[1]} is missing`);
    }
    const mediaHashes: string[] = [];
    for (const rel of rels.values()) {
      if (/^https?:/i.test(rel.target)) continue;
      const target = resolvePartPath(name, rel.target);
      if (!zip.has(target)) {
        slideIssues.push(`${name}: target ${target} is missing`);
        continue;
      }
      if (target.startsWith("ppt/media/")) {
        const bytes = zip.bytes(target);
        if (!bytes || !bytes.length) slideIssues.push(`${name}: empty media ${target}`);
        else mediaHashes.push(sha256(bytes));
      }
    }
    const inherited = new Set<string>();
    const queue = [name];
    while (queue.length) {
      const part = queue.shift()!;
      for (const rel of parseRels(zip.text(relsPathFor(part))).values()) {
        if (/^https?:/i.test(rel.target)) continue;
        const target = resolvePartPath(part, rel.target);
        if (inherited.has(target)) continue;
        if (target.startsWith("ppt/slideLayouts/") || target.startsWith("ppt/slideMasters/")) {
          inherited.add(target);
          queue.push(target);
        } else if (target.startsWith("ppt/media/") && part !== name) {
          const bytes = zip.bytes(target);
          if (bytes?.length) mediaHashes.push(sha256(bytes));
        }
      }
    }
    const fonts = countFonts(xml);
    for (const [font, n] of Object.entries(fonts)) total[font] = (total[font] ?? 0) + n;
    slides.push({ part: name, fonts, mediaHashes, issues: slideIssues });
    issues.push(...slideIssues);
  }
  return { slides, fonts: total, issues };
}

export async function inspectPptx(path: string): Promise<PptxInspection> {
  return inspectPptxArchive(await ZipArchive.open(path));
}

export function fileHash(bytes: Uint8Array): string {
  return sha256(bytes);
}
