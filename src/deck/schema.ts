import { CARD_LIMITS, LAYOUT_CONTRACT, TABLE_LIMITS, allowedFields, imageAspectForSlot, type ContentField } from "../layout/contract.ts";
import { blankSlide } from "../layout/samples.ts";
import { hasKhmer, wordCount } from "../layout/text.ts";
import { LAYOUT_IDS, type LayoutId } from "../types.ts";
import { bool, int, isObj, nullableStr, num, oneOf, shortId, str, strList } from "../util/coerce.ts";
import {
  CHART_TYPES,
  DECK_LANGUAGES,
  DESIGN_COLORS,
  FONT_KEYS,
  LOGO_CORNERS,
  type DesignBox,
  type FontKey,
  type SlideDesign,
  type SlideCard,
  ELEMENT_KINDS,
  SHAPE_KINDS,
  type FreeElement,
  IMAGE_ASPECTS,
  type Deck,
  type DeckStatus,
  type ImageSpec,
  type ImageStatus,
  type OutlineItem,
  type Slide,
  type SlideChart,
} from "./types.ts";

export type SlideRules = {
  aspect: "16:9" | "4:3";
  maxBullets: number;
  maxWordsPerBullet: number;
  allowedLayouts?: readonly LayoutId[];
  keepImageState?: boolean;
};

export const DEFAULT_RULES: SlideRules = { aspect: "16:9", maxBullets: 6, maxWordsPerBullet: 14 };

const IMAGE_STATUSES: readonly ImageStatus[] = ["none", "pending", "generating", "done", "failed", "uploaded"];
const DECK_STATUSES: readonly DeckStatus[] = ["draft", "outlining", "outlined", "writing", "written", "imaging", "ready", "failed"];
const LAYOUT_ALIASES: Record<string, LayoutId> = {
  cover: "title",
  "title-slide": "title",
  divider: "section",
  "section-header": "section",
  toc: "agenda",
  "table-of-contents": "agenda",
  list: "bullets",
  "bullet-list": "bullets",
  "two-columns": "two-column",
  columns: "two-column",
  "image-text": "image-right",
  "text-image": "image-right",
  "image-full": "full-image",
  "full-bleed": "full-image",
  stat: "big-number",
  statistic: "big-number",
  kpi: "big-number",
  "number": "big-number",
  grid: "cards",
  "three-cards": "cards",
  testimonial: "quote",
  graph: "chart",
  roadmap: "timeline",
  process: "timeline",
  versus: "comparison",
  "vs": "comparison",
  "pros-cons": "comparison",
  end: "closing",
  "thank-you": "closing",
  conclusion: "closing",
};

export function resolveLayoutId(v: unknown): LayoutId | null {
  if (typeof v !== "string") return null;
  const key = v.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if ((LAYOUT_IDS as readonly string[]).includes(key)) return key as LayoutId;
  return LAYOUT_ALIASES[key] ?? null;
}

function inferLayout(r: Record<string, unknown>): LayoutId {
  if (isObj(r.chart)) return "chart";
  if (isObj(r.table)) return "table";
  if (isObj(r.number)) return "big-number";
  if (isObj(r.quote)) return "quote";
  if (Array.isArray(r.cards) && r.cards.length) return "cards";
  if (Array.isArray(r.timeline) && r.timeline.length) return "timeline";
  if (Array.isArray(r.columns) && r.columns.length) return "two-column";
  return "bullets";
}

function nearestAllowed(layout: LayoutId, allowed: readonly LayoutId[] | undefined): LayoutId {
  if (!allowed || !allowed.length || allowed.includes(layout)) return layout;
  const fallbacks: Partial<Record<LayoutId, LayoutId[]>> = {
    agenda: ["bullets"],
    "two-column": ["comparison", "bullets"],
    comparison: ["two-column", "bullets"],
    "image-left": ["image-right", "bullets"],
    "image-right": ["image-left", "bullets"],
    "full-image": ["section", "title"],
    "big-number": ["cards", "bullets"],
    cards: ["two-column", "bullets"],
    quote: ["big-number", "bullets"],
    chart: ["big-number", "table", "bullets"],
    table: ["bullets"],
    timeline: ["cards", "bullets"],
    closing: ["title", "section"],
    section: ["title"],
  };
  for (const f of fallbacks[layout] ?? []) if (allowed.includes(f)) return f;
  return allowed.includes("bullets") ? "bullets" : allowed[0]!;
}

function normalizeChart(raw: unknown, issues: string[], p: string): SlideChart | null {
  if (!isObj(raw)) return null;
  const labels = strList(raw.labels, 12);
  let series = (Array.isArray(raw.series) ? raw.series : [])
    .filter(isObj)
    .map((s, i) => ({
      name: str(s.name, `Series ${i + 1}`),
      values: (Array.isArray(s.values) ? s.values : []).map((v) => num(v) ?? 0),
    }))
    .filter((s) => s.values.length)
    .slice(0, 4);
  if (!series.length && Array.isArray(raw.values)) series = [{ name: str(raw.name, "Series 1"), values: raw.values.map((v) => num(v) ?? 0) }];
  if (!series.length) {
    issues.push(`${p}: chart has no data series`);
    return null;
  }
  const n = labels.length || Math.max(...series.map((s) => s.values.length));
  const finalLabels = labels.length ? labels : Array.from({ length: n }, (_, i) => String(i + 1));
  for (const s of series) {
    if (s.values.length !== n) issues.push(`${p}: chart series "${s.name}" length ${s.values.length} adjusted to ${n}`);
    s.values = Array.from({ length: n }, (_, i) => s.values[i] ?? 0);
  }
  const type = oneOf(raw.type, CHART_TYPES, "bar");
  if ((type === "pie" || type === "doughnut") && series.length > 1) {
    issues.push(`${p}: ${type} chart keeps only the first series`);
    series = series.slice(0, 1);
  }
  return { type, labels: finalLabels, series };
}

function normalizeImage(raw: unknown, slot: ImageSpec["slot"], aspect: "16:9" | "4:3", fallbackPrompt: string, keepState: boolean): ImageSpec {
  const r = isObj(raw) ? raw : typeof raw === "string" ? { prompt: raw } : {};
  const file = nullableStr(r.file);
  const status = oneOf(r.status, IMAGE_STATUSES, file ? "done" : "none");
  return {
    prompt: str(r.prompt) || fallbackPrompt,
    slot,
    aspect: oneOf(r.aspect, IMAGE_ASPECTS, imageAspectForSlot(slot, aspect)),
    status: keepState || !(status === "generating" || status === "pending") ? status : file ? "done" : "none",
    file,
    seed: typeof r.seed === "number" && Number.isFinite(r.seed) ? Math.round(r.seed) : null,
    model: nullableStr(r.model),
    error: nullableStr(r.error),
    history: strList(r.history, 5),
    ...(normalizeNotes(r.notes) ? { notes: normalizeNotes(r.notes)! } : {}),
  };
}

export function normalizeNotes(raw: unknown): Record<string, string> | null {
  if (!isObj(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (/^images\/[a-zA-Z0-9._-]+$/.test(k) && typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, 500);
  return Object.keys(out).length ? out : null;
}

function keepFit(raw: unknown): Record<string, number> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === "number" && Number.isFinite(v) && v > 0 && v < 400) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

function appendNotes(notes: string, lines: string[]): string {
  const extra = lines.map((l) => l.trim()).filter(Boolean);
  if (!extra.length) return notes;
  return [notes.trim(), ...extra].filter(Boolean).join("\n");
}

function hasContent(slide: Slide, field: ContentField): boolean {
  switch (field) {
    case "title":
      return Boolean(slide.title);
    case "subtitle":
      return Boolean(slide.subtitle);
    case "kicker":
      return Boolean(slide.kicker);
    case "bullets":
      return slide.bullets.length > 0;
    case "body":
      return Boolean(slide.body);
    case "columns":
      return slide.columns.length > 0;
    case "cards":
      return slide.cards.length > 0;
    case "number":
      return slide.number !== null;
    case "quote":
      return slide.quote !== null;
    case "chart":
      return slide.chart !== null;
    case "table":
      return slide.table !== null;
    case "timeline":
      return slide.timeline.length > 0;
  }
}

function fieldAsText(slide: Slide, field: ContentField): string[] {
  switch (field) {
    case "title":
      return slide.title ? [slide.title] : [];
    case "subtitle":
      return slide.subtitle ? [slide.subtitle] : [];
    case "kicker":
      return slide.kicker ? [slide.kicker] : [];
    case "bullets":
      return slide.bullets.map((b) => `- ${b}`);
    case "body":
      return slide.body ? [slide.body] : [];
    case "columns":
      return slide.columns.flatMap((c) => [c.heading, ...c.bullets.map((b) => `- ${b}`)]);
    case "cards":
      return slide.cards.map((c) => `${c.heading}: ${c.text}`);
    case "number":
      return slide.number ? [`${slide.number.value} ${slide.number.label}${slide.number.caption ? ` (${slide.number.caption})` : ""}`] : [];
    case "quote":
      return slide.quote ? [`"${slide.quote.text}"${slide.quote.author ? ` — ${slide.quote.author}` : ""}`] : [];
    case "chart":
      return slide.chart ? [`Chart: ${slide.chart.series.map((s) => `${s.name} ${s.values.join(", ")}`).join("; ")} (${slide.chart.labels.join(", ")})`] : [];
    case "table":
      return slide.table ? [slide.table.headers.join(" | "), ...slide.table.rows.map((r) => r.join(" | "))] : [];
    case "timeline":
      return slide.timeline.map((t) => `${t.label}: ${t.text}`);
  }
}

function clearField(slide: Slide, field: ContentField) {
  switch (field) {
    case "title":
      slide.title = "";
      break;
    case "subtitle":
      slide.subtitle = null;
      break;
    case "kicker":
      slide.kicker = null;
      break;
    case "bullets":
      slide.bullets = [];
      break;
    case "body":
      slide.body = null;
      break;
    case "columns":
      slide.columns = [];
      break;
    case "cards":
      slide.cards = [];
      break;
    case "number":
      slide.number = null;
      break;
    case "quote":
      slide.quote = null;
      break;
    case "chart":
      slide.chart = null;
      break;
    case "table":
      slide.table = null;
      break;
    case "timeline":
      slide.timeline = [];
      break;
  }
}

const ALL_FIELDS: ContentField[] = ["title", "subtitle", "kicker", "bullets", "body", "columns", "cards", "number", "quote", "chart", "table", "timeline"];

function limitBullets(items: string[], rules: SlideRules, issues: string[], where: string, overflow: string[], maxOverride?: number): string[] {
  const max = maxOverride ?? rules.maxBullets;
  let out = items;
  if (out.length > max) {
    issues.push(`${where}: ${out.length} bullets exceed the limit of ${max}, extra moved to notes`);
    overflow.push(...out.slice(max).map((b) => `- ${b}`));
    out = out.slice(0, max);
  }
  return out.map((b) => {
    const words = wordCount(b);
    if (words <= rules.maxWordsPerBullet) return b;
    if (hasKhmer(b)) {
      issues.push(`${where}: bullet is longer than ${rules.maxWordsPerBullet} words`);
      return b;
    }
    issues.push(`${where}: bullet shortened to ${rules.maxWordsPerBullet} words, full text in notes`);
    overflow.push(`- ${b}`);
    return b.split(/\s+/).slice(0, rules.maxWordsPerBullet).join(" ").replace(/[,;:]$/, "") + "…";
  });
}

function normalizeCard(c: Record<string, unknown>, keepState: boolean): SlideCard {
  const card: SlideCard = { heading: str(c.heading ?? c.title), text: str(c.text ?? c.body), icon: nullableStr(c.icon) };
  const img = isObj(c.image) ? c.image : null;
  if (img) {
    const file = typeof img.file === "string" && /^images\/[a-zA-Z0-9._-]+$/.test(img.file) ? img.file : null;
    const status = oneOf(img.status, IMAGE_STATUSES, file ? "done" : "none");
    card.image = {
      file,
      status: keepState || !(status === "generating" || status === "pending") ? status : file ? "done" : "none",
      error: nullableStr(img.error),
      model: nullableStr(img.model),
      prompt: str(img.prompt),
    };
    const history = strList(img.history, 5).filter((h) => /^images\/[a-zA-Z0-9._-]+$/.test(h));
    if (history.length) card.image.history = history;
    const notes = normalizeNotes(img.notes);
    if (notes) card.image.notes = notes;
  }
  return card;
}

const POSITIONS = ["left", "center", "right"] as const;
const OVERLAYS = ["none", "dark-scrim", "light-scrim", "side-panel"] as const;

export function emptyDesign(): SlideDesign {
  return { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false, background: null, decorColor: null, hideDecor: false };
}

const orNull = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);

export function normalizeDesign(raw: unknown): SlideDesign | null {
  if (!isObj(raw)) return null;
  const logo = isObj(raw.logo) && typeof raw.logo.file === "string" && /^images\/[a-zA-Z0-9._-]+$/.test(raw.logo.file) ? { file: raw.logo.file, position: oneOf(raw.logo.position, LOGO_CORNERS, "top-right") } : null;
  const design: SlideDesign = {
    textPosition: orNull(raw.textPosition, POSITIONS),
    textAlign: orNull(raw.textAlign, POSITIONS),
    overlay: orNull(raw.overlay, OVERLAYS),
    titleColor: orNull(raw.titleColor, DESIGN_COLORS),
    textColor: orNull(raw.textColor, DESIGN_COLORS),
    logo,
    hideStyleLogo: bool(raw.hideStyleLogo, false),
    background: orNull(raw.background, DESIGN_COLORS),
    decorColor: orNull(raw.decorColor, DESIGN_COLORS),
    hideDecor: bool(raw.hideDecor, false),
    fontScale: normalizeFontScale(raw.fontScale),
    boxes: normalizeBoxes(raw.boxes),
    cardColumns: typeof raw.cardColumns === "number" && raw.cardColumns >= 1 ? Math.min(6, Math.round(raw.cardColumns)) : null,
    cardHeight: typeof raw.cardHeight === "number" && raw.cardHeight >= 40 ? Math.min(700, Math.round(raw.cardHeight)) : null,
    pageNumber: orNull(raw.pageNumber, LOGO_CORNERS),
    hidden: normalizeHidden(raw.hidden),
  };
  return isDefaultDesign(design) ? null : design;
}

export const HIDEABLE = /^(title|subtitle|kicker|body|bullets|colA|colB|number|numberLabel|numberCaption|quote|quoteAuthor|chart|table|timeline|image)$/;

export function normalizeHidden(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = [...new Set(raw.filter((x): x is string => typeof x === "string" && HIDEABLE.test(x)))];
  return out.length ? out : null;
}

const COLOR_VALUE = /^(#[0-9a-fA-F]{6}|primary|secondary|accent|background|surface|text|mutedText|white|black|none)$/;

export function normalizeColorValue(v: unknown, d: string): string {
  if (typeof v !== "string") return d;
  const t = v.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(t)) return `#${t.slice(1).split("").map((c) => c + c).join("")}`.toUpperCase();
  return COLOR_VALUE.test(t) ? (t.startsWith("#") ? t.toUpperCase() : t) : d;
}

export function normalizeElement(raw: unknown): FreeElement | null {
  if (!isObj(raw)) return null;
  const kind = oneOf(raw.kind, ELEMENT_KINDS, "text");
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const el: FreeElement = {
    id: str(raw.id) || shortId(),
    kind,
    x: Math.round(num(raw.x, 100, -200, 1400)),
    y: Math.round(num(raw.y, 100, -200, 900)),
    w: Math.round(num(raw.w, 300, 4, 1600)),
    h: Math.round(num(raw.h, 80, 2, 1000)),
    text: typeof raw.text === "string" ? raw.text : "",
    fontSize: Math.round(num(raw.fontSize, 20, 6, 200)),
    color: normalizeColorValue(raw.color, "text"),
    bold: bool(raw.bold, false),
    italic: bool(raw.italic, false),
    align: oneOf(raw.align, ["left", "center", "right"] as const, "left"),
    valign: oneOf(raw.valign, ["top", "middle", "bottom"] as const, "top"),
    file: typeof raw.file === "string" && /^images\/[a-zA-Z0-9._-]+$/.test(raw.file) ? raw.file : null,
    fit: oneOf(raw.fit, ["cover", "contain"] as const, "contain"),
    shape: oneOf(raw.shape, SHAPE_KINDS, "rect"),
    fill: normalizeColorValue(raw.fill, kind === "shape" ? "primary" : "none"),
    stroke: normalizeColorValue(raw.stroke, "none"),
    strokeWidth: Math.round(num(raw.strokeWidth, 0, 0, 40)),
    opacity: Math.round(num(raw.opacity, 1, 0.05, 1) * 100) / 100,
    behind: bool(raw.behind, false),
  };
  if (kind === "image" && !el.file) return null;
  el.w = Math.min(el.w, 1280);
  el.h = Math.min(el.h, 720);
  el.x = Math.max(0, Math.min(1280 - el.w, el.x));
  el.y = Math.max(0, Math.min(720 - el.h, el.y));
  return el;
}

export function normalizeElements(raw: unknown): FreeElement[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: FreeElement[] = [];
  for (const item of raw.slice(0, 60)) {
    const el = normalizeElement(item);
    if (!el) continue;
    if (seen.has(el.id)) el.id = shortId();
    seen.add(el.id);
    out.push(el);
  }
  return out;
}

export const BOX_NAME = /^(title|subtitle|kicker|body|bullets|colA|colB|number|numberLabel|numberCaption|quote|quoteAuthor|chart|table|timeline|image|logo|logo2|card\d{1,2})$/;

export function normalizeFontScale(raw: unknown): SlideDesign["fontScale"] {
  if (!isObj(raw)) return null;
  const out: Partial<Record<FontKey, number>> = {};
  for (const key of FONT_KEYS) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v) && Math.abs(v - 1) > 0.001) out[key] = Math.round(Math.min(2.5, Math.max(0.5, v)) * 100) / 100;
  }
  return Object.keys(out).length ? out : null;
}

export function normalizeBoxes(raw: unknown): SlideDesign["boxes"] {
  if (!isObj(raw)) return null;
  const out: Record<string, DesignBox> = {};
  for (const [name, b] of Object.entries(raw)) {
    if (!BOX_NAME.test(name) || !isObj(b)) continue;
    const nums = ["x", "y", "w", "h"].map((k) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? Math.round(b[k] as number) : NaN));
    if (nums.some((n) => Number.isNaN(n))) continue;
    const [x, y, w, h] = nums as [number, number, number, number];
    if (w < 8 || h < 8) continue;
    out[name] = { x: Math.max(0, Math.min(1280, x)), y: Math.max(0, Math.min(720, y)), w: Math.min(1280, w), h: Math.min(720, h) };
  }
  return Object.keys(out).length ? out : null;
}

export function isDefaultDesign(d: SlideDesign): boolean {
  return (
    !d.textPosition &&
    !d.textAlign &&
    !d.overlay &&
    !d.titleColor &&
    !d.textColor &&
    !d.logo &&
    !d.hideStyleLogo &&
    !d.background &&
    !d.decorColor &&
    !d.hideDecor &&
    !d.fontScale &&
    !d.boxes &&
    !d.cardColumns &&
    !d.cardHeight &&
    !d.pageNumber &&
    !d.hidden
  );
}

const COMMENT_STATUSES = ["open", "applied", "resolved"] as const;

export function normalizeComments(raw: unknown): Slide["comments"] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isObj)
    .map((c) => ({
      id: str(c.id) || shortId(),
      text: str(c.text),
      status: oneOf(c.status, COMMENT_STATUSES, "open"),
      createdAt: str(c.createdAt) || new Date().toISOString(),
      appliedAt: nullableStr(c.appliedAt),
      attachments: strList(c.attachments, 6).filter((a) => /^attachments\/[a-zA-Z0-9._-]+$/.test(a)),
      changes: nullableStr(c.changes),
      diff: nullableStr(c.diff),
      kind: oneOf(c.kind, ["comment", "instruction", "deck"] as const, "comment"),
    }))
    .filter((c) => c.text || c.attachments.length)
    .slice(0, 100);
}

export function normalizeSlide(raw: unknown, rules: SlideRules, issues: string[], index = 0): Slide {
  const r = isObj(raw) ? raw : {};
  const p = `slide ${index + 1}`;
  let layout = resolveLayoutId(r.layout);
  if (!layout) {
    layout = inferLayout(r);
    issues.push(`${p}: layout ${JSON.stringify(r.layout)} unknown, using ${layout}`);
  }
  const constrained = nearestAllowed(layout, rules.allowedLayouts);
  if (constrained !== layout) {
    issues.push(`${p}: layout ${layout} is not part of this style, using ${constrained}`);
    layout = constrained;
  }

  const num0 = isObj(r.number) ? r.number : null;
  const quote0 = isObj(r.quote) ? r.quote : typeof r.quote === "string" && r.quote.trim() ? { text: r.quote } : null;
  const table0 = isObj(r.table) ? r.table : null;

  const slide: Slide = {
    id: str(r.id) || shortId(),
    layout,
    title: str(r.title),
    subtitle: nullableStr(r.subtitle),
    kicker: nullableStr(r.kicker),
    bullets: strList(r.bullets, 20),
    body: nullableStr(r.body),
    columns: (Array.isArray(r.columns) ? r.columns : []).filter(isObj).map((c) => ({ heading: str(c.heading ?? c.title), bullets: strList(c.bullets ?? c.items, 12) })),
    cards: (Array.isArray(r.cards) ? r.cards : []).filter(isObj).map((c) => normalizeCard(c, rules.keepImageState === true)),
    number: num0 ? { value: str(num0.value), label: str(num0.label), caption: nullableStr(num0.caption) } : null,
    quote: quote0 ? { text: str(quote0.text), author: nullableStr(quote0.author) } : null,
    chart: normalizeChart(r.chart, issues, p),
    table: table0
      ? {
          headers: strList(table0.headers, 20).map((h) => h),
          rows: (Array.isArray(table0.rows) ? table0.rows : []).filter(Array.isArray).map((row) => (row as unknown[]).map((c) => str(c))),
        }
      : null,
    timeline: (Array.isArray(r.timeline) ? r.timeline : []).filter(isObj).map((t) => ({ label: str(t.label ?? t.date ?? t.title), text: str(t.text ?? t.description) })),
    image: null,
    notes: str(r.notes),
    locked: bool(r.locked, false),
    comments: normalizeComments(r.comments),
  };
  const design = normalizeDesign(r.design);
  if (design) slide.design = design;
  const elements = normalizeElements(r.elements);
  if (elements.length) slide.elements = elements;
  const fit = keepFit(r.fit);
  if (fit) slide.fit = fit;
  const overflowKeys = strList(r.overflow, 40).filter((k) => /^[a-zA-Z]+\d*$/.test(k));
  if (overflowKeys.length) slide.overflow = overflowKeys;
  if (slide.number && !slide.number.value) slide.number = null;
  if (slide.quote && !slide.quote.text) slide.quote = null;

  const contract = LAYOUT_CONTRACT[layout];
  const allowed = allowedFields(layout);
  const overflow: string[] = [];

  for (const field of ALL_FIELDS) {
    if (allowed.has(field) || !hasContent(slide, field)) continue;
    issues.push(`${p}: ${field} is not used by the ${layout} layout, moved to notes`);
    overflow.push(...fieldAsText(slide, field));
    clearField(slide, field);
  }

  if (layout === "agenda") {
    slide.bullets = limitBullets(slide.bullets, { ...rules, maxWordsPerBullet: Math.max(rules.maxWordsPerBullet, 10) }, issues, p, overflow, contract.maxItems);
    if (slide.bullets.length < (contract.minItems ?? 0)) issues.push(`${p}: agenda has ${slide.bullets.length} items, expected at least ${contract.minItems}`);
  } else if (slide.bullets.length) {
    slide.bullets = limitBullets(slide.bullets, rules, issues, p, overflow);
  }

  if (layout === "two-column" || layout === "comparison") {
    if (slide.columns.length > 2) {
      issues.push(`${p}: ${slide.columns.length} columns, kept 2`);
      overflow.push(...slide.columns.slice(2).flatMap((c) => [c.heading, ...c.bullets.map((b) => `- ${b}`)]));
      slide.columns = slide.columns.slice(0, 2);
    }
    if (slide.columns.length < 2 && slide.bullets.length === 0) {
      issues.push(`${p}: ${layout} needs 2 columns, missing columns added empty`);
    }
    while (slide.columns.length < 2) slide.columns.push({ heading: "", bullets: [] });
    slide.columns = slide.columns.map((c, i) => ({ ...c, bullets: limitBullets(c.bullets, rules, issues, `${p} column ${i + 1}`, overflow) }));
  }

  if (layout === "cards") {
    if (slide.cards.length > CARD_LIMITS.max) {
      issues.push(`${p}: ${slide.cards.length} cards, kept ${CARD_LIMITS.max}`);
      overflow.push(...slide.cards.slice(CARD_LIMITS.max).map((c) => `${c.heading}: ${c.text}`));
      slide.cards = slide.cards.slice(0, CARD_LIMITS.max);
    }
    if (slide.cards.length < 2) {
      issues.push(`${p}: cards layout needs at least 2 cards`);
      while (slide.cards.length < 2) slide.cards.push({ heading: "", text: "", icon: null });
    }
  }

  if (layout === "timeline") {
    if (slide.timeline.length > 6) {
      issues.push(`${p}: ${slide.timeline.length} timeline steps, kept 6`);
      overflow.push(...slide.timeline.slice(6).map((t) => `${t.label}: ${t.text}`));
      slide.timeline = slide.timeline.slice(0, 6);
    }
    if (slide.timeline.length < 3) issues.push(`${p}: timeline has ${slide.timeline.length} steps, expected at least 3`);
  }

  if (layout === "table") {
    if (!slide.table || !slide.table.headers.length) {
      issues.push(`${p}: table missing headers`);
      slide.table = { headers: slide.table?.rows[0] ?? ["", ""], rows: slide.table?.rows.slice(1) ?? [] };
    }
    const t = slide.table;
    if (t.headers.length > TABLE_LIMITS.maxCols) {
      issues.push(`${p}: table has ${t.headers.length} columns, kept ${TABLE_LIMITS.maxCols}`);
      t.headers = t.headers.slice(0, TABLE_LIMITS.maxCols);
    }
    if (t.rows.length > TABLE_LIMITS.maxRows) {
      issues.push(`${p}: table has ${t.rows.length} rows, kept ${TABLE_LIMITS.maxRows}, rest in notes`);
      overflow.push(...t.rows.slice(TABLE_LIMITS.maxRows).map((row) => row.join(" | ")));
      t.rows = t.rows.slice(0, TABLE_LIMITS.maxRows);
    }
    t.rows = t.rows.map((row) => Array.from({ length: t.headers.length }, (_, i) => row[i] ?? ""));
  }

  if (layout === "big-number" && !slide.number) {
    issues.push(`${p}: big-number layout missing number`);
    slide.number = { value: "", label: "", caption: null };
  }
  if (layout === "quote" && !slide.quote) {
    issues.push(`${p}: quote layout missing quote`);
    slide.quote = { text: slide.body ?? slide.title, author: null };
  }
  if (layout === "chart" && !slide.chart) {
    issues.push(`${p}: chart layout missing chart data`);
    slide.chart = { type: "bar", labels: [], series: [] };
  }
  if ((layout === "image-left" || layout === "image-right") && !slide.bullets.length && !slide.body) {
    issues.push(`${p}: ${layout} needs bullets or body`);
  }
  if (contract.required.includes("title") && !slide.title) issues.push(`${p}: missing title`);

  if (contract.imageSlot) {
    const rawImage = r.image ?? (typeof r.imagePrompt === "string" ? { prompt: r.imagePrompt } : null);
    if (rawImage || contract.imageRequired) slide.image = normalizeImage(rawImage, contract.imageSlot, rules.aspect, contract.imageRequired ? slide.title : "", rules.keepImageState === true);
    if (slide.image && !slide.image.prompt && !slide.image.file) slide.image = contract.imageRequired ? { ...slide.image, prompt: slide.title } : null;
  } else if (isObj(r.image) && (str(r.image.prompt) || str(r.image.file))) {
    issues.push(`${p}: ${layout} has no image slot, image dropped`);
  }

  slide.notes = appendNotes(slide.notes, overflow);
  return slide;
}

export function normalizeOutlineItem(raw: unknown, issues: string[], index: number, allowed?: readonly LayoutId[]): OutlineItem {
  const r = isObj(raw) ? raw : {};
  let layout = resolveLayoutId(r.layout);
  if (!layout) {
    issues.push(`outline ${index + 1}: layout ${JSON.stringify(r.layout)} unknown, using bullets`);
    layout = "bullets";
  }
  const constrained = nearestAllowed(layout, allowed);
  if (constrained !== layout) {
    issues.push(`outline ${index + 1}: layout ${layout} not in style, using ${constrained}`);
    layout = constrained;
  }
  return {
    id: str(r.id) || shortId(),
    layout,
    title: str(r.title) || `Slide ${index + 1}`,
    keyPoints: strList(r.keyPoints ?? r.points ?? r.bullets, 10),
    needsImage: bool(r.needsImage, LAYOUT_CONTRACT[layout].imageRequired),
  };
}

export function normalizeOutline(raw: unknown, opts: { allowed?: readonly LayoutId[]; slideCount?: number }, issues: string[]): { title: string; outline: OutlineItem[] } {
  const r = isObj(raw) ? raw : Array.isArray(raw) ? { outline: raw } : {};
  const list = Array.isArray(r.outline) ? r.outline : Array.isArray(r.slides) ? r.slides : [];
  const outline = list.map((item, i) => normalizeOutlineItem(item, issues, i, opts.allowed));
  const allowed = opts.allowed;
  const canUse = (l: LayoutId) => !allowed || allowed.includes(l);

  if (outline.length && outline[0]!.layout !== "title" && canUse("title")) {
    issues.push("outline: first slide changed to title");
    outline[0] = { ...outline[0]!, layout: "title" };
  }
  if (outline.length > 1 && outline[outline.length - 1]!.layout !== "closing" && canUse("closing")) {
    issues.push("outline: last slide changed to closing");
    outline[outline.length - 1] = { ...outline[outline.length - 1]!, layout: "closing" };
  }

  const alternates = (["bullets", "two-column", "cards", "big-number", "image-right", "image-left", "comparison", "timeline", "quote"] as LayoutId[]).filter(canUse);
  for (let i = 2; i < outline.length; i++) {
    const l = outline[i]!.layout;
    if (outline[i - 1]!.layout === l && outline[i - 2]!.layout === l) {
      const alt = alternates.find((a) => a !== l && a !== outline[i + 1]?.layout);
      if (alt) {
        issues.push(`outline ${i + 1}: third ${l} in a row changed to ${alt}`);
        outline[i] = { ...outline[i]!, layout: alt, needsImage: LAYOUT_CONTRACT[alt].imageRequired || outline[i]!.needsImage };
      }
    }
  }
  if (opts.slideCount && outline.length && Math.abs(outline.length - opts.slideCount) > Math.max(1, Math.round(opts.slideCount * 0.2))) {
    issues.push(`outline has ${outline.length} slides, ${opts.slideCount} requested`);
  }
  return { title: str(r.title), outline };
}

export function normalizeUsage(raw: unknown): Deck["usage"] {
  const r = isObj(raw) ? raw : {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  return { promptTokens: n(r.promptTokens), completionTokens: n(r.completionTokens), cost: n(r.cost), calls: n(r.calls) };
}

export function normalizeDeck(raw: unknown, base: Deck, rules: Omit<SlideRules, "aspect">, issues: string[]): Deck {
  const r = isObj(raw) ? raw : {};
  const aspect = oneOf(r.aspect, ["16:9", "4:3"] as const, base.aspect);
  const slideRules: SlideRules = { ...rules, aspect, allowedLayouts: undefined, keepImageState: true };
  const slides = Array.isArray(r.slides) ? r.slides.map((s, i) => normalizeSlide(s, slideRules, issues, i)) : base.slides;
  const ids = new Set<string>();
  for (const s of slides) {
    if (ids.has(s.id)) s.id = shortId();
    ids.add(s.id);
  }
  const outline = Array.isArray(r.outline) ? r.outline.map((o, i) => normalizeOutlineItem(o, issues, i)) : base.outline;
  return {
    ...base,
    title: str(r.title) || base.title,
    language: oneOf(r.language, DECK_LANGUAGES, base.language),
    aspect,
    audience: typeof r.audience === "string" ? r.audience.trim() : base.audience,
    goal: typeof r.goal === "string" ? r.goal.trim() : base.goal,
    instructions: typeof r.instructions === "string" ? r.instructions.trim() : base.instructions,
    slideCount: int(r.slideCount, 1, 60, base.slideCount),
    outline,
    slides,
    comments: Array.isArray(r.comments) ? normalizeComments(r.comments) : base.comments,
    imageReferenceFile: r.imageReferenceFile === null ? null : typeof r.imageReferenceFile === "string" && r.imageReferenceFile.startsWith("images/") ? r.imageReferenceFile : base.imageReferenceFile,
  };
}

export function normalizeStoredDeck(raw: unknown): Deck {
  const r = isObj(raw) ? raw : {};
  const now = new Date().toISOString();
  const issues: string[] = [];
  const aspect = oneOf(r.aspect, ["16:9", "4:3"] as const, "16:9");
  const rules: SlideRules = { ...DEFAULT_RULES, maxBullets: 20, maxWordsPerBullet: 200, aspect, keepImageState: true };
  return {
    id: str(r.id),
    title: str(r.title, "Untitled deck"),
    styleId: str(r.styleId),
    language: oneOf(r.language, DECK_LANGUAGES, "en"),
    aspect,
    audience: str(r.audience),
    goal: str(r.goal),
    instructions: str(r.instructions),
    slideCount: int(r.slideCount, 1, 60, 10),
    status: oneOf(r.status, DECK_STATUSES, "draft"),
    error: nullableStr(r.error),
    issues: strList(r.issues, 200),
    sources: (Array.isArray(r.sources) ? r.sources : []).filter(isObj).map((s) => ({ file: str(s.file), kind: str(s.kind), chars: int(s.chars, 0, 1e9, 0) })),
    outline: (Array.isArray(r.outline) ? r.outline : []).map((o, i) => normalizeOutlineItem(o, issues, i)),
    slides: (Array.isArray(r.slides) ? r.slides : []).map((s, i) => normalizeSlide(s, rules, issues, i)),
    imageReferenceFile: nullableStr(r.imageReferenceFile),
    comments: normalizeComments(r.comments),
    usage: normalizeUsage(r.usage),
    createdAt: str(r.createdAt, now),
    updatedAt: str(r.updatedAt, now),
  };
}

export function carryCardImages(next: Slide, prev: Slide | undefined) {
  if (!prev) return;
  next.cards = next.cards.map((card, i) => {
    if (card.image?.file) return card;
    const match = (prev.cards[i]?.icon === card.icon ? prev.cards[i] : undefined) ?? prev.cards.find((c) => c.icon && c.icon === card.icon);
    return match?.image && card.icon ? { ...card, image: { ...match.image } } : card;
  });
}

export function blankSlideFor(layout: LayoutId, aspect: "16:9" | "4:3"): Slide {
  const slide = blankSlide(shortId(), layout);
  const slot = LAYOUT_CONTRACT[layout].imageSlot;
  if (slot && LAYOUT_CONTRACT[layout].imageRequired) {
    slide.image = { prompt: "", slot, aspect: imageAspectForSlot(slot, aspect), status: "none", file: null, seed: null, model: null, error: null, history: [] };
  }
  return slide;
}
