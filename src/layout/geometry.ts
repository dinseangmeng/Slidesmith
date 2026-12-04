import type { FontKey, Slide, SlideDesign } from "../deck/types.ts";
import type { BulletGlyph, DecorFlags, DesignMetrics, LayoutId, StyleProfile } from "../types.ts";
import { cardColumns, LAYOUT_CONTRACT } from "./contract.ts";

export type Aspect = "16:9" | "4:3";

export type Box = { x: number; y: number; w: number; h: number };

export type Align = "left" | "center" | "right";

export type PaletteKey = keyof StyleProfile["palette"];

export type DecorShape = { kind: "rect" | "triangle" | "wash" | "waves"; box: Box; color: PaletteKey; opacity: number };

export type TypeScale = { title: number; subtitle: number; kicker: number; body: number; caption: number; number: number; quote: number; cardHeading: number };

export type TextTone = "default" | "on-dark" | "on-light";

export type BoxName =
  | "title"
  | "subtitle"
  | "kicker"
  | "body"
  | "bullets"
  | "colA"
  | "colB"
  | "number"
  | "numberLabel"
  | "numberCaption"
  | "quote"
  | "quoteAuthor"
  | "chart"
  | "table"
  | "timeline"
  | "image"
  | "logo"
  | "logo2"
  | "pageNumber"
  | "scrim"
  | "panel";

export type SlideGeometry = {
  layout: LayoutId;
  aspect: Aspect;
  canvas: { w: number; h: number };
  boxes: Partial<Record<BoxName, Box>>;
  cards: Box[];
  decor: DecorShape[];
  align: { title: Align; body: Align };
  sizes: TypeScale;
  basePt: Record<string, number>;
  tone: TextTone;
  scrimOpacity: number;
  showLogo: boolean;
  pageNumberOnDecor: boolean;
  bulletGlyph: BulletGlyph;
  bulletIndent: number;
  bodyLineHeight: number;
};

export type GeometryProfile = Pick<StyleProfile, "typography" | "logo" | "decoration" | "imagery"> & { decorFlags?: DecorFlags | null; rules?: StyleProfile["rules"] | null };

export type GeometrySlide = Pick<Slide, "layout" | "subtitle" | "kicker" | "body" | "bullets" | "cards" | "image" | "title"> & {
  number?: Slide["number"];
  quote?: Slide["quote"];
  design?: SlideDesign | null;
};

export const PX_PER_INCH = 96;

export const PX_PER_PT = 96 / 72;

export const TEXT_BOXES: readonly BoxName[] = [
  "title",
  "subtitle",
  "kicker",
  "body",
  "bullets",
  "colA",
  "colB",
  "number",
  "numberLabel",
  "numberCaption",
  "quote",
  "quoteAuthor",
  "timeline",
];

export function canvasSize(aspect: Aspect): { w: number; h: number } {
  return aspect === "4:3" ? { w: 960, h: 720 } : { w: 1280, h: 720 };
}

export function canvasInches(aspect: Aspect): { w: number; h: number } {
  return aspect === "4:3" ? { w: 10, h: 7.5 } : { w: 13.333, h: 7.5 };
}

export function toInches(box: Box): Box {
  return { x: box.x / PX_PER_INCH, y: box.y / PX_PER_INCH, w: box.w / PX_PER_INCH, h: box.h / PX_PER_INCH };
}

export function ptToPx(pt: number): number {
  return pt * PX_PER_PT;
}

const TITLE_PT: Record<StyleProfile["typography"]["titleSize"], number> = { small: 28, medium: 34, large: 40, huge: 48 };

const SLIDE_HEIGHT_PT = 540;

type RuleSource = Pick<StyleProfile, "typography"> & { rules?: DesignMetrics | null };

function scaledMetric(value: number, metrics: DesignMetrics): number {
  if (value <= 0) return 0;
  const reference = metrics.pageHeightPt > 0 ? metrics.pageHeightPt : SLIDE_HEIGHT_PT;
  return Math.round((value * SLIDE_HEIGHT_PT) / reference);
}

export function typeScale(profile: RuleSource): TypeScale {
  const metrics = profile.rules ?? null;
  const title = metrics?.titlePt ? scaledMetric(metrics.titlePt, metrics) : (TITLE_PT[profile.typography.titleSize] ?? 40);
  const body = metrics?.bodyPt ? scaledMetric(metrics.bodyPt, metrics) : 20;
  return {
    title,
    subtitle: metrics?.subtitlePt ? scaledMetric(metrics.subtitlePt, metrics) : Math.round(title * 0.55),
    kicker: 14,
    body,
    caption: metrics?.captionPt ? scaledMetric(metrics.captionPt, metrics) : 14,
    number: metrics?.numberPt ? scaledMetric(metrics.numberPt, metrics) : 88,
    quote: Math.round(title * 0.75),
    cardHeading: Math.max(12, Math.round(body * 1.1)),
  };
}

export function measuredMargins(metrics: DesignMetrics | null, aspect: Aspect): { top: number; right: number; bottom: number; left: number } | null {
  if (!metrics) return null;
  const { w: W, h: H } = canvasSize(aspect);
  const scaled = (valuePt: number, pagePt: number, canvasPx: number, ceilPx: number) =>
    Math.round(Math.min(ceilPx, Math.max(16, (valuePt / Math.max(pagePt, 1)) * canvasPx)));
  const left = scaled(metrics.marginLeftPt, metrics.pageWidthPt, W, W * 0.2);
  const right = scaled(metrics.marginRightPt, metrics.pageWidthPt, W, W * 0.2);
  const top = scaled(metrics.marginTopPt, metrics.pageHeightPt, H, H * 0.2);
  const bottom = scaled(metrics.marginBottomPt, metrics.pageHeightPt, H, H * 0.2);
  if (!left && !right && !top && !bottom) return null;
  return { top, right, bottom, left };
}

const DECOR_RULES: { flag: keyof DecorFlags; pattern: RegExp }[] = [
  { flag: "topBar", pattern: /\b(top|header|upper)\b[^.;,]{0,24}\b(bar|band|stripe|strip|line|rule|banner)\b|\b(bar|band|stripe|banner)\b[^.;,]{0,16}\b(at|along|across) the top\b/i },
  { flag: "sideBar", pattern: /\b(left|side|vertical)\b[^.;,]{0,24}\b(bar|band|stripe|strip|rule|line)\b/i },
  { flag: "bottomBar", pattern: /\b(bottom|footer|lower)\b[^.;,]{0,24}\b(bar|band|stripe|strip|line|rule)\b|\b(bar|band|stripe)\b[^.;,]{0,16}\b(at|along|across) the bottom\b/i },
  { flag: "cornerShape", pattern: /\b(triangle|triangles|corner|corners|diagonal|wedge|chevron|geometric)\b/i },
  { flag: "wash", pattern: /\b(gradient|glow|wash|translucent|haze)\b/i },
  { flag: "waves", pattern: /\b(waves?|wavy|contours?|ripples?|arcs?|swirls?)\b/i },
];

const OUTLINE_ONLY = /[^.;,]*\b(outline[d]?|line[- ]?art|thin|dotted|wire\w*|emblems?|dividers?|section)\b[^.;,]*/gi;
const TABLE_PHRASE = /[^.;,]*\btables?\b[^.;,]*/gi;

export function deriveDecor(profile: Pick<StyleProfile, "decoration"> & { decorFlags?: DecorFlags | null }): DecorFlags {
  if (profile.decorFlags) return { ...profile.decorFlags };
  const text = [profile.decoration.background, profile.decoration.shapes, profile.decoration.accents].join(". ").replace(TABLE_PHRASE, "");
  const flags: DecorFlags = { topBar: false, sideBar: false, bottomBar: false, cornerShape: false, wash: false, waves: false };
  for (const rule of DECOR_RULES) {
    const searched = rule.flag === "cornerShape" ? text.replace(OUTLINE_ONLY, "") : text;
    if (rule.pattern.test(searched)) flags[rule.flag] = true;
  }
  return flags;
}

export type WavePoint = { x: number; y: number };

export function wavePaths(box: Box): WavePoint[][] {
  const count = 8;
  const step = 16;
  const paths: WavePoint[][] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const baseline = box.y + box.h * (0.2 + 0.7 * t);
    const amplitude = box.h * (0.07 + 0.05 * t);
    const phase = i * 0.55;
    const points: WavePoint[] = [];
    for (let x = 0; x <= box.w; x += step) {
      points.push({ x: box.x + x, y: Number((baseline + amplitude * Math.sin((2 * Math.PI * x) / (box.w * 0.85) + phase)).toFixed(2)) });
    }
    paths.push(points);
  }
  return paths;
}

export function decorShapes(flags: DecorFlags, aspect: Aspect): DecorShape[] {
  const { w, h } = canvasSize(aspect);
  const shapes: DecorShape[] = [];
  if (flags.wash) shapes.push({ kind: "wash", box: { x: 0, y: 0, w, h }, color: "primary", opacity: 0.12 });
  if (flags.waves) shapes.push({ kind: "waves", box: { x: 0, y: Math.round(h * 0.45), w, h: Math.round(h * 0.55) }, color: "primary", opacity: 0.22 });
  if (flags.topBar) shapes.push({ kind: "rect", box: { x: 0, y: 0, w, h: 12 }, color: "primary", opacity: 1 });
  if (flags.sideBar) shapes.push({ kind: "rect", box: { x: 0, y: 0, w: 16, h }, color: "primary", opacity: 1 });
  if (flags.bottomBar) shapes.push({ kind: "rect", box: { x: 0, y: h - 10, w, h: 10 }, color: "accent", opacity: 1 });
  if (flags.cornerShape) {
    const size = Math.round(h * 0.22);
    shapes.push({ kind: "triangle", box: { x: w - size, y: h - size, w: size, h: size }, color: "accent", opacity: 0.85 });
  }
  return shapes;
}

export const LOGO_SIZE = { w: 132, h: 52 };

export function logoBox(position: StyleProfile["logo"]["position"], aspect: Aspect): Box | null {
  const { w, h } = canvasSize(aspect);
  const pad = 24;
  const lw = LOGO_SIZE.w;
  const lh = LOGO_SIZE.h;
  switch (position) {
    case "top-left":
      return { x: pad, y: pad, w: lw, h: lh };
    case "top-right":
      return { x: w - pad - lw, y: pad, w: lw, h: lh };
    case "bottom-left":
      return { x: pad, y: h - pad - lh, w: lw, h: lh };
    case "bottom-right":
      return { x: w - pad - lw, y: h - pad - lh, w: lw, h: lh };
    case "center":
      return { x: (w - lw) / 2, y: h - pad - lh, w: lw, h: lh };
    default:
      return null;
  }
}

type Area = { left: number; top: number; right: number; bottom: number };

const areaBox = (a: Area): Box => ({ x: a.left, y: a.top, w: a.right - a.left, h: a.bottom - a.top });

function stack(area: Area, items: { name: BoxName; h: number }[], gap: number, valign: "top" | "center" | "bottom"): Partial<Record<BoxName, Box>> {
  const total = items.reduce((sum, it) => sum + it.h, 0) + gap * Math.max(0, items.length - 1);
  const avail = area.bottom - area.top;
  let y = valign === "top" ? area.top : valign === "center" ? area.top + Math.max(0, (avail - total) / 2) : area.bottom - total;
  y = Math.max(area.top, y);
  const out: Partial<Record<BoxName, Box>> = {};
  for (const it of items) {
    const h = Math.min(it.h, area.bottom - y);
    out[it.name] = { x: area.left, y, w: area.right - area.left, h: Math.max(0, h) };
    y += it.h + gap;
  }
  return out;
}

function splitColumns(area: Area, count: number, gap: number): Box[] {
  const w = (area.right - area.left - gap * (count - 1)) / count;
  return Array.from({ length: count }, (_, i) => ({ x: area.left + i * (w + gap), y: area.top, w, h: area.bottom - area.top }));
}

function cardGrid(area: Area, count: number, gap: number, columns: number | null = null, cardHeight: number | null = null): Box[] {
  const cols = Math.max(1, Math.min(count, columns ?? cardColumns(count)));
  const rows = Math.ceil(count / cols);
  const w = (area.right - area.left - gap * (cols - 1)) / cols;
  const fullH = (area.bottom - area.top - gap * (rows - 1)) / rows;
  const h = cardHeight ? Math.max(40, Math.min(cardHeight, fullH)) : fullH;
  const out: Box[] = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, count - row * cols);
    const offset = ((cols - inRow) * (w + gap)) / 2;
    const col = i - row * cols;
    out.push({ x: area.left + offset + col * (w + gap), y: area.top + row * (h + gap), w, h });
  }
  return out;
}

function round(box: Box): Box {
  return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
}

function hasImage(slide: GeometrySlide): boolean {
  return Boolean(slide.image && (slide.image.file || slide.image.status === "pending" || slide.image.status === "generating" || slide.image.prompt));
}

export function baseSizes(layout: LayoutId, sizes: TypeScale): Record<string, number> {
  const titleScale = layout === "title" || layout === "closing" ? 1.25 : layout === "section" ? 1.1 : 1;
  return {
    title: layout === "quote" ? sizes.subtitle : Math.round(sizes.title * titleScale),
    subtitle: sizes.subtitle,
    kicker: layout === "section" ? Math.round(sizes.title * 0.8) : sizes.kicker,
    body: sizes.body,
    bullets: layout === "agenda" ? Math.round(sizes.body * 1.2) : sizes.body,
    colA: sizes.body,
    colB: sizes.body,
    number: sizes.number,
    numberLabel: sizes.subtitle,
    numberCaption: sizes.caption,
    quote: sizes.quote,
    quoteAuthor: sizes.body,
    timeline: Math.round(sizes.body * 0.9),
    cardHeading: sizes.cardHeading,
    card: Math.round(sizes.body * 0.85),
    table: Math.round(sizes.body * 0.8),
    chart: sizes.caption,
  };
}

const FONT_KEY_OF: Record<string, FontKey> = {
  title: "title",
  subtitle: "subtitle",
  kicker: "kicker",
  body: "body",
  bullets: "bullets",
  colA: "columns",
  colB: "columns",
  card: "cards",
  cardHeading: "cardHeading",
  number: "number",
  numberLabel: "number",
  numberCaption: "number",
  quote: "quote",
  quoteAuthor: "quote",
  table: "table",
  timeline: "timeline",
  chart: "chart",
};

export function scaleSizes(base: Record<string, number>, scale: Partial<Record<FontKey, number>> | null): Record<string, number> {
  if (!scale) return base;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(base)) {
    const f = scale[FONT_KEY_OF[k] ?? (k as FontKey)] ?? 1;
    out[k] = Math.max(8, Math.min(200, Math.round(v * f)));
  }
  return out;
}

function clampBox(box: Box, canvas: { w: number; h: number }): Box {
  const w = Math.max(8, Math.min(canvas.w, box.w));
  const h = Math.max(8, Math.min(canvas.h, box.h));
  return { x: Math.max(0, Math.min(canvas.w - w, box.x)), y: Math.max(0, Math.min(canvas.h - h, box.y)), w, h };
}

export function boxes(layout: LayoutId, aspect: Aspect, profile: GeometryProfile, slide: GeometrySlide): SlideGeometry {
  const canvas = canvasSize(aspect);
  const { w: W, h: H } = canvas;
  const metrics = profile.rules?.metrics ?? null;
  const sizes = typeScale({ typography: profile.typography, rules: metrics });
  const flags = deriveDecor(profile);
  const decor = slide.design?.hideDecor ? [] : decorShapes(flags, aspect);
  const margin = aspect === "4:3" ? 56 : 64;
  const measured = measuredMargins(metrics, aspect) ?? { top: margin, right: margin, bottom: margin, left: margin };
  const contract = LAYOUT_CONTRACT[layout];
  const slot = contract.imageSlot;
  const withImage = slot !== null && (contract.imageRequired || hasImage(slide));
  const fullBg = withImage && slot === "full-bg";
  const design = slide.design ?? null;
  const showLogo = layout !== "full-image" && !design?.hideStyleLogo && profile.logo.position !== "none" && Boolean(profile.logo.present || (profile.logo as { file?: string | null }).file);
  const logo = showLogo ? logoBox(profile.logo.position, aspect) : null;
  let logo2 = design?.logo ? logoBox(design.logo.position, aspect) : null;
  if (logo2 && logo && intersects(logo2, logo)) {
    const shift = logo2.w + 12;
    logo2 = { ...logo2, x: logo2.x + (logo2.x > W / 2 ? -shift : shift) };
  }

  const area: Area = {
    left: measured.left + (flags.sideBar ? 16 : 0),
    top: measured.top + (flags.topBar ? 8 : 0),
    right: W - measured.right,
    bottom: H - measured.bottom - (flags.bottomBar ? 8 : 0),
  };
  let pageBox: Box | null = null;
  let pageOnDecor = false;
  if (design?.pageNumber) {
    const corner = decor.find((d) => d.kind === "triangle");
    if (design.pageNumber === "bottom-right" && corner) {
      pageOnDecor = true;
      pageBox = { x: W - 76, y: H - 46, w: 64, h: 34 };
    } else {
      const pw = 64;
      const ph = 34;
      const pad = 20;
      const right = design.pageNumber.endsWith("right");
      const top = design.pageNumber.startsWith("top");
      pageBox = { x: right ? W - pad - pw : pad, y: top ? pad : H - pad - ph, w: pw, h: ph };
      for (const l of [logo, logo2]) {
        if (l && intersects(pageBox, l)) pageBox = { ...pageBox, x: right ? l.x - pw - 8 : l.x + l.w + 8 };
      }
    }
  }
  for (const l of [logo, logo2, pageOnDecor ? null : pageBox]) {
    if (!l) continue;
    if (l.y < H / 2) area.top = Math.max(area.top, l.y + l.h + 16);
    else area.bottom = Math.min(area.bottom, l.y - 16);
  }
  if (flags.cornerShape) {
    const corner = decor.find((d) => d.kind === "triangle");
    if (corner) area.bottom = Math.min(area.bottom, Math.max(area.top + 200, corner.box.y + corner.box.h * 0.35));
  }

  const alignment = profile.typography.alignment;
  const centeredLayouts: LayoutId[] = ["title", "section", "closing", "quote"];
  const titleAlign: Align = design?.textAlign ?? (alignment === "center" || (alignment === "mixed" && centeredLayouts.includes(layout)) ? "center" : "left");
  const bodyAlign: Align = design?.textAlign ?? (alignment === "center" && centeredLayouts.includes(layout) ? "center" : "left");

  const out: Partial<Record<BoxName, Box>> = {};
  let cards: Box[] = [];
  let tone: TextTone = "default";
  let scrimOpacity = 0;
  const titleH = Math.round(ptToPx(sizes.title) * 2.3);
  const gap = 20;
  const textArea: Area = { ...area };

  if (withImage && slot === "left-half") {
    out.image = { x: 0, y: 0, w: W / 2, h: H };
    textArea.left = Math.max(textArea.left, W / 2 + margin * 0.75);
  } else if (withImage && slot === "right-half") {
    out.image = { x: W / 2, y: 0, w: W / 2, h: H };
    textArea.right = Math.min(textArea.right, W / 2 - margin * 0.75);
  } else if (fullBg) {
    out.image = { x: 0, y: 0, w: W, h: H };
    const overlay = design?.overlay ?? profile.imagery.textOverlay;
    if (overlay === "side-panel") {
      const panelW = Math.round(W * 0.46);
      const onRight = design?.textPosition === "right";
      out.panel = { x: onRight ? W - panelW : 0, y: 0, w: panelW, h: H };
      if (onRight) textArea.left = Math.max(textArea.left, W - panelW + margin * 0.6);
      else textArea.right = Math.min(textArea.right, panelW - margin * 0.6);
      tone = "default";
    } else if (design?.overlay === "none") {
      tone = "default";
    } else if (overlay === "light-scrim") {
      out.scrim = { x: 0, y: 0, w: W, h: H };
      scrimOpacity = 0.6;
      tone = "on-light";
    } else {
      out.scrim = { x: 0, y: 0, w: W, h: H };
      scrimOpacity = overlay === "none" ? 0.35 : 0.5;
      tone = "on-dark";
    }
  }

  const positioned = fullBg || layout === "title" || layout === "section" || layout === "closing";
  if (positioned && design?.textPosition && !out.panel) {
    const span = textArea.right - textArea.left;
    if (design.textPosition === "right") textArea.left = Math.round(textArea.left + span * 0.42);
    else if (design.textPosition === "left") textArea.right = Math.round(textArea.right - span * 0.42);
    else {
      textArea.left = Math.round(textArea.left + span * 0.1);
      textArea.right = Math.round(textArea.right - span * 0.1);
    }
  }

  const contentTop = (ta: Area): Area => ({ ...ta, top: ta.top + titleH + gap });
  const titleRow = (ta: Area): Box => ({ x: ta.left, y: ta.top, w: ta.right - ta.left, h: titleH });

  switch (layout) {
    case "title":
    case "closing": {
      const items: { name: BoxName; h: number }[] = [];
      if (slide.kicker) items.push({ name: "kicker", h: Math.round(ptToPx(sizes.kicker) * 1.7) });
      items.push({ name: "title", h: Math.round(ptToPx(sizes.title * 1.25) * 2.6) });
      if (slide.subtitle) items.push({ name: "subtitle", h: Math.round(ptToPx(sizes.subtitle) * 3) });
      Object.assign(out, stack(textArea, items, 16, "center"));
      break;
    }
    case "section": {
      const items: { name: BoxName; h: number }[] = [];
      if (slide.kicker) items.push({ name: "kicker", h: Math.round(ptToPx(sizes.title * 0.8) * 1.45) });
      items.push({ name: "title", h: Math.round(ptToPx(sizes.title * 1.1) * 2.5) });
      if (slide.subtitle) items.push({ name: "subtitle", h: Math.round(ptToPx(sizes.subtitle) * 2.6) });
      Object.assign(out, stack(textArea, items, 14, "center"));
      break;
    }
    case "full-image": {
      const items: { name: BoxName; h: number }[] = [{ name: "title", h: Math.round(ptToPx(sizes.title) * 2.4) }];
      if (slide.subtitle) items.push({ name: "subtitle", h: Math.round(ptToPx(sizes.subtitle) * 2.6) });
      Object.assign(out, stack(textArea, items, 12, profile.imagery.textOverlay === "side-panel" ? "center" : "bottom"));
      break;
    }
    case "agenda":
    case "bullets": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      if (layout === "bullets" && slide.body) {
        const bodyH = Math.round(ptToPx(sizes.body) * 1.6 * 3);
        out.body = { x: rest.left, y: rest.top, w: rest.right - rest.left, h: bodyH };
        out.bullets = { x: rest.left, y: rest.top + bodyH + gap, w: rest.right - rest.left, h: rest.bottom - rest.top - bodyH - gap };
      } else {
        out.bullets = areaBox(rest);
      }
      break;
    }
    case "image-left":
    case "image-right": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      if (slide.bullets.length && slide.body) {
        const bodyH = Math.round(ptToPx(sizes.body) * 1.6 * 3);
        out.body = { x: rest.left, y: rest.top, w: rest.right - rest.left, h: bodyH };
        out.bullets = { x: rest.left, y: rest.top + bodyH + gap, w: rest.right - rest.left, h: rest.bottom - rest.top - bodyH - gap };
      } else if (slide.bullets.length) out.bullets = areaBox(rest);
      else out.body = areaBox(rest);
      break;
    }
    case "two-column":
    case "comparison": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      if (layout === "comparison" && slide.body) {
        const bodyH = Math.round(ptToPx(sizes.body) * 1.6 * 2);
        out.body = { x: rest.left, y: rest.bottom - bodyH, w: rest.right - rest.left, h: bodyH };
        rest.bottom -= bodyH + gap;
      }
      const [a, b] = splitColumns(rest, 2, layout === "comparison" ? 56 : 48);
      out.colA = a;
      out.colB = b;
      break;
    }
    case "big-number": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      const leftW = slide.body ? Math.round((rest.right - rest.left) * 0.52) : rest.right - rest.left;
      const numH = Math.round(ptToPx(sizes.number) * 1.25);
      const labelH = Math.round(ptToPx(sizes.subtitle) * 2.4);
      const capH = Math.round(ptToPx(sizes.caption) * 2.6);
      const blockH = numH + labelH + capH + 16;
      const y0 = rest.top + Math.max(0, (rest.bottom - rest.top - blockH) / 2);
      out.number = { x: rest.left, y: y0, w: leftW, h: numH };
      out.numberLabel = { x: rest.left, y: y0 + numH + 8, w: leftW, h: labelH };
      out.numberCaption = { x: rest.left, y: y0 + numH + labelH + 16, w: leftW, h: capH };
      if (slide.body) {
        const bx = rest.left + leftW + 48;
        out.body = { x: bx, y: rest.top, w: rest.right - bx, h: rest.bottom - rest.top };
      }
      break;
    }
    case "cards": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      cards = cardGrid(rest, Math.max(2, slide.cards.length || 3), 24, design?.cardColumns ?? null, design?.cardHeight ?? null);
      break;
    }
    case "quote": {
      const items: { name: BoxName; h: number }[] = [];
      if (slide.title) items.push({ name: "title", h: Math.round(ptToPx(sizes.subtitle) * 1.8) });
      items.push({ name: "quote", h: Math.round(Math.min(ptToPx(sizes.quote) * 1.5 * 5, (textArea.bottom - textArea.top) * 0.7)) });
      items.push({ name: "quoteAuthor", h: Math.round(ptToPx(sizes.body) * 2) });
      const inset = Math.round((textArea.right - textArea.left) * 0.08);
      Object.assign(out, stack({ ...textArea, left: textArea.left + inset, right: textArea.right - inset }, items, 20, "center"));
      break;
    }
    case "chart": {
      out.title = titleRow(textArea);
      const rest = contentTop(textArea);
      if (slide.body) {
        const bodyW = Math.round((rest.right - rest.left) * 0.32);
        out.chart = { x: rest.left, y: rest.top, w: rest.right - rest.left - bodyW - 40, h: rest.bottom - rest.top };
        out.body = { x: rest.right - bodyW, y: rest.top, w: bodyW, h: rest.bottom - rest.top };
      } else out.chart = areaBox(rest);
      break;
    }
    case "table": {
      out.title = titleRow(textArea);
      out.table = areaBox(contentTop(textArea));
      break;
    }
    case "timeline": {
      out.title = titleRow(textArea);
      out.timeline = areaBox(contentTop(textArea));
      break;
    }
  }

  if (logo) out.logo = logo;
  if (logo2) out.logo2 = logo2;
  if (pageBox) out.pageNumber = pageBox;
  for (const name of design?.hidden ?? []) delete out[name as BoxName];

  const overrides = design?.boxes ?? null;
  if (overrides) {
    for (const [name, box] of Object.entries(overrides)) {
      const clamped = clampBox(box, canvas);
      const card = name.match(/^card(\d+)$/);
      if (card) {
        const i = Number(card[1]);
        if (i < cards.length) cards[i] = clamped;
      } else if (name in out) {
        out[name as BoxName] = clamped;
      }
    }
  }

  const rounded: Partial<Record<BoxName, Box>> = {};
  for (const [k, v] of Object.entries(out)) if (v) rounded[k as BoxName] = round(v);

  return {
    layout,
    aspect,
    canvas,
    boxes: rounded,
    cards: cards.map(round),
    decor,
    align: { title: titleAlign, body: bodyAlign },
    sizes,
    basePt: scaleSizes(baseSizes(layout, sizes), design?.fontScale ?? null),
    tone,
    scrimOpacity,
    showLogo: Boolean(logo),
    pageNumberOnDecor: pageOnDecor,
    bulletGlyph: metrics?.bulletGlyph ?? "dot",
    bulletIndent: metrics?.bulletIndentPt ? Math.round(ptToPx(metrics.bulletIndentPt) * 0.75) : 0,
    bodyLineHeight: metrics?.lineHeight ?? 0,
  };
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function inside(box: Box, canvas: { w: number; h: number }): boolean {
  return box.x >= 0 && box.y >= 0 && box.w >= 0 && box.h >= 0 && box.x + box.w <= canvas.w + 0.5 && box.y + box.h <= canvas.h + 0.5;
}

export function minimumFontPt(basePt: number): number {
  return Math.max(8, Math.floor(basePt * 0.7));
}

export function cardInnerBoxes(card: Box, basePt: Record<string, number>, withImage = false, align: Align = "left"): { image: Box | null; heading: Box; text: Box } {
  const pad = card.h < 200 ? 14 : 20;
  const top = card.y + pad + 6;
  const bottom = card.y + card.h - pad;
  const headingH = Math.min(Math.round(ptToPx(basePt.cardHeading ?? 20) * 1.5 * 2), Math.round((bottom - top) * 0.4));
  if (withImage && card.h < 280) {
    const size = Math.round(Math.max(32, Math.min(64, card.h * 0.28, card.w * 0.3)));
    const headX = card.x + pad + size + 12;
    const rowH = Math.max(size, Math.min(headingH, Math.round(card.h * 0.34)));
    const textY = top + rowH + 8;
    return {
      image: { x: card.x + pad, y: top, w: size, h: size },
      heading: { x: headX, y: top, w: card.x + card.w - pad - headX, h: rowH },
      text: { x: card.x + pad, y: textY, w: card.w - pad * 2, h: Math.max(0, bottom - textY) },
    };
  }
  let y = top;
  let image: Box | null = null;
  if (withImage) {
    const size = Math.round(Math.max(40, Math.min(card.w - pad * 2, card.h * 0.34)));
    const x = align === "center" ? card.x + (card.w - size) / 2 : align === "right" ? card.x + card.w - pad - size : card.x + pad;
    image = { x: Math.round(x), y, w: size, h: size };
    y += size + 12;
  }
  return {
    image,
    heading: { x: card.x + pad, y, w: card.w - pad * 2, h: headingH },
    text: { x: card.x + pad, y: y + headingH + 8, w: card.w - pad * 2, h: Math.max(0, bottom - (y + headingH + 8)) },
  };
}

export type TimelineItemBoxes = { dot: Box; label: Box; text: Box };

export function timelineBoxes(area: Box, count: number, basePt: Record<string, number>): { line: Box; items: TimelineItemBoxes[] } {
  const n = Math.max(1, count);
  const labelH = Math.round(ptToPx(basePt.subtitle ?? 22) * 1.8);
  const lineY = Math.round(area.y + Math.min(area.h * 0.35, labelH + 40));
  const slotW = area.w / n;
  const dot = 22;
  const items: TimelineItemBoxes[] = [];
  for (let i = 0; i < n; i++) {
    const cx = area.x + slotW * (i + 0.5);
    const w = slotW - 16;
    const textY = lineY + dot / 2 + 20;
    items.push({
      dot: { x: Math.round(cx - dot / 2), y: Math.round(lineY - dot / 2 + 2), w: dot, h: dot },
      label: { x: Math.round(cx - w / 2), y: Math.round(lineY - dot / 2 - 12 - labelH), w: Math.round(w), h: labelH },
      text: { x: Math.round(cx - w / 2), y: Math.round(textY), w: Math.round(w), h: Math.round(Math.max(0, area.y + area.h - textY)) },
    });
  }
  return { line: { x: Math.round(area.x), y: lineY, w: Math.round(area.w), h: 4 }, items };
}
