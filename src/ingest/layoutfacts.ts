import { decodeEntities } from "../util/xml.ts";
import { run } from "../util/exec.ts";
import type { BulletGlyph, DesignMetrics, PdfPageLayout, TextLine } from "../types.ts";

const BULLET_PREFIX = /^[\u2022\u00b7\u25cf\u25aa\u2023\u2043\u2013\u2014\-*+>]\s*/;
const NUMBER_PREFIX = /^\d{1,2}[.)]\s+/;
const PAGE_NUMBER = /^(?:page\s*)?\d{1,3}(?:\s*(?:\/|of)\s*\d{1,3})?$/i;

const num = (v: string | undefined): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

function textOf(fragment: string): string {
  const words = [...fragment.matchAll(/<word\b[^>]*>([\s\S]*?)<\/word>/g)].map((m) => decodeEntities(m[1]!.trim()));
  return words.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function linesOf(blockFragment: string): TextLine[] {
  const out: TextLine[] = [];
  for (const m of blockFragment.matchAll(/<line\b([^>]*)>([\s\S]*?)<\/line>/g)) {
    const attrs = m[1]!;
    const text = textOf(m[2]!);
    if (!text) continue;
    out.push({ x0: num(/xMin="([\d.]+)"/.exec(attrs)?.[1]), y0: num(/yMin="([\d.]+)"/.exec(attrs)?.[1]), x1: num(/xMax="([\d.]+)"/.exec(attrs)?.[1]), y1: num(/yMax="([\d.]+)"/.exec(attrs)?.[1]), text });
  }
  if (out.length) return out;
  const words = [...blockFragment.matchAll(/<word\b([^>]*)>([\s\S]*?)<\/word>/g)];
  if (!words.length) return out;
  const first = words[0]![1]!;
  const text = words.map((w) => decodeEntities(w[2]!.trim())).filter(Boolean).join(" ");
  if (text) out.push({ x0: num(/xMin="([\d.]+)"/.exec(first)?.[1]), y0: num(/yMin="([\d.]+)"/.exec(first)?.[1]), x1: num(/xMax="([\d.]+)"/.exec(first)?.[1]), y1: num(/yMax="([\d.]+)"/.exec(first)?.[1]), text });
  return out;
}

export function parseBboxLayout(xml: string): PdfPageLayout[] {
  const pages: PdfPageLayout[] = [];
  for (const page of xml.matchAll(/<page\b([^>]*)>([\s\S]*?)<\/page>/g)) {
    const attrs = page[1]!;
    const widthPt = num(/width="([\d.]+)"/.exec(attrs)?.[1]);
    const heightPt = num(/height="([\d.]+)"/.exec(attrs)?.[1]);
    const lines: TextLine[] = [];
    for (const block of page[2]!.matchAll(/<block\b[^>]*>([\s\S]*?)<\/block>/g)) lines.push(...linesOf(block[1]!));
    pages.push({ widthPt, heightPt, lines: lines.filter((l) => l.x1 > l.x0 && l.y1 > l.y0) });
  }
  return pages;
}

export async function pdfPageLayouts(pdf: string): Promise<PdfPageLayout[]> {
  const res = await run(["pdftotext", "-bbox-layout", "-enc", "UTF-8", pdf, "-"]);
  if (res.code !== 0) return [];
  return parseBboxLayout(res.stdout);
}

export function bulletGlyphOf(text: string): BulletGlyph | null {
  const t = text.trimStart();
  if (NUMBER_PREFIX.test(t)) return "number";
  const m = BULLET_PREFIX.exec(t);
  if (!m) return null;
  return /^[-\u2013\u2014]/.test(m[0]) ? "dash" : "dot";
}

export function bulletText(text: string): string {
  return text.trimStart().replace(NUMBER_PREFIX, "").replace(BULLET_PREFIX, "").trim();
}

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const round1 = (v: number) => Math.round(v * 10) / 10;

const round2 = (v: number) => Math.round(v * 100) / 100;

const NUMERAL = /^[\d.,\u00a0'%+\-]{1,8}\s*[%kmbKmB]?$/;

function isNumeral(line: TextLine): boolean {
  const text = line.text.trim();
  return NUMERAL.test(text) && /\d/.test(text);
}

function isPageNumber(line: TextLine, page: PdfPageLayout): boolean {
  if (!PAGE_NUMBER.test(line.text.trim())) return false;
  return line.y1 - line.y0 <= page.heightPt * 0.06;
}

function dominantHeight(heights: number[]): number {
  const buckets = new Map<number, { total: number; count: number }>();
  for (const h of heights) {
    const key = Math.round(h * 2) / 2;
    const cur = buckets.get(key) ?? { total: 0, count: 0 };
    cur.total += h;
    cur.count++;
    buckets.set(key, cur);
  }
  const ranked = [...buckets.values()].sort((a, b) => b.count - a.count || a.total - b.total);
  return ranked.length ? Math.round((ranked[0]!.total / ranked[0]!.count) * 10) / 10 : 0;
}

function fontPt(lineHeightPt: number, fallback: number): number {
  return lineHeightPt > 0 ? round1(lineHeightPt * 0.72) : fallback;
}

type Cluster = { x0: number; x1: number; count: number };

function xClusters(lines: TextLine[]): Cluster[] {
  const sorted = [...lines].sort((a, b) => a.x0 - b.x0);
  const groups: Cluster[] = [];
  for (const line of sorted) {
    const near = groups.find((g) => Math.abs(g.x0 - line.x0) <= 24);
    if (near) {
      near.count++;
      near.x1 = Math.max(near.x1, line.x1);
    } else groups.push({ x0: line.x0, x1: line.x1, count: 1 });
  }
  return groups.sort((a, b) => a.x0 - b.x0);
}

function columnRule(pages: PdfPageLayout[]): { columns: number; gutterPt: number } {
  const votes: { columns: number; gutter: number }[] = [];
  for (const page of pages) {
    if (page.lines.length < 4) continue;
    const groups = xClusters(page.lines).filter((g) => g.count >= 2);
    if (groups.length < 2) continue;
    const spread = groups[groups.length - 1]!.x0 - groups[0]!.x0;
    if (spread < page.widthPt * 0.25) continue;
    const columns = Math.min(4, groups.length);
    const gutter = columns === 2 ? groups[1]!.x0 - groups[0]!.x1 : 0;
    votes.push({ columns, gutter: Math.max(0, gutter) });
  }
  if (!votes.length) return { columns: 1, gutterPt: 0 };
  const counts = new Map<number, number>();
  for (const v of votes) counts.set(v.columns, (counts.get(v.columns) ?? 0) + 1);
  const columns = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  return { columns, gutterPt: columns > 1 ? round1(median(votes.filter((v) => v.columns === columns).map((v) => v.gutter))) : 0 };
}

function pageNumberCorner(pages: PdfPageLayout[]): DesignMetrics["pageNumberCorner"] {
  const seen = new Map<DesignMetrics["pageNumberCorner"], number>();
  for (const page of pages) {
    for (const line of page.lines) {
      if (!PAGE_NUMBER.test(line.text)) continue;
      const h = line.y1 - line.y0;
      if (h > page.heightPt * 0.06) continue;
      const right = line.x0 > page.widthPt / 2;
      const bottom = line.y0 > page.heightPt / 2;
      const key: DesignMetrics["pageNumberCorner"] = bottom ? (right ? "bottom-right" : "bottom-left") : right ? "top-right" : "top-left";
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const hit = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
  return hit && hit[1] >= Math.max(2, Math.ceil(pages.length * 0.4)) ? hit[0] : "none";
}

export function measureDesignMetrics(pages: PdfPageLayout[]): DesignMetrics | null {
  const usable = pages.filter((p) => p.widthPt > 0 && p.heightPt > 0 && p.lines.length > 0);
  if (!usable.length) return null;

  const widthPt = median(usable.map((p) => p.widthPt));
  const heightPt = median(usable.map((p) => p.heightPt));
  const contentLines = (p: PdfPageLayout) => p.lines.filter((l) => !isPageNumber(l, p));

  const heights = usable.flatMap((p) => contentLines(p).map((l) => l.y1 - l.y0)).filter((h) => h > 0);
  if (!heights.length) return null;

  const bodyRef = dominantHeight(heights);
  if (!bodyRef) return null;

  const headingOf = (p: PdfPageLayout): TextLine[] => {
    const headings = contentLines(p)
      .filter((l) => l.y1 - l.y0 >= bodyRef * 1.35 && !isNumeral(l) && bulletGlyphOf(l.text) === null)
      .sort((a, b) => a.y0 - b.y0 || b.y1 - b.y0 - (a.y1 - a.y0));
    if (headings.length) return headings;
    return contentLines(p)
      .filter((l) => !isNumeral(l))
      .sort((a, b) => a.y0 - b.y0)
      .slice(0, 1);
  };

  const titles = usable.flatMap((p) => headingOf(p).slice(0, 1).map((l) => l.y1 - l.y0));
  const titleRef = median(titles);
  const subtitles = usable.flatMap((p) => {
    const heading = headingOf(p)[0];
    if (!heading) return [];
    const next = contentLines(p)
      .filter((l) => l !== heading && l.y0 >= heading.y0 && l.y1 - l.y0 > bodyRef * 1.05 && l.y1 - l.y0 < heading.y1 - heading.y0 * 0.9 && !isNumeral(l))
      .sort((a, b) => a.y0 - b.y0)[0];
    return next ? [next.y1 - next.y0] : [];
  });

  const numerals = usable.flatMap((p) => contentLines(p).filter((l) => isNumeral(l) && l.y1 - l.y0 > bodyRef * 1.4));

  const perPageInsets = usable.map((p) => {
    const lines = contentLines(p);
    const minX = Math.min(...lines.map((l) => l.x0));
    const maxX = Math.max(...lines.map((l) => l.x1));
    const minY = Math.min(...lines.map((l) => l.y0));
    const maxY = Math.max(...lines.map((l) => l.y1));
    return { left: minX, right: p.widthPt - maxX, top: minY, bottom: p.heightPt - maxY };
  });

  const inset = (pick: (i: (typeof perPageInsets)[number]) => number) => round1(Math.min(...perPageInsets.map(pick)));

  const titleCenters = usable.flatMap((p) => {
    const heading = headingOf(p)[0];
    return heading ? [(heading.x0 + heading.x1) / 2 / p.widthPt] : [];
  });
  const centeredTitles = titleCenters.length >= 2 && titleCenters.filter((c) => Math.abs(c - 0.5) < 0.06).length * 2 > titleCenters.length;

  const bulletGlyphs = usable.flatMap((p) => contentLines(p).map((l) => bulletGlyphOf(l.text)).filter((g): g is BulletGlyph => g !== null));
  const glyphCounts = new Map<BulletGlyph, number>();
  for (const g of bulletGlyphs) glyphCounts.set(g, (glyphCounts.get(g) ?? 0) + 1);
  const bulletGlyph = [...glyphCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none";

  const indentSamples = usable.flatMap((p) =>
    contentLines(p)
      .filter((l) => bulletGlyphOf(l.text) !== null)
      .map((l) => {
        const inner = bulletText(l.text);
        const head = l.text.trim().slice(0, l.text.trim().length - inner.length).trim();
        const approxChar = (l.y1 - l.y0) * 0.5;
        return head ? head.length * approxChar + 4 : 0;
      })
      .filter((v) => v > 0 && v < 120),
  );

  const pitches: number[] = [];
  for (const page of usable) {
    const bullets = contentLines(page).filter((l) => bulletGlyphOf(l.text) !== null).sort((a, b) => a.y0 - b.y0);
    for (let i = 1; i < bullets.length; i++) {
      const pitch = bullets[i]!.y0 - bullets[i - 1]!.y0;
      if (pitch > 0 && pitch < bodyRef * 3) pitches.push(pitch);
    }
  }
  const pitch = median(pitches);
  const bodyPt = fontPt(bodyRef, 20);
  const lineHeight = pitch ? round2(clamp(pitch / bodyPt, 1.05, 2)) : 1.3;

  return {
    pageWidthPt: round1(widthPt),
    pageHeightPt: round1(heightPt),
    sampledPages: usable.length,
    marginTopPt: inset((i) => i.top),
    marginRightPt: inset((i) => i.right),
    marginBottomPt: inset((i) => i.bottom),
    marginLeftPt: inset((i) => i.left),
    columns: columnRule(usable).columns,
    gutterPt: columnRule(usable).gutterPt,
    titlePt: fontPt(titleRef, 40),
    subtitlePt: fontPt(median(subtitles), 22),
    bodyPt: fontPt(bodyRef, 20),
    captionPt: fontPt(median(heights.filter((h) => h < bodyRef * 0.85 && h > bodyRef * 0.5)), 14),
    numberPt: numerals.length ? fontPt(median(numerals.map((l) => l.y1 - l.y0)), 0) : 0,
    lineHeight,
    bulletGlyph,
    bulletIndentPt: round1(median(indentSamples) || 0),
    bulletGapPt: pitch ? round1(Math.max(0, pitch - bodyRef)) : 0,
    centeredTitles,
    pageNumberCorner: pageNumberCorner(usable),
  };
}

export function mergeMetrics(list: DesignMetrics[]): DesignMetrics | null {
  if (!list.length) return null;
  if (list.length === 1) return list[0]!;
  const weighted = (pick: (m: DesignMetrics) => number) => {
    const pairs = list.map((m) => ({ v: pick(m), w: m.sampledPages })).filter((p) => p.v > 0);
    const total = pairs.reduce((s, p) => s + p.w, 0);
    return total ? Math.round((pairs.reduce((s, p) => s + p.v * p.w, 0) / total) * 10) / 10 : 0;
  };
  const most = <T>(pick: (m: DesignMetrics) => T): T => {
    const counts = new Map<T, number>();
    for (const m of list) counts.set(pick(m), (counts.get(pick(m)) ?? 0) + m.sampledPages);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  };
  return {
    pageWidthPt: weighted((m) => m.pageWidthPt),
    pageHeightPt: weighted((m) => m.pageHeightPt),
    sampledPages: list.reduce((s, m) => s + m.sampledPages, 0),
    marginTopPt: weighted((m) => m.marginTopPt),
    marginRightPt: weighted((m) => m.marginRightPt),
    marginBottomPt: weighted((m) => m.marginBottomPt),
    marginLeftPt: weighted((m) => m.marginLeftPt),
    columns: most((m) => m.columns),
    gutterPt: weighted((m) => m.gutterPt),
    titlePt: weighted((m) => m.titlePt),
    subtitlePt: weighted((m) => m.subtitlePt),
    bodyPt: weighted((m) => m.bodyPt),
    captionPt: weighted((m) => m.captionPt),
    numberPt: weighted((m) => m.numberPt),
    lineHeight: weighted((m) => m.lineHeight),
    bulletGlyph: most((m) => m.bulletGlyph),
    bulletIndentPt: weighted((m) => m.bulletIndentPt),
    bulletGapPt: weighted((m) => m.bulletGapPt),
    centeredTitles: list.filter((m) => m.centeredTitles).length * 2 > list.length,
    pageNumberCorner: most((m) => m.pageNumberCorner),
  };
}

export function describeMetrics(m: DesignMetrics): string[] {
  const pct = (v: number, total: number) => `${((v / Math.max(total, 1)) * 100).toFixed(1)}%`;
  const lines = [
    `Page ${m.pageWidthPt} x ${m.pageHeightPt} pt, measured on ${m.sampledPages} page${m.sampledPages === 1 ? "" : "s"}`,
    `Margins from measured text boxes: top ${m.marginTopPt}pt (${pct(m.marginTopPt, m.pageHeightPt)}), right ${m.marginRightPt}pt (${pct(m.marginRightPt, m.pageWidthPt)}), bottom ${m.marginBottomPt}pt (${pct(m.marginBottomPt, m.pageHeightPt)}), left ${m.marginLeftPt}pt (${pct(m.marginLeftPt, m.pageWidthPt)})`,
    `Type scale from line heights: title ${m.titlePt}pt, subtitle ${m.subtitlePt}pt, body ${m.bodyPt}pt, caption ${m.captionPt}pt${m.numberPt ? `, big number ${m.numberPt}pt` : ""} (title/body ratio ${(m.titlePt / Math.max(m.bodyPt, 1)).toFixed(2)})`,
    `Body line height ${m.lineHeight}x`,
    `Columns: ${m.columns}${m.gutterPt ? ` with a ${m.gutterPt}pt gutter` : ""}`,
    `Bullet marker: ${m.bulletGlyph}${m.bulletIndentPt ? `, text indented ${m.bulletIndentPt}pt` : ""}${m.bulletGapPt ? `, ${m.bulletGapPt}pt between items` : ""}`,
    `Titles are ${m.centeredTitles ? "centered" : "left-aligned"}`,
    `Slide number: ${m.pageNumberCorner === "none" ? "not found" : m.pageNumberCorner}`,
  ];
  return lines;
}
