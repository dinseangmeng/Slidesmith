import type { FreeElement, Slide } from "../deck/types.ts";
import { decorFill, resolveColor, seriesColors, slideBackground, slideColors, weightValue, type SlideColors } from "../layout/colors.ts";
import { boxes, cardInnerBoxes, type DecorShape, timelineBoxes, toInches, type Align, type Aspect, type Box, type SlideGeometry } from "../layout/geometry.ts";
import { hasKhmer, LINE_HEIGHT, splitScriptRuns } from "../layout/text.ts";
import type { BulletGlyph, StyleProfile } from "../types.ts";

export type Run = { text: string; fontFace: string; lang?: string };

export type Paragraph = { runs: Run[]; bullet?: "bullet" | "number"; bulletGlyph?: BulletGlyph; numberAt?: number; bold?: boolean; color?: string; sizeScale?: number; spaceAfterPt?: number };

export type TextOp = {
  kind: "text";
  key: string;
  box: Box;
  paragraphs: Paragraph[];
  fontSize: number;
  color: string;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  bold: boolean;
  italic: boolean;
  lineSpacingMultiple: number;
  shrink: boolean;
};

export type ShapeOp = {
  kind: "shape";
  shape: "rect" | "rtTriangle" | "ellipse" | "roundRect" | "line";
  box: Box;
  fill: string | null;
  transparency: number;
  flipH?: boolean;
  line?: { color: string; width: number } | null;
};

export type ImageOp = { kind: "image"; file: string; box: Box; mode: "cover" | "contain"; align?: "left" | "center" | "right" };

export type DecorImageOp = { kind: "decorImage"; variant: "wash" | "waves"; box: Box; color: string; opacity: number };

export type ChartOp = { kind: "chart"; box: Box; chart: NonNullable<Slide["chart"]>; colors: string[]; textColor: string; mutedColor: string; fontFace: string; fontSize: number };

export type TableOp = {
  kind: "table";
  box: Box;
  headers: string[];
  rows: string[][];
  fontSize: number;
  headerFill: string;
  stripeFill: string;
  textColor: string;
  fontFace: string;
  khmerFontFace: string;
};

export type SlideOp = TextOp | ShapeOp | ImageOp | DecorImageOp | ChartOp | TableOp;

export type SlidePlan = { master: "STYLE" | "STYLE_IMAGE"; ops: SlideOp[]; notes: string; geometry: SlideGeometry; background: string | null };

export type PlanAssets = { imagePath: (slide: Slide) => string | null; logoPath: string | null; deckFile?: (rel: string) => string };

const BROWSER_SINGLE_LINE = 1.2;

export const hex = (c: string) => c.replace(/^#/, "").toUpperCase();

type Fonts = { heading: string; body: string; khmerHeading: string; khmerBody: string };

function fontsOf(profile: StyleProfile): Fonts {
  return {
    heading: profile.fonts.heading,
    body: profile.fonts.body,
    khmerHeading: profile.fonts.khmerHeading ?? profile.fonts.khmerBody ?? profile.fonts.heading,
    khmerBody: profile.fonts.khmerBody ?? profile.fonts.khmerHeading ?? profile.fonts.body,
  };
}

export function runsFor(text: string, role: "heading" | "body", fonts: Fonts, uppercase = false): Run[] {
  return splitScriptRuns(text).map((r) => {
    if (r.khmer) return { text: r.text, fontFace: role === "heading" ? fonts.khmerHeading : fonts.khmerBody, lang: "km-KH" };
    return { text: uppercase ? r.text.toLocaleUpperCase() : r.text, fontFace: role === "heading" ? fonts.heading : fonts.body };
  });
}

function lineMultiple(texts: (string | null | undefined)[], measured = 0): number {
  const base = measured > 0 ? measured : texts.some((t) => hasKhmer(t)) ? LINE_HEIGHT.khmer : LINE_HEIGHT.latin;
  return Math.round((base / BROWSER_SINGLE_LINE) * 100) / 100;
}

export function buildSlidePlan(slide: Slide, profile: StyleProfile, aspect: Aspect, assets: PlanAssets, pageNumber: number | null = null): SlidePlan {
  const g = boxes(slide.layout, aspect, profile, slide);
  const c: SlideColors = slideColors(profile.palette, g.tone, slide.design);
  const fonts = fontsOf(profile);
  const titleBold = weightValue(profile.typography.weight) >= 600;
  const upper = profile.typography.titleCase === "upper";
  const ops: SlideOp[] = [];
  const fit = slide.fit ?? {};
  const hasFit = Object.keys(fit).length > 0;
  const size = (key: string, base: number) => Math.min(base, fit[key] ?? base);

  const text = (
    key: string,
    box: Box | undefined,
    value: string | null | undefined,
    base: number,
    o: { role?: "heading" | "body"; align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; color: string; bold?: boolean; italic?: boolean; uppercase?: boolean },
  ) => {
    if (!box || !value) return;
    const lines = value.split("\n");
    ops.push({
      kind: "text",
      key,
      box,
      paragraphs: lines.map((line) => ({ runs: runsFor(line, o.role ?? "body", fonts, o.uppercase) })),
      fontSize: size(key, base),
      color: o.color,
      align: o.align ?? "left",
      valign: o.valign ?? "top",
      bold: o.bold ?? false,
      italic: o.italic ?? false,
      lineSpacingMultiple: lineMultiple([value], g.bodyLineHeight),
      shrink: !hasFit,
    });
  };

  const bullets = (key: string, box: Box | undefined, items: string[], base: number, o: { color: string; numbered?: boolean; heading?: { text: string; color: string } | null; align?: Align }) => {
    if (!box || (!items.length && !o.heading?.text)) return;
    const fontSize = size(key, base);
    const paragraphs: Paragraph[] = [];
    if (o.heading?.text) paragraphs.push({ runs: runsFor(o.heading.text, "heading", fonts), bold: true, color: o.heading.color, sizeScale: 1.15, spaceAfterPt: Math.round(fontSize * 0.4) });
    const marker = o.numbered ? "number" : "bullet";
    const glyph = o.numbered ? "number" : g.bulletGlyph;
    items.forEach((item, i) =>
      paragraphs.push({ runs: runsFor(item, "body", fonts), bullet: glyph === "none" ? undefined : marker, bulletGlyph: glyph, numberAt: o.numbered ? i + 1 : undefined, spaceAfterPt: Math.round(fontSize * 0.45) }),
    );
    ops.push({
      kind: "text",
      key,
      box,
      paragraphs,
      fontSize,
      color: o.color,
      align: o.align ?? "left",
      valign: "top",
      bold: false,
      italic: false,
      lineSpacingMultiple: lineMultiple([...items, o.heading?.text], g.bodyLineHeight),
      shrink: !hasFit,
    });
  };

  const decor = () => {
    for (const d of g.decor) ops.push(decorOp(d, decorFill(profile.palette, d.color, slide.design)));
  };

  const imageBox = g.boxes.image;
  const customChrome = Boolean(imageBox) || Boolean(slide.design?.hideStyleLogo) || Boolean(slide.design?.decorColor) || Boolean(slide.design?.hideDecor);
  const master: SlidePlan["master"] = customChrome ? "STYLE_IMAGE" : "STYLE";
  if (!imageBox && customChrome) decor();
  if (imageBox) {
    const file = assets.imagePath(slide);
    if (file) ops.push({ kind: "image", file, box: imageBox, mode: "cover" });
    else ops.push({ kind: "shape", shape: "rect", box: imageBox, fill: profile.palette.surface, transparency: 0 });
    if (g.boxes.scrim) ops.push({ kind: "shape", shape: "rect", box: g.boxes.scrim, fill: g.tone === "on-light" ? "#FFFFFF" : "#000000", transparency: Math.round((1 - g.scrimOpacity) * 100) });
    if (g.boxes.panel) ops.push({ kind: "shape", shape: "rect", box: g.boxes.panel, fill: profile.palette.surface, transparency: 6 });
    decor();
  }

  const pushElement = (el: FreeElement) => {
    const box = { x: el.x, y: el.y, w: el.w, h: el.h };
    const transparency = Math.round((1 - el.opacity) * 100);
    const fill = resolveColor(profile.palette, el.fill);
    const stroke = resolveColor(profile.palette, el.stroke);
    const line = stroke && el.strokeWidth ? { color: stroke, width: el.strokeWidth } : null;
    if (el.kind === "shape") {
      if (el.shape === "line") ops.push({ kind: "shape", shape: "line", box: { ...box, h: 0 }, fill: null, transparency, line: { color: stroke ?? fill ?? profile.palette.text, width: Math.max(1, el.strokeWidth || el.h) } });
      else ops.push({ kind: "shape", shape: el.shape === "ellipse" ? "ellipse" : el.shape === "rounded" ? "roundRect" : "rect", box, fill, transparency, line });
    } else if (el.kind === "image" && el.file && assets.deckFile) {
      ops.push({ kind: "image", file: assets.deckFile(el.file), box, mode: el.fit === "cover" ? "cover" : "contain", align: "center" });
    } else if (el.kind === "text") {
      if (fill || line) ops.push({ kind: "shape", shape: "rect", box, fill, transparency, line });
      text(`el:${el.id}`, box, el.text, el.fontSize, {
        align: el.align,
        valign: el.valign,
        color: resolveColor(profile.palette, el.color) ?? profile.palette.text,
        bold: el.bold,
        italic: el.italic,
      });
    }
  };
  for (const el of (slide.elements ?? []).filter((e) => e.behind)) pushElement(el);

  const B = g.basePt;
  const contentTitle = () => text("title", g.boxes.title, slide.title, B.title!, { role: "heading", align: g.align.title, valign: "middle", color: c.title, bold: titleBold, uppercase: upper });

  switch (slide.layout) {
    case "title":
    case "closing":
      text("kicker", g.boxes.kicker, slide.kicker, B.kicker!, { align: g.align.title, color: c.accent, bold: true, uppercase: true });
      contentTitle();
      text("subtitle", g.boxes.subtitle, slide.subtitle, B.subtitle!, { align: g.align.title, color: c.text });
      break;
    case "section":
      text("kicker", g.boxes.kicker, slide.kicker, B.kicker!, { role: "heading", align: g.align.title, color: c.accent, bold: true });
      contentTitle();
      text("subtitle", g.boxes.subtitle, slide.subtitle, B.subtitle!, { align: g.align.title, color: c.muted });
      break;
    case "full-image":
      text("title", g.boxes.title, slide.title, B.title!, { role: "heading", align: g.align.title, valign: "bottom", color: c.title, bold: titleBold, uppercase: upper });
      text("subtitle", g.boxes.subtitle, slide.subtitle, B.subtitle!, { align: g.align.title, color: c.text });
      break;
    case "agenda":
      contentTitle();
      bullets("bullets", g.boxes.bullets, slide.bullets, B.bullets!, { color: c.text, numbered: true });
      break;
    case "bullets":
      contentTitle();
      text("body", g.boxes.body, slide.body, B.body!, { align: g.align.body, color: c.muted });
      bullets("bullets", g.boxes.bullets, slide.bullets, B.bullets!, { color: c.text, align: g.align.body });
      break;
    case "image-left":
    case "image-right":
      contentTitle();
      text("body", g.boxes.body, slide.body, B.body!, { color: c.text });
      bullets("bullets", g.boxes.bullets, slide.bullets, B.bullets!, { color: c.text });
      break;
    case "two-column":
    case "comparison": {
      contentTitle();
      const comparison = slide.layout === "comparison";
      const cols = [g.boxes.colA, g.boxes.colB];
      slide.columns.slice(0, 2).forEach((col, i) => {
        const box = cols[i];
        if (!box) return;
        if (comparison) {
          ops.push({ kind: "shape", shape: "rect", box: { x: box.x - 20, y: box.y - 16, w: box.w + 40, h: box.h + 32 }, fill: c.surface, transparency: 0 });
          ops.push({ kind: "shape", shape: "rect", box: { x: box.x - 20, y: box.y - 16, w: box.w + 40, h: 6 }, fill: i === 0 ? c.muted : c.primary, transparency: 0 });
        }
        bullets(i === 0 ? "colA" : "colB", box, col.bullets, B.colA!, { color: c.text, heading: { text: col.heading, color: i === 0 && comparison ? c.muted : c.title } });
      });
      text("body", g.boxes.body, slide.body, B.body!, { color: c.muted });
      break;
    }
    case "big-number":
      contentTitle();
      if (slide.number) {
        text("number", g.boxes.number, slide.number.value, B.number!, { role: "heading", valign: "bottom", color: c.accent, bold: true });
        text("numberLabel", g.boxes.numberLabel, slide.number.label, B.numberLabel!, { color: c.title, bold: true });
        text("numberCaption", g.boxes.numberCaption, slide.number.caption, B.numberCaption!, { color: c.muted });
      }
      text("body", g.boxes.body, slide.body, B.body!, { valign: "middle", color: c.text });
      break;
    case "cards":
      contentTitle();
      g.cards.forEach((box, i) => {
        const card = slide.cards[i];
        ops.push({ kind: "shape", shape: "rect", box, fill: c.surface, transparency: 0 });
        ops.push({ kind: "shape", shape: "rect", box: { ...box, h: 6 }, fill: c.accent, transparency: 0 });
        if (!card) return;
        const inner = cardInnerBoxes(box, B, Boolean(card.icon || card.image?.file), g.align.body);
        if (inner.image && card.image?.file && assets.deckFile) ops.push({ kind: "image", file: assets.deckFile(card.image.file), box: inner.image, mode: "contain", align: g.align.body });
        text(`cardHeading${i}`, inner.heading, card.heading, B.cardHeading!, { role: "heading", align: g.align.body, color: c.title, bold: true });
        text(`card${i}`, inner.text, card.text, B.card!, { align: g.align.body, color: c.text });
      });
      break;
    case "quote": {
      const q = g.boxes.quote;
      if (q && slide.quote?.text) text("quoteMark", { x: q.x - 56, y: q.y - 40, w: 80, h: 120 }, "“", 105, { color: c.accent, bold: true });
      text("title", g.boxes.title, slide.title, B.title!, { role: "heading", align: g.align.title, color: c.muted, bold: true, uppercase: true });
      text("quote", q, slide.quote?.text, B.quote!, { role: "heading", align: g.align.title, valign: "middle", color: c.title, italic: true });
      text("quoteAuthor", g.boxes.quoteAuthor, slide.quote?.author ? `— ${slide.quote.author}` : null, B.quoteAuthor!, { align: g.align.title, color: c.muted });
      break;
    }
    case "chart":
      contentTitle();
      if (slide.chart && g.boxes.chart && slide.chart.series.length) {
        ops.push({ kind: "chart", box: g.boxes.chart, chart: slide.chart, colors: seriesColors(profile.palette), textColor: c.text, mutedColor: c.muted, fontFace: fonts.body, fontSize: B.chart! });
      }
      text("body", g.boxes.body, slide.body, B.body!, { valign: "middle", color: c.text });
      break;
    case "table":
      contentTitle();
      if (slide.table && g.boxes.table) {
        ops.push({
          kind: "table",
          box: g.boxes.table,
          headers: slide.table.headers,
          rows: slide.table.rows,
          fontSize: size("table", B.table!),
          headerFill: c.primary,
          stripeFill: c.surface,
          textColor: c.text,
          fontFace: fonts.body,
          khmerFontFace: fonts.khmerBody,
        });
      }
      break;
    case "timeline": {
      contentTitle();
      const area = g.boxes.timeline;
      if (area && slide.timeline.length) {
        const t = timelineBoxes(area, slide.timeline.length, B);
        ops.push({ kind: "shape", shape: "rect", box: t.line, fill: c.muted, transparency: 0 });
        slide.timeline.forEach((item, i) => {
          const it = t.items[i];
          if (!it) return;
          ops.push({ kind: "shape", shape: "ellipse", box: it.dot, fill: c.accent, transparency: 0 });
          text(`timelineLabel${i}`, it.label, item.label, B.subtitle!, { role: "heading", align: "center", valign: "bottom", color: c.title, bold: true });
          text(`timeline${i}`, it.text, item.text, B.timeline!, { align: "center", color: c.text });
        });
      }
      break;
    }
  }

  if (customChrome && g.boxes.logo && assets.logoPath) {
    const pos = profile.logo.position;
    ops.push({ kind: "image", file: assets.logoPath, box: g.boxes.logo, mode: "contain", align: pos.endsWith("right") ? "right" : pos === "center" ? "center" : "left" });
  }
  for (const el of (slide.elements ?? []).filter((e) => !e.behind)) pushElement(el);
  if (g.boxes.pageNumber && pageNumber) {
    const left = slide.design?.pageNumber?.endsWith("left");
    text("pageNumber", g.boxes.pageNumber, String(pageNumber), 14, { align: left ? "left" : "right", valign: "middle", color: g.pageNumberOnDecor || g.tone === "on-dark" ? "#FFFFFF" : profile.palette.mutedText, bold: true });
  }
  if (g.boxes.logo2 && slide.design?.logo && assets.deckFile) {
    ops.push({ kind: "image", file: assets.deckFile(slide.design.logo.file), box: g.boxes.logo2, mode: "contain", align: slide.design.logo.position.endsWith("right") ? "right" : "left" });
  }

  return { master, ops, notes: slide.notes, geometry: g, background: slide.design?.background ? slideBackground(profile.palette, slide.design) : null };
}

function decorOp(d: DecorShape, fill: string): SlideOp {
  if (d.kind === "wash" || d.kind === "waves") return { kind: "decorImage", variant: d.kind, box: d.box, color: fill, opacity: d.opacity };
  return { kind: "shape", shape: d.kind === "triangle" ? "rtTriangle" : "rect", box: d.box, fill, transparency: Math.round((1 - d.opacity) * 100), flipH: d.kind === "triangle" };
}

export function masterOps(profile: StyleProfile, aspect: Aspect, logoPath: string | null): { style: SlideOp[]; image: SlideOp[] } {
  const probe = boxes("bullets", aspect, profile, { layout: "bullets", title: "", subtitle: null, kicker: null, body: null, bullets: [], cards: [], image: null });
  const style: SlideOp[] = probe.decor.map((d) => decorOp(d, profile.palette[d.color]));
  if (probe.boxes.logo && logoPath) {
    const pos = profile.logo.position;
    style.push({ kind: "image", file: logoPath, box: probe.boxes.logo, mode: "contain", align: pos.endsWith("right") ? "right" : pos === "center" ? "center" : "left" });
  }
  return { style, image: [] };
}

export function inches(box: Box): Box {
  const b = toInches(box);
  return { x: round3(b.x), y: round3(b.y), w: round3(b.w), h: round3(b.h) };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
