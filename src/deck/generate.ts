import { createHash } from "node:crypto";
import { join } from "node:path";
import { addUsage, chatJson, extractJson, imageDataUrl, isCreditsError, usageOf, type ContentPart, type UsageTotals } from "../ai/openrouter.ts";
import { listTextModels } from "../ai/models.ts";
import { config } from "../config.ts";
import { isVisionImage } from "../ingest/pptx.ts";
import { LAYOUT_CONTRACT, imageAspectForSlot } from "../layout/contract.ts";
import { chunkText, type SourceText } from "../sources/index.ts";
import { getStyle, styleDir } from "../store.ts";
import { LAYOUT_IDS, type LayoutId, type StyleProfile } from "../types.ts";
import {
  allowedLayouts,
  compactOutline,
  outlineSchema,
  outlineSystemPrompt,
  slideForPrompt,
  slideSchema,
  slidesSchema,
  slidesSystemPrompt,
  SUMMARY_SCHEMA,
  commentInstruction,
  DESIGN_RULES,
  HISTORY_RULES,
  historyBlock,
  SIZE_RULES,
  ELEMENT_RULES,
  EXTRAS_RULES,
  slideProblems,
  IMAGE_ACTION_RULES,
  IMAGE_ACTIONS,
  slideRevisionSchema,
  type ImageActionType,
} from "./prompts.ts";
import { describeSlideDiff } from "./diff.ts";
import { copyIntoImages, generateCardImages, generateSlideImage, useImageFileOnSlide } from "./images.ts";
import { getSettings } from "../settings.ts";
import { carryCardImages, emptyDesign, normalizeDesign, normalizeElement, normalizeOutline, normalizeSlide, type SlideRules } from "./schema.ts";
import { deckDir, emitDeckEvent, mutateDeck, readSourceTexts, requireDeck, runDeckJob } from "./store.ts";
import { boxes } from "../layout/geometry.ts";
import { FONT_KEYS, LOGO_CORNERS, type DesignBox, type FontKey, type FreeElement, type Deck, type LogoCorner, type OutlineItem, type Slide, type SlideComment, type SlideDesign } from "./types.ts";

export const SOURCE_CHAR_LIMIT = 60_000;
export const SUMMARY_CHUNK = 12_000;
export const WRITE_BATCH = 6;

export type Ctx = { deck: Deck; profile: StyleProfile; styleId: string; model: string; usage: UsageTotals };

export async function loadContext(deckId: string, model?: string): Promise<Ctx> {
  const deck = await requireDeck(deckId);
  const style = await getStyle(deck.styleId);
  if (!style?.profile) throw new Error("The deck's style has no profile");
  if (!config.openrouter.apiKey) throw new Error("No AI provider key is set. Add one in Settings.");
  return { deck, profile: style.profile, styleId: deck.styleId, model: model || config.openrouter.textModel, usage: { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 } };
}

function rulesFor(ctx: Ctx, allowed?: readonly LayoutId[]): SlideRules {
  return {
    aspect: ctx.deck.aspect,
    maxBullets: ctx.profile.density.maxBullets,
    maxWordsPerBullet: ctx.profile.density.maxWordsPerBullet,
    allowedLayouts: allowed,
  };
}

export async function call(ctx: Ctx, args: Parameters<typeof chatJson>[0]) {
  const res = await chatJson(args);
  addUsage(ctx.usage, usageOf(res.usage));
  return res;
}

export async function flushUsage(ctx: Ctx) {
  if (!ctx.usage.calls) return;
  const add = { ...ctx.usage };
  ctx.usage = { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 };
  await mutateDeck(ctx.deck.id, (d) => addUsage(d.usage, add));
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export async function sourceMaterial(ctx: Ctx): Promise<string> {
  const sources = await readSourceTexts(ctx.deck.id);
  const total = sources.reduce((n, s) => n + s.text.length, 0);
  if (!sources.length || !total) return "(No source material was provided. Write from the title, goal and instructions only, without inventing specific figures.)";
  if (total <= SOURCE_CHAR_LIMIT) return sources.map((s) => `### Source: ${s.file} (${s.kind})\n${s.text}`).join("\n\n");
  return summarizedSources(ctx, sources);
}

async function summarizedSources(ctx: Ctx, sources: SourceText[]): Promise<string> {
  const cachePath = join(deckDir(ctx.deck.id), "sources", "summaries.json");
  const cacheFile = Bun.file(cachePath);
  const cache: Record<string, string> = (await cacheFile.exists()) ? await cacheFile.json().catch(() => ({})) : {};
  const chunks = sources.flatMap((s) => chunkText(s.text, SUMMARY_CHUNK).map((text, i, all) => ({ source: s, text, part: i + 1, of: all.length })));
  const out: string[] = [];
  let done = 0;
  for (const c of chunks) {
    const key = hash(`${ctx.model}|${c.text}`);
    if (!cache[key]) {
      const res = await call(ctx, {
        model: ctx.model,
        system:
          "Summarize source material for someone who will write a slide deck from it. Keep every fact, number, date, name and decision. Use concise bullet points grouped under short headings. Keep the original language of the text (Khmer stays in Khmer script).",
        content: [{ type: "text", text: `Source ${c.source.file}, part ${c.part} of ${c.of}:\n\n${c.text}` }],
        schema: { name: "summary", schema: SUMMARY_SCHEMA },
        maxTokens: 3000,
      });
      const data = res.data as { summary?: unknown };
      cache[key] = typeof data?.summary === "string" ? data.summary : res.raw;
      await Bun.write(cachePath, JSON.stringify(cache, null, 2));
    }
    out.push(`### Summary of ${c.source.file}${c.of > 1 ? ` (part ${c.part}/${c.of})` : ""}\n${cache[key]}`);
    emitDeckEvent(ctx.deck.id, { type: "progress", stage: "summarize", done: ++done, total: chunks.length });
  }
  return out.join("\n\n");
}

export function failureStatus(previous: Deck["status"], running: Deck["status"]): Deck["status"] {
  if (previous === running || previous === "draft" || previous === "failed") return "failed";
  return previous;
}

async function setStatus(id: string, status: Deck["status"], error: string | null = null, extra?: (d: Deck) => void) {
  return mutateDeck(id, (d) => {
    d.status = status;
    d.error = error;
    extra?.(d);
  });
}

export async function generateOutline(deckId: string, opts: { model?: string; instructions?: string } = {}): Promise<Deck> {
  return runDeckJob(deckId, "outline", async () => {
    const ctx = await loadContext(deckId, opts.model);
    const previous = ctx.deck.status;
    await setStatus(deckId, "outlining");
    try {
      const allowed = allowedLayouts(ctx.profile);
      const material = await sourceMaterial(ctx);
      const instructions = opts.instructions?.trim() || ctx.deck.instructions;
      emitDeckEvent(deckId, { type: "progress", stage: "outline", done: 0, total: 1 });
      const res = await call(ctx, {
        model: ctx.model,
        system: outlineSystemPrompt(ctx.profile, { ...ctx.deck, instructions }, allowed),
        content: [{ type: "text", text: `Deck title: ${ctx.deck.title}\nTarget slide count: ${ctx.deck.slideCount}\n\nSource material:\n\n${material}` }],
        schema: { name: "deck_outline", schema: outlineSchema(allowed) },
        maxTokens: 6000,
        temperature: 0.4,
      });
      const issues: string[] = [];
      const { outline } = normalizeOutline(res.data, { allowed, slideCount: ctx.deck.slideCount }, issues);
      if (!outline.length) throw new Error("The model returned an empty outline");
      await flushUsage(ctx);
      emitDeckEvent(deckId, { type: "progress", stage: "outline", done: 1, total: 1 });
      return await setStatus(deckId, "outlined", null, (d) => {
        d.outline = outline;
        d.issues = issues;
        if (opts.instructions !== undefined) d.instructions = opts.instructions.trim();
      });
    } catch (e) {
      await flushUsage(ctx).catch(() => {});
      return await setStatus(deckId, failureStatus(previous, "outlining"), (e as Error).message);
    }
  });
}

export async function modelAcceptsImages(model: string): Promise<boolean> {
  try {
    const m = (await listTextModels()).find((x) => x.id === model);
    return m ? m.acceptsImages : true;
  } catch {
    return true;
  }
}

async function exemplarParts(ctx: Ctx, count = 2): Promise<ContentPart[]> {
  if (!(await modelAcceptsImages(ctx.model))) return [];
  const parts: ContentPart[] = [];
  for (const page of ctx.profile.exemplarPages.slice(0, count)) {
    if (!isVisionImage(page)) continue;
    try {
      parts.push({ type: "image_url", image_url: { url: await imageDataUrl(join(styleDir(ctx.styleId), page)) } });
    } catch {}
  }
  if (parts.length) parts.unshift({ type: "text", text: "Reference slides from the style (match their phrasing and density, not their topic):" });
  return parts;
}

export function fallbackSlide(item: OutlineItem, rules: SlideRules, issues: string[], index: number): Slide {
  const raw: Record<string, unknown> = { id: item.id, layout: item.layout, title: item.title };
  if (item.layout === "title" || item.layout === "closing" || item.layout === "section" || item.layout === "full-image") raw.subtitle = item.keyPoints[0] ?? null;
  else raw.bullets = item.keyPoints;
  if (item.needsImage) raw.image = { prompt: item.title };
  return normalizeSlide(raw, rules, issues, index);
}

function prepareRaw(raw: unknown, item: OutlineItem): Record<string, unknown> {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  r.id = item.id;
  r.layout = item.layout;
  const slot = LAYOUT_CONTRACT[item.layout].imageSlot;
  if (slot && !item.needsImage && !LAYOUT_CONTRACT[item.layout].imageRequired) r.image = null;
  if (slot && (item.needsImage || LAYOUT_CONTRACT[item.layout].imageRequired) && !(r.image && typeof r.image === "object")) r.image = { prompt: item.title };
  return r;
}

function extractSlides(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.slides)) return d.slides;
  }
  return [];
}

export async function writeSlides(deckId: string, opts: { model?: string; slideIds?: string[] } = {}): Promise<Deck> {
  return runDeckJob(deckId, "write", async () => {
    const ctx = await loadContext(deckId, opts.model);
    if (!ctx.deck.outline.length) throw new Error("Create an outline first");
    const previous = ctx.deck.status;
    await setStatus(deckId, "writing");
    try {
      const outline = ctx.deck.outline;
      const allowed = [...new Set<LayoutId>([...allowedLayouts(ctx.profile), ...outline.map((o) => o.layout)])];
      const rules = rulesFor(ctx);
      const material = await sourceMaterial(ctx);
      const exemplars = await exemplarParts(ctx);
      const system = slidesSystemPrompt(ctx.profile, ctx.deck, allowed);
      const existing = new Map(ctx.deck.slides.map((s) => [s.id, s]));
      const wanted = new Set(opts.slideIds ?? outline.map((o) => o.id));
      const todo = outline.filter((o) => wanted.has(o.id) && !existing.get(o.id)?.locked);
      const issues: string[] = [];
      const written = new Map<string, Slide>();
      let previousTitles: string[] = [];
      const batches: OutlineItem[][] = [];
      for (let i = 0; i < todo.length; i += WRITE_BATCH) batches.push(todo.slice(i, i + WRITE_BATCH));

      emitDeckEvent(deckId, { type: "progress", stage: "write", done: 0, total: todo.length });
      for (const batch of batches) {
        const content: ContentPart[] = [
          {
            type: "text",
            text: [
              `Deck title: ${ctx.deck.title}`,
              `Full outline (for context):\n${JSON.stringify(compactOutline(outline))}`,
              `Write these slides now, in this order, keeping their ids: ${batch.map((b) => b.id).join(", ")}`,
              previousTitles.length ? `Slides already written (do not repeat their content): ${previousTitles.join(" | ")}` : "",
              `Source material:\n\n${material}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          },
          ...exemplars,
        ];
        const res = await call(ctx, {
          model: ctx.model,
          system,
          content,
          schema: { name: "deck_slides", schema: slidesSchema(allowed) },
          maxTokens: 12000,
          temperature: 0.4,
        });
        const rawSlides = extractSlides(res.data);
        const byId = new Map<string, unknown>();
        rawSlides.forEach((s, i) => {
          const id = s && typeof s === "object" ? String((s as Record<string, unknown>).id ?? "") : "";
          byId.set(batch.some((b) => b.id === id) ? id : (batch[i]?.id ?? id), s);
        });
        for (const item of batch) {
          const index = outline.indexOf(item);
          const raw = byId.get(item.id);
          if (!raw) {
            issues.push(`slide ${index + 1}: the model skipped it, filled from the outline`);
            written.set(item.id, fallbackSlide(item, rules, issues, index));
            continue;
          }
          const slide = normalizeSlide(prepareRaw(raw, item), rules, issues, index);
          const prev = existing.get(item.id);
          slide.comments = prev?.comments ?? [];
          carryCardImages(slide, prev);
          if (prev?.design) slide.design = prev.design;
          if (prev?.image?.file && slide.image && prev.image.slot === slide.image.slot) {
            slide.image = { ...prev.image, prompt: slide.image.prompt || prev.image.prompt };
          }
          written.set(item.id, slide);
        }
        previousTitles = [...previousTitles, ...batch.map((b) => written.get(b.id)?.title ?? b.title)];
        await mutateDeck(deckId, (d) => {
          d.slides = mergeSlides(d.outline, d.slides, written);
        });
        for (const b of batch) emitDeckEvent(deckId, { type: "slide", slideId: b.id });
        emitDeckEvent(deckId, { type: "progress", stage: "write", done: written.size, total: todo.length });
      }
      await flushUsage(ctx);
      return await setStatus(deckId, "written", null, (d) => {
        d.slides = mergeSlides(d.outline, d.slides, written);
        d.issues = issues;
      });
    } catch (e) {
      await flushUsage(ctx).catch(() => {});
      return await setStatus(deckId, failureStatus(previous, "writing"), (e as Error).message);
    }
  });
}

export function mergeSlides(outline: OutlineItem[], current: Slide[], written: Map<string, Slide>): Slide[] {
  const byId = new Map(current.map((s) => [s.id, s]));
  const ordered: Slide[] = [];
  for (const item of outline) {
    const s = written.get(item.id) ?? byId.get(item.id);
    if (s) ordered.push(s);
  }
  const inOutline = new Set(outline.map((o) => o.id));
  for (const s of current) if (!inOutline.has(s.id) && !written.has(s.id)) ordered.push(s);
  return ordered;
}

function keepImage(next: Slide, prev: Slide) {
  if (!next.image) return;
  if (prev.image && prev.image.slot === next.image.slot) {
    const promptChanged = next.image.prompt && next.image.prompt !== prev.image.prompt;
    next.image = { ...prev.image, prompt: next.image.prompt || prev.image.prompt, status: promptChanged && prev.image.status === "failed" ? "none" : prev.image.status };
  }
}

export type Revision = { instruction: string; comments?: SlideComment[]; after?: (slide: Slide, changes: string | null) => string[] };

export function attachmentLabels(comments: SlideComment[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const c of comments) for (const a of c.attachments) if (!labels.has(a)) labels.set(a, `A${labels.size + 1}`);
  return labels;
}

export function parseExtras(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = extractJson(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseImageAction(raw: unknown): { type: ImageActionType; prompt: string | null; attachment: string | null } {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawType = String(r.type ?? r.action ?? r.kind ?? r.mode ?? "keep").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const type = (IMAGE_ACTIONS as readonly string[]).includes(rawType) ? (rawType as ImageActionType) : "keep";
  const promptValue = r.prompt ?? r.description;
  const prompt = typeof promptValue === "string" && promptValue.trim() ? promptValue.trim() : null;
  const attachmentValue = r.attachment ?? r.label;
  const attachment = typeof attachmentValue === "string" && attachmentValue.trim() ? attachmentValue.trim().toUpperCase() : null;
  return { type, prompt, attachment };
}

export async function mergeElements(
  deckId: string,
  current: FreeElement[],
  patch: unknown,
  byLabel: Map<string, string>,
  labels: Map<string, string>,
  dir: string,
): Promise<FreeElement[]> {
  if (!patch || typeof patch !== "object") return current;
  const p = patch as Record<string, unknown>;
  if (p.mode !== "replace" || !Array.isArray(p.items)) return current;
  const byId = new Map(current.map((e) => [e.id, e]));
  const out: FreeElement[] = [];
  for (const item of p.items) {
    if (!item || typeof item !== "object") continue;
    const raw: Record<string, unknown> = { ...(item as Record<string, unknown>) };
    const existing = typeof raw.id === "string" ? byId.get(raw.id) : undefined;
    if (existing && existing.file && !raw.file) raw.file = existing.file;
    const label = String(raw.attachment ?? "").trim().toUpperCase();
    const path = label ? byLabel.get(label) : raw.kind === "image" && !raw.file && labels.size === 1 ? [...labels.keys()][0] : undefined;
    if (path) raw.file = await copyIntoImages(deckId, join(dir, path));
    if (!existing) raw.id = "";
    for (const k of ["fill", "stroke"]) if (raw[k] === "") raw[k] = existing ? existing[k as "fill" | "stroke"] : "none";
    if (raw.color === "") raw.color = existing?.color ?? "text";
    if (!raw.fontSize) raw.fontSize = existing?.fontSize ?? 20;
    if (!raw.opacity) raw.opacity = existing?.opacity ?? 1;
    const el = normalizeElement({ ...(existing ?? {}), ...raw });
    if (el) out.push(el);
  }
  return out;
}

export function applySizes(base: SlideDesign, raw: unknown, currentBoxes: Record<string, DesignBox>) {
  if (!raw || typeof raw !== "object") return;
  const sizes = raw as Record<string, unknown>;
  if (sizes.reset === "fonts" || sizes.reset === "all") base.fontScale = null;
  if (sizes.reset === "boxes" || sizes.reset === "all") {
    base.boxes = null;
    base.cardColumns = null;
    base.cardHeight = null;
  }
  const columns = Number(sizes.cardColumns);
  if (columns === -1) base.cardColumns = null;
  else if (columns >= 1) base.cardColumns = Math.min(6, Math.round(columns));
  const height = Number(sizes.cardHeight);
  if (height === -1) base.cardHeight = null;
  else if (height >= 40) base.cardHeight = Math.min(700, Math.round(height));
  if (Array.isArray(sizes.fontScales)) {
    const scale: Partial<Record<FontKey, number>> = { ...(base.fontScale ?? {}) };
    for (const item of sizes.fontScales) {
      if (!item || typeof item !== "object") continue;
      const { element, scale: value } = item as Record<string, unknown>;
      if (!(FONT_KEYS as readonly string[]).includes(String(element)) || typeof value !== "number" || !Number.isFinite(value)) continue;
      if (Math.abs(value - 1) < 0.001) delete scale[element as FontKey];
      else scale[element as FontKey] = Math.min(2.5, Math.max(0.5, value));
    }
    base.fontScale = Object.keys(scale).length ? scale : null;
  }
  if (Array.isArray(sizes.boxes)) {
    const next: Record<string, DesignBox> = { ...(base.boxes ?? {}) };
    for (const item of sizes.boxes) {
      if (!item || typeof item !== "object") continue;
      const b = item as Record<string, unknown>;
      const name = String(b.element ?? "").trim();
      const current = next[name] ?? currentBoxes[name];
      if (!current) continue;
      const pick = (k: "x" | "y" | "w" | "h") => (typeof b[k] === "number" && (b[k] as number) >= 0 ? Math.round(b[k] as number) : current[k]);
      next[name] = { x: pick("x"), y: pick("y"), w: pick("w"), h: pick("h") };
    }
    base.boxes = Object.keys(next).length ? next : null;
  }
}

export function measurements(slide: Slide, profile: StyleProfile, aspect: "16:9" | "4:3"): { text: string; boxes: Record<string, DesignBox> } {
  const g = boxes(slide.layout, aspect, profile, slide);
  const all: Record<string, DesignBox> = {};
  for (const [name, box] of Object.entries(g.boxes)) if (box && name !== "scrim" && name !== "panel") all[name] = box;
  g.cards.forEach((box, i) => (all[`card${i}`] = box));
  const fmt = (b: DesignBox) => `x ${b.x} y ${b.y} w ${b.w} h ${b.h}`;
  const free = (slide.elements ?? []).map((e) => `${e.id} (${e.kind}${e.kind === "text" ? ` "${e.text.slice(0, 50)}" ${e.fontSize}pt color ${e.color}` : e.kind === "shape" ? ` ${e.shape} fill ${e.fill}` : ""}): ${fmt(e)}${e.opacity < 1 ? ` opacity ${e.opacity}` : ""}`);
  const fonts = ["title", "subtitle", "body", "bullets", "cardHeading", "card", "number", "quote", "table", "timeline"].filter((k) => k in g.basePt).map((k) => `${k} ${g.basePt[k]}pt`);
  const text = [
    `Measurements (canvas ${g.canvas.w}×${g.canvas.h} px): ${Object.entries(all).map(([n, b]) => `${n}: ${fmt(b)}`).join("; ")}`,
    `Base font sizes: ${fonts.join(", ")}${slide.fit ? `; text currently shrunk to fit: ${Object.entries(slide.fit).filter(([k, v]) => v < (g.basePt[k.replace(/\d+$/, "")] ?? v + 1)).map(([k, v]) => `${k} ${v}pt`).join(", ") || "none"}` : ""}`,
    slide.layout === "cards" ? `Card grid: ${g.cards.length} cards, ${new Set(g.cards.map((c) => c.x)).size} columns, card height ${g.cards[0]?.h ?? 0}px` : "",
    `Free elements (front-most last): ${free.length ? free.join("; ") : "none"}`,
    `Deleted layout parts: ${slide.design?.hidden?.join(", ") || "none"}`,
  ]
    .filter(Boolean)
    .join("\n");
  return { text, boxes: all };
}

export async function mergeDesign(
  deckId: string,
  current: SlideDesign | null,
  patch: unknown,
  byLabel: Map<string, string>,
  labels: Map<string, string>,
  dir: string,
  currentBoxes: Record<string, DesignBox> = {},
): Promise<SlideDesign | null> {
  const base: SlideDesign = current ? { ...current } : emptyDesign();
  if (!patch || typeof patch !== "object") return normalizeDesign(base);
  const p = patch as Record<string, unknown>;
  for (const key of ["textPosition", "textAlign", "overlay", "titleColor", "textColor", "background", "decorColor"] as const) {
    const v = p[key];
    if (v === "default") (base as Record<string, unknown>)[key] = null;
    else if (typeof v === "string" && v !== "keep") (base as Record<string, unknown>)[key] = v;
  }
  applySizes(base, p.sizes, currentBoxes);
  if (p.pageNumber === "none") base.pageNumber = null;
  else if (typeof p.pageNumber === "string" && (LOGO_CORNERS as readonly string[]).includes(p.pageNumber)) base.pageNumber = p.pageNumber as LogoCorner;
  if (p.decor === "hide") base.hideDecor = true;
  else if (p.decor === "show") base.hideDecor = false;
  if (p.styleLogo === "hide" || p.hideStyleLogo === true) base.hideStyleLogo = true;
  else if (p.styleLogo === "show" || p.hideStyleLogo === false) base.hideStyleLogo = false;
  const logo = p.logo && typeof p.logo === "object" ? (p.logo as Record<string, unknown>) : null;
  if (logo) {
    const source = String(logo.source ?? "").trim();
    const position = (LOGO_CORNERS as readonly string[]).includes(String(logo.position)) ? (logo.position as LogoCorner) : (base.logo?.position ?? "top-right");
    if (/^remove$/i.test(source)) base.logo = null;
    else if (!source || /^(keep|none)$/i.test(source)) base.logo = base.logo ? { ...base.logo, position } : null;
    else {
      const path = byLabel.get(source.toUpperCase()) ?? (labels.size === 1 ? [...labels.keys()][0]! : null);
      if (path) base.logo = { file: await copyIntoImages(deckId, join(dir, path)), position };
    }
  }
  return normalizeDesign(base);
}

export async function rewriteSlide(ctx: Ctx, slideId: string, material: string, revision: Revision): Promise<Slide> {
  const deck = await requireDeck(ctx.deck.id);
  const index = deck.slides.findIndex((s) => s.id === slideId);
  const current = deck.slides[index];
  if (!current) throw new Error("Slide not found");
  if (current.locked) throw new Error("Slide is locked. Unlock it to regenerate.");
  const allowed = [...LAYOUT_IDS];
  const dir = deckDir(ctx.deck.id);
  const measured = measurements(current, ctx.profile, deck.aspect);
  const labels = attachmentLabels(revision.comments ?? []);
  const byLabel = new Map([...labels].map(([path, label]) => [label, path]));
  const vision = await modelAcceptsImages(ctx.model);
  const visual: ContentPart[] = [];
  if (vision) {
    if (current.image?.file) {
      try {
        visual.push({ type: "text", text: "Current slide image:" }, { type: "image_url", image_url: { url: await imageDataUrl(join(dir, current.image.file)) } });
      } catch {}
    }
    for (const [path, label] of labels) {
      try {
        visual.push({ type: "text", text: `Attachment ${label} from the author:` }, { type: "image_url", image_url: { url: await imageDataUrl(join(dir, path)) } });
      } catch {}
    }
  } else if (labels.size) {
    visual.push({ type: "text", text: `The author attached ${labels.size} image(s) (${[...labels.values()].join(", ")}), which this model cannot see. Use them only as the author describes.` });
  }
  const instruction = revision.comments?.length ? commentInstruction(revision.comments, labels) : revision.instruction;
  const res = await call(ctx, {
    model: ctx.model,
    system:
      slidesSystemPrompt(ctx.profile, deck, allowed) +
      "\n\nYou are revising one existing slide. Apply the author's instruction or review comments exactly, and keep everything they do not mention. Keep the same id. You may change the layout when the instruction asks for it.\n\n" +
      IMAGE_ACTION_RULES +
      "\n\n" +
      DESIGN_RULES +
      "\n\n" +
      SIZE_RULES +
      "\n\n" +
      ELEMENT_RULES +
      "\n\n" +
      EXTRAS_RULES +
      "\n\n" +
      HISTORY_RULES,
    content: [
      {
        type: "text",
        text: [
          `Deck title: ${deck.title}`,
          `Outline: ${JSON.stringify(compactOutline(deck.outline))}`,
          `Current slide (${index + 1} of ${deck.slides.length}): ${JSON.stringify(slideForPrompt(current))}`,
          measured.text,
          slideProblems(current).length ? `Detected problems on this slide (what the author sees):\n- ${slideProblems(current).join("\n- ")}\nWhen the author asks to fix the slide, its layout or how it looks, fix these problems.` : "Detected problems on this slide: none.",
          historyBlock(current.comments.filter((c) => !(revision.comments ?? []).some((r) => r.id === c.id))),
          `Current image: ${current.image?.file ? `yes, prompt "${current.image.prompt}"` : current.image ? `none yet, prompt "${current.image.prompt}"` : "the layout has no image"}`,
          instruction.trim() || "Improve this slide.",
          `Source material:\n\n${material}`,
        ].join("\n\n"),
      },
      ...visual,
      ...(await exemplarParts(ctx, 1)),
    ],
    schema: { name: "slide_revision", schema: slideRevisionSchema(allowed) },
    maxTokens: 4000,
    temperature: 0.5,
  });
  const data = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
  const action = parseImageAction(data.imageAction);
  await Bun.write(
    join(dir, "logs", `revision-${slideId}.json`),
    JSON.stringify({ at: new Date().toISOString(), model: res.model, instruction: instruction.slice(0, 2000), response: data }, null, 2),
  ).catch(() => {});
  const attachmentPath = action.attachment ? (byLabel.get(action.attachment) ?? null) : labels.size === 1 ? [...labels.keys()][0]! : null;
  const issues: string[] = [];
  const extras = parseExtras(data.extras);
  const raw: Record<string, unknown> = { ...data, ...extras, id: current.id };
  delete raw.extras;
  const changeSummary = typeof data.changeSummary === "string" && data.changeSummary.trim() ? data.changeSummary.trim().slice(0, 500) : null;
  delete raw.changeSummary;
  delete raw.imageAction;
  const designPatch = raw.design;
  delete raw.design;
  const elementsPatch = raw.elements;
  delete raw.elements;
  const hiddenPatch = raw.hidden;
  delete raw.hidden;
  if ((action.type === "regenerate" || action.type === "generate_from_attachment" || action.type === "edit_current") && action.prompt) raw.image = { prompt: action.prompt };
  let next = normalizeSlide(raw, rulesFor(ctx), issues, index);
  const wantsImage = action.type === "regenerate" || action.type === "use_attachment" || action.type === "generate_from_attachment" || action.type === "edit_current";
  carryCardImages(next, current);
  if (wantsImage && !LAYOUT_CONTRACT[next.layout].imageSlot && next.layout !== "cards") {
    next = remapLayout(next, "image-right", { ...rulesFor(ctx), maxBullets: 8, maxWordsPerBullet: 60 }, issues);
    if (next.image) next.image.prompt = action.prompt ?? next.title;
  }
  keepImage(next, current);
  if (next.image && action.prompt && (action.type === "regenerate" || action.type === "generate_from_attachment" || action.type === "edit_current")) next.image.prompt = action.prompt;
  if (next.image && current.image?.file && action.type === "keep" && next.layout === current.layout) next.image.prompt = current.image.prompt;
  if (action.type === "remove" && next.image) {
    next.image = LAYOUT_CONTRACT[next.layout].imageRequired ? { ...next.image, file: null, status: "none", history: current.image?.file ? [current.image.file, ...next.image.history].slice(0, 5) : next.image.history } : null;
  }
  next.fit = undefined;
  delete next.overflow;
  let design = await mergeDesign(ctx.deck.id, current.design ?? null, designPatch, byLabel, labels, dir, measured.boxes);
  if (hiddenPatch && typeof hiddenPatch === "object" && (hiddenPatch as Record<string, unknown>).mode === "replace") {
    design = normalizeDesign({ ...(design ?? emptyDesign()), hidden: (hiddenPatch as Record<string, unknown>).names });
  }
  const elements = await mergeElements(ctx.deck.id, current.elements ?? [], elementsPatch, byLabel, labels, dir);
  if (elements.length) next.elements = elements;
  else delete next.elements;
  if (design && next.layout !== current.layout && design.boxes && design.boxes === current.design?.boxes) {
    design = normalizeDesign({ ...design, boxes: null, cardColumns: next.layout === "cards" ? design.cardColumns : null, cardHeight: next.layout === "cards" ? design.cardHeight : null });
  }
  if (design) next.design = design;
  else delete next.design;
  let saved = next;
  let touched: string[] = [];
  await mutateDeck(ctx.deck.id, (d) => {
    const live = d.slides.find((s) => s.id === slideId);
    saved = { ...next, comments: live?.comments ?? current.comments };
    touched = revision.after?.(saved, changeSummary) ?? [];
    d.slides = d.slides.map((s) => (s.id === slideId ? saved : s));
    d.issues = [...d.issues.filter((i) => !i.startsWith(`slide ${index + 1}:`)), ...issues];
  });
  emitDeckEvent(ctx.deck.id, { type: "slide", slideId });

  if (saved.layout === "cards" && saved.cards.some((c) => c.icon)) {
    const settings = getSettings();
    await generateCardImages(ctx.deck.id, slideId, { profile: ctx.profile, model: settings.imageModel, force: action.type === "regenerate", concurrency: settings.imageConcurrency });
  }
  if (saved.image) {
    const settings = getSettings();
    const imageOpts = { profile: ctx.profile, model: settings.imageModel, force: true, useExemplars: settings.useExemplarsAsImageReferences };
    if (action.type === "use_attachment" && attachmentPath) {
      await useImageFileOnSlide(ctx.deck.id, slideId, join(dir, attachmentPath));
    } else if (action.type === "generate_from_attachment") {
      await generateSlideImage(ctx.deck.id, slideId, { ...imageOpts, extraReferences: attachmentPath ? [join(dir, attachmentPath)] : [] });
    } else if (action.type === "edit_current" && current.image?.file) {
      await generateSlideImage(ctx.deck.id, slideId, { ...imageOpts, extraReferences: [join(dir, current.image.file)], referenceMode: "edit" });
    } else if (
      action.type === "regenerate" ||
      action.type === "edit_current" ||
      (!saved.image.file && action.type !== "remove" && saved.image.prompt.trim() && (saved.layout !== current.layout || !current.image?.file))
    ) {
      await generateSlideImage(ctx.deck.id, slideId, imageOpts);
    }
  }
  let final = saved;
  await mutateDeck(ctx.deck.id, (d) => {
    const s = d.slides.find((x) => x.id === slideId);
    if (!s) return;
    const diff = describeSlideDiff(current, s);
    s.comments = s.comments.map((c) => (touched.includes(c.id) ? { ...c, diff } : c));
    final = s;
  });
  return final;
}

export async function regenerateSlide(deckId: string, slideId: string, instruction: string, opts: { model?: string } = {}): Promise<Slide> {
  return runDeckJob(deckId, "regenerate", async () => {
    const ctx = await loadContext(deckId, opts.model);
    try {
      const text = instruction.trim() || "Improve this slide.";
      return await rewriteSlide(ctx, slideId, await sourceMaterial(ctx), { instruction: `Instruction: ${text}`, after: (s, changes) => logInstruction(s, text, changes) });
    } finally {
      await flushUsage(ctx).catch(() => {});
    }
  });
}

function markApplied(slide: Slide, ids: Set<string>, changes: string | null): string[] {
  const at = new Date().toISOString();
  slide.comments = slide.comments.map((c) => (ids.has(c.id) ? { ...c, status: "applied", appliedAt: at, changes } : c));
  return [...ids];
}

function logInstruction(slide: Slide, instruction: string, changes: string | null): string[] {
  const at = new Date().toISOString();
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  slide.comments = [...slide.comments, { id, text: instruction, status: "applied", createdAt: at, appliedAt: at, attachments: [], changes, diff: null, kind: "instruction" }];
  return [id];
}

export function openComments(slide: Slide, commentIds?: string[]) {
  const wanted = commentIds?.length ? new Set(commentIds) : null;
  return slide.comments.filter((c) => c.status === "open" && (!wanted || wanted.has(c.id)));
}

export async function applySlideComments(deckId: string, slideId: string, opts: { commentIds?: string[]; model?: string } = {}): Promise<Slide> {
  return runDeckJob(deckId, "comments", async () => {
    const ctx = await loadContext(deckId, opts.model);
    const slide = ctx.deck.slides.find((s) => s.id === slideId);
    if (!slide) throw new Error("Slide not found");
    const comments = openComments(slide, opts.commentIds);
    if (!comments.length) throw new Error("No open comments to apply on this slide");
    try {
      const ids = new Set(comments.map((c) => c.id));
      return await rewriteSlide(ctx, slideId, await sourceMaterial(ctx), { instruction: "", comments, after: (s, changes) => markApplied(s, ids, changes) });
    } finally {
      await flushUsage(ctx).catch(() => {});
    }
  });
}

export type CommentRunResult = { applied: number; failed: { slideId: string; error: string }[] };

export async function applyDeckComments(deckId: string, opts: { model?: string } = {}): Promise<CommentRunResult> {
  return runDeckJob(deckId, "comments", async () => {
    const ctx = await loadContext(deckId, opts.model);
    const targets = ctx.deck.slides.filter((s) => !s.locked && openComments(s).length);
    const result: CommentRunResult = { applied: 0, failed: [] };
    if (!targets.length) return result;
    const material = await sourceMaterial(ctx);
    emitDeckEvent(deckId, { type: "progress", stage: "comments", done: 0, total: targets.length });
    try {
      for (const [n, target] of targets.entries()) {
        const live = (await requireDeck(deckId)).slides.find((s) => s.id === target.id);
        const comments = live ? openComments(live) : [];
        if (comments.length) {
          try {
            const ids = new Set(comments.map((c) => c.id));
            await rewriteSlide(ctx, target.id, material, { instruction: "", comments, after: (s, changes) => markApplied(s, ids, changes) });
            result.applied += comments.length;
          } catch (e) {
            result.failed.push({ slideId: target.id, error: (e as Error).message });
            if (isCreditsError(e)) break;
          }
        }
        emitDeckEvent(deckId, { type: "progress", stage: "comments", done: n + 1, total: targets.length });
      }
    } finally {
      await flushUsage(ctx).catch(() => {});
      await mutateDeck(deckId, (d) => {
        d.error = result.failed.length ? `${result.failed.length} slide(s) could not apply comments: ${result.failed[0]!.error}` : null;
      });
    }
    return result;
  });
}

function textItems(slide: Slide): string[] {
  return [
    ...slide.bullets,
    ...slide.columns.flatMap((c) => c.bullets.map((b) => (c.heading ? `${c.heading}: ${b}` : b))),
    ...slide.cards.map((c) => (c.heading && c.text ? `${c.heading}: ${c.text}` : c.heading || c.text)),
    ...slide.timeline.map((t) => (t.label ? `${t.label}: ${t.text}` : t.text)),
    ...(slide.table ? slide.table.rows.map((r) => r.join(" · ")) : []),
  ].filter(Boolean);
}

export function remapLayout(slide: Slide, layout: LayoutId, rules: SlideRules, issues: string[]): Slide {
  const items = textItems(slide);
  const body = slide.body ?? slide.quote?.text ?? null;
  const split = (s: string) => {
    const m = s.match(/^([^:]{1,40}):\s*(.+)$/);
    return m ? { head: m[1]!.trim(), rest: m[2]!.trim() } : { head: "", rest: s };
  };
  const raw: Record<string, unknown> = { id: slide.id, layout, title: slide.title, subtitle: slide.subtitle, kicker: slide.kicker, notes: slide.notes, locked: slide.locked, comments: slide.comments, design: slide.design ?? null };
  switch (layout) {
    case "title":
    case "section":
    case "closing":
    case "full-image":
      raw.subtitle = slide.subtitle ?? body ?? items[0] ?? null;
      break;
    case "agenda":
    case "bullets":
      raw.bullets = items.length ? items : body ? [body] : [];
      if (layout === "bullets" && items.length && body) raw.body = body;
      break;
    case "image-left":
    case "image-right":
      if (items.length) raw.bullets = items;
      else raw.body = body;
      break;
    case "two-column":
    case "comparison": {
      if (slide.columns.length) raw.columns = slide.columns;
      else {
        const half = Math.ceil(items.length / 2);
        raw.columns = [
          { heading: "", bullets: items.slice(0, half) },
          { heading: "", bullets: items.slice(half) },
        ];
      }
      if (layout === "comparison") raw.body = body;
      break;
    }
    case "cards":
      raw.cards = (slide.cards.length ? slide.cards : items.slice(0, 4).map((i) => ({ heading: split(i).head, text: split(i).rest, icon: null }))).slice(0, 4);
      break;
    case "timeline":
      raw.timeline = (slide.timeline.length ? slide.timeline : items.slice(0, 6).map((i, n) => ({ label: split(i).head || String(n + 1), text: split(i).rest }))).slice(0, 6);
      break;
    case "big-number": {
      const source = [slide.number?.value, ...items, body].filter(Boolean).join(" ");
      const m = source.match(/[$€£៛]?\d[\d.,]*\s?(%|k|K|M|B|x)?/);
      raw.number = slide.number ?? { value: m?.[0]?.trim() ?? "", label: items[0] ?? "", caption: null };
      raw.body = body ?? (items.length > 1 ? items.slice(1).join(". ") : null);
      break;
    }
    case "quote":
      raw.quote = slide.quote ?? { text: body ?? items[0] ?? slide.title, author: null };
      break;
    case "chart":
      raw.chart = slide.chart ?? null;
      raw.body = body;
      break;
    case "table":
      raw.table = slide.table ?? { headers: ["Item", "Detail"], rows: items.map((i) => [split(i).head || i, split(i).head ? split(i).rest : ""]) };
      break;
  }
  const slot = LAYOUT_CONTRACT[layout].imageSlot;
  if (slot) {
    const keep = slide.image && slide.image.slot === slot ? slide.image : null;
    raw.image = keep ?? { prompt: slide.image?.prompt || slide.title, slot, aspect: imageAspectForSlot(slot, rules.aspect) };
  }
  const next = normalizeSlide(raw, { ...rules, keepImageState: true }, issues);
  const used = new Set(textItems(next).concat(next.body ?? "", next.subtitle ?? "", next.quote?.text ?? ""));
  const lost = items.filter((i) => !used.has(i) && ![...used].some((u) => u.includes(split(i).rest)));
  if (lost.length) next.notes = [next.notes, ...lost.map((l) => `- ${l}`)].filter(Boolean).join("\n");
  return next;
}

export async function changeSlideLayout(deckId: string, slideId: string, layout: LayoutId, opts: { model?: string; ai?: boolean } = {}): Promise<Slide> {
  const deck = await requireDeck(deckId);
  const index = deck.slides.findIndex((s) => s.id === slideId);
  const current = deck.slides[index];
  if (!current) throw new Error("Slide not found");
  if (current.locked) throw new Error("Slide is locked. Unlock it to change the layout.");
  if (current.layout === layout) return current;
  const useAi = opts.ai !== false && Boolean(config.openrouter.apiKey);
  let next: Slide;
  if (!useAi) {
    const style = await getStyle(deck.styleId);
    const density = style?.profile?.density ?? { maxBullets: 6, maxWordsPerBullet: 14 };
    next = remapLayout(current, layout, { aspect: deck.aspect, maxBullets: Math.max(density.maxBullets, 8), maxWordsPerBullet: 60 }, []);
  } else {
    next = await runDeckJob(deckId, "layout", async () => {
      const ctx = await loadContext(deckId, opts.model);
      try {
        const res = await call(ctx, {
          model: ctx.model,
          system:
            slidesSystemPrompt(ctx.profile, ctx.deck, [layout]) +
            `\n\nYou are moving an existing slide's content into the "${layout}" layout. Keep the same id and the same facts and wording where possible; restructure them into the fields this layout uses. Do not add new facts.`,
          content: [{ type: "text", text: `Current slide: ${JSON.stringify(slideForPrompt(current))}\nTarget layout: ${layout}` }],
          schema: { name: "slide", schema: slideSchema([layout]) },
          maxTokens: 4000,
          temperature: 0.2,
        });
        const issues: string[] = [];
        const raw = { ...(res.data as Record<string, unknown>), id: current.id, layout };
        const slide = normalizeSlide(raw, rulesFor(ctx), issues, index);
        keepImage(slide, current);
        slide.comments = current.comments;
        if (current.design) slide.design = current.design;
        return slide;
      } finally {
        await flushUsage(ctx).catch(() => {});
      }
    });
  }
  next.fit = undefined;
  await mutateDeck(deckId, (d) => {
    d.slides = d.slides.map((s) => (s.id === slideId ? next : s));
    const o = d.outline.find((x) => x.id === slideId);
    if (o) o.layout = layout;
  });
  emitDeckEvent(deckId, { type: "slide", slideId });
  return next;
}
