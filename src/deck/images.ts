import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { readdir } from "node:fs/promises";
import { addUsage } from "../ai/openrouter.ts";
import { extensionFor, generateImage, ImageError } from "../ai/images.ts";
import { imageDataUrl, visionReadable } from "../ai/openrouter.ts";
import { getSettings } from "../settings.ts";
import { getStyle, listStyleImageRefs, styleDir } from "../store.ts";
import { colorName } from "../layout/colorNames.ts";
import { sanitizeSvg } from "../util/svg.ts";
import { brandName, fetchOfficialLogo, isLogoRequest } from "../ai/logos.ts";
import type { StyleProfile } from "../types.ts";
import { deckDir, emitDeckEvent, mutateDeck, requireDeck, runDeckJob } from "./store.ts";
import type { CardImage, Deck, ImageSlot, Slide, SlideCard } from "./types.ts";

export const HISTORY_LIMIT = 5;

const SLOT_HINTS: Record<ImageSlot, string> = {
  "full-bg": "wide scene, main subject on the left third, calm uncluttered area on the right and center for overlaid text",
  "left-half": "vertical composition, subject centered, fills the frame, simple background",
  "right-half": "vertical composition, subject centered, fills the frame, simple background",
  card: "square composition, single clear subject, simple background",
  inline: "balanced composition, single clear subject",
};

export function buildImagePrompt(profile: Pick<StyleProfile, "imagery" | "palette">, slide: Pick<Slide, "image">): string {
  const spec = slide.image;
  if (!spec) return "";
  const lines = [
    profile.imagery.style.trim() ? `${profile.imagery.style.trim().replace(/\.$/, "")}.` : "",
    `${spec.prompt.trim().replace(/\.$/, "")}.`,
    `Composition: ${SLOT_HINTS[spec.slot]}.`,
    `Color palette: ${[...new Set([profile.palette.primary, profile.palette.accent, profile.palette.secondary].map(colorName))].join(", ")} with ${colorName(profile.palette.background)} tones.`,
    "No text, no letters, no numbers, no logos, no watermarks.",
    profile.imagery.avoid.length ? `Avoid: ${profile.imagery.avoid.join(", ")}.` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

export function buildIconPrompt(profile: Pick<StyleProfile, "imagery" | "palette">, card: Pick<SlideCard, "icon">): string {
  if (isLogoRequest(card.icon)) return buildLogoPrompt(card);
  return [
    `Simple flat icon representing: ${(card.icon ?? "").trim().replace(/\.$/, "")}.`,
    `Clean minimal vector icon from one consistent icon set, bold simple shapes, main color ${colorName(profile.palette.primary)} with a small ${colorName(profile.palette.accent)} accent, plain ${colorName(profile.palette.background)} background, centered with generous padding.`,
    "No text, no letters, no numbers, no logos, no watermarks, no photo, no frame.",
    profile.imagery.avoid.length ? `Avoid: ${profile.imagery.avoid.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function iconReferencePaths(opts: { useCurrent: boolean; currentFile: string | null; logo: boolean; reference: string | null }): string[] {
  if (opts.useCurrent && opts.currentFile && visionReadable(opts.currentFile)) return [opts.currentFile];
  if (opts.logo) return [];
  return opts.reference && visionReadable(opts.reference) ? [opts.reference] : [];
}

export function needsCardImage(card: SlideCard, force: boolean): boolean {
  if (!card.icon?.trim()) return false;
  if (force) return true;
  return !(card.image?.file && (card.image.status === "done" || card.image.status === "uploaded"));
}

export function imageCacheKey(parts: { model: string; prompt: string; aspect: string; seed: number | null; referenceHashes: string[] }): string {
  return createHash("sha256")
    .update([parts.model, parts.prompt, parts.aspect, parts.seed ?? "", ...parts.referenceHashes].join("\n"))
    .digest("hex")
    .slice(0, 32);
}

async function fileHash(path: string): Promise<string> {
  return createHash("sha256")
    .update(new Uint8Array(await Bun.file(path).arrayBuffer()))
    .digest("hex")
    .slice(0, 16);
}

export async function referenceFiles(deck: Deck, profile: StyleProfile, useExemplars: boolean): Promise<string[]> {
  const files: string[] = [];
  if (deck.imageReferenceFile) {
    const p = join(deckDir(deck.id), deck.imageReferenceFile);
    if (await Bun.file(p).exists()) files.push(p);
  }
  const refs = await listStyleImageRefs(deck.styleId);
  if (refs.length) files.push(...refs.slice(0, 2).map((r) => join(styleDir(deck.styleId), r)));
  else if (useExemplars) files.push(...profile.exemplarPages.filter((p) => /\.(png|jpe?g|webp)$/i.test(p)).slice(0, 2).map((p) => join(styleDir(deck.styleId), p)));
  return files.slice(0, 3);
}

async function findCached(dir: string, key: string): Promise<string | null> {
  try {
    const hit = (await readdir(dir)).find((f) => f.startsWith(`${key}.`));
    return hit ? `images/${hit}` : null;
  } catch {
    return null;
  }
}

function pushHistory(history: string[], file: string | null): string[] {
  if (!file) return history;
  return [file, ...history.filter((h) => h !== file)].slice(0, HISTORY_LIMIT);
}

export function needsImage(slide: Slide, force: boolean): boolean {
  if (!slide.image || !slide.image.prompt.trim()) return false;
  if (force) return true;
  return !(slide.image.file && (slide.image.status === "done" || slide.image.status === "uploaded"));
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let refusedOnce = false;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const err = e instanceof ImageError ? e : new ImageError((e as Error).message, "transient");
      if (err.kind === "transient" && attempt < 2) {
        await Bun.sleep(1500 * 2 ** attempt);
        continue;
      }
      if (err.kind === "refused" && !refusedOnce && attempt === 0 && /no image returned|returned no image/i.test(err.message)) {
        refusedOnce = true;
        continue;
      }
      throw err;
    }
  }
}

async function runQueue<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>, stopped: () => boolean = () => false) {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length && !stopped()) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

export function visualModelKey(model: string): string {
  const settings = getSettings();
  return settings.visualMode === "svg" ? `svg:${settings.textModel}` : model;
}

function paletteOf(profile: Pick<StyleProfile, "palette">): string[] {
  return [...new Set([profile.palette.primary, profile.palette.accent, profile.palette.secondary, profile.palette.background].filter(Boolean))];
}

export type SlideImageOutcome = "generated" | "cached" | "failed" | "skipped" | "credits";

export const WAITING_FOR_CREDITS = "Waiting for AI provider credits. Top up your provider account (for OpenRouter: https://openrouter.ai/settings/credits), then generate again.";

export async function generateSlideImage(
  deckId: string,
  slideId: string,
  opts: { profile: StyleProfile; model: string; force: boolean; useExemplars: boolean; extraReferences?: string[]; referenceMode?: "follow" | "edit"; change?: string | null },
): Promise<SlideImageOutcome> {
  const deck = await requireDeck(deckId);
  const current = deck.slides.find((s) => s.id === slideId);
  if (!current?.image || !current.image.prompt.trim()) return "skipped";
  const extra = (opts.extraReferences ?? []).filter(Boolean);
  const styleRefs = await referenceFiles(deck, opts.profile, opts.useExemplars);
  const refPaths = [...extra, ...styleRefs].filter(visionReadable).slice(0, 4);
  const refHashes = await Promise.all(refPaths.map(fileHash));
  const note =
    opts.referenceMode === "edit"
      ? "\nThe first reference image is the current picture: keep its style, subjects and composition and change only what this description asks for."
      : "\nFollow the first reference image closely for subject, composition and look.";
  const prompt = buildImagePrompt(opts.profile, current) + (extra.length ? note : "") + (opts.change ? `\nRequested change: ${opts.change}` : "");
  const seed = current.image.seed;
  const model = visualModelKey(opts.model);
  const key = imageCacheKey({ model, prompt, aspect: current.image.aspect, seed, referenceHashes: refHashes });
  const update = async (patch: Partial<NonNullable<Slide["image"]>>, cost = 0) => {
    await mutateDeck(deckId, (d) => {
      const s = d.slides.find((x) => x.id === slideId);
      if (!s?.image) return;
      if (patch.file && patch.file !== s.image.file) patch.history = pushHistory(s.image.history, s.image.file);
      if (patch.file && opts.change) patch.notes = { ...(s.image.notes ?? {}), [patch.file]: opts.change };
      s.image = { ...s.image, ...patch };
      if (patch.status === "done") d.error = null;
      if (cost) addUsage(d.usage, { promptTokens: 0, completionTokens: 0, cost, calls: 1 });
    });
    emitDeckEvent(deckId, { type: "image", slideId, status: patch.status ?? current.image!.status, file: patch.file ?? null, error: patch.error ?? null });
  };

  const cached = opts.force ? null : await findCached(join(deckDir(deckId), "images"), key);
  if (cached) {
    await update({ status: "done", file: cached, model, error: null });
    return "cached";
  }
  await update({ status: "generating", error: null });
  try {
    const references = await Promise.all(refPaths.map((p) => imageDataUrl(p)));
    const res = await withRetry(() => generateImage({ model, prompt, aspect: current.image!.aspect, seed, references, palette: paletteOf(opts.profile), kind: "picture" }));
    const rel = `images/${key}${extensionFor(res.mediaType)}`;
    await Bun.write(join(deckDir(deckId), rel), res.bytes);
    await update({ status: "done", file: rel, model: res.model, error: null }, res.cost);
    return "generated";
  } catch (e) {
    if (e instanceof ImageError && e.kind === "credits") {
      await update({ status: "none", error: WAITING_FOR_CREDITS });
      return "credits";
    }
    await update({ status: "failed", error: (e as Error).message });
    return "failed";
  }
}

export function buildLogoPrompt(card: Pick<SlideCard, "icon">): string {
  const brand = brandName(card.icon ?? "") || (card.icon ?? "");
  return [
    `The official logo of ${brand}, reproduced as accurately as possible: its real shape, symbol and brand colors.`,
    "Flat, centered on a plain white background with generous padding. Only the logo itself: no extra text, no frame, no other objects.",
  ].join("\n");
}

export async function generateCardImage(
  deckId: string,
  slideId: string,
  index: number,
  opts: { profile: StyleProfile; model: string; force: boolean; reference?: string | null; change?: string | null; useCurrent?: boolean },
): Promise<SlideImageOutcome> {
  const deck = await requireDeck(deckId);
  const card = deck.slides.find((s) => s.id === slideId)?.cards[index];
  if (!card?.icon?.trim()) return "skipped";
  const icon = card.icon;
  const logo = isLogoRequest(icon);
  const update = async (patch: Partial<CardImage>, cost = 0, note: string | null = null) => {
    await mutateDeck(deckId, (d) => {
      const c = d.slides.find((x) => x.id === slideId)?.cards[index];
      if (!c || c.icon !== icon) return;
      const prev: CardImage = { file: null, status: "none", error: null, model: null, prompt: icon, ...(c.image ?? {}) };
      const next: CardImage = { ...prev, ...patch };
      if (patch.file && patch.file !== prev.file) next.history = pushHistory(prev.history ?? [], prev.file);
      if (patch.file && note) next.notes = { ...(prev.notes ?? {}), [patch.file]: note };
      c.image = next;
      if (cost) addUsage(d.usage, { promptTokens: 0, completionTokens: 0, cost, calls: 1 });
    });
    emitDeckEvent(deckId, { type: "image", slideId, status: patch.status ?? "none", file: patch.file ?? null, error: patch.error ?? null });
  };

  if (logo && !opts.change && !opts.useCurrent) {
    const official = await fetchOfficialLogo(icon);
    if (official) {
      const bytes = new TextEncoder().encode(official.svg);
      const rel = `images/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.svg`;
      await Bun.write(join(deckDir(deckId), rel), bytes);
      await update({ status: "done", file: rel, model: `simple-icons:${official.slug}`, error: null, prompt: icon }, 0, "Official logo from Simple Icons");
      return "generated";
    }
  }

  const refPaths = iconReferencePaths({
    useCurrent: Boolean(opts.useCurrent),
    currentFile: card.image?.file ? join(deckDir(deckId), card.image.file) : null,
    logo,
    reference: opts.reference ?? null,
  });
  let prompt = logo ? buildLogoPrompt(card) : buildIconPrompt(opts.profile, card);
  if (opts.useCurrent && refPaths.length) prompt += "\nThe reference image is the current picture: keep it and change only what is asked below.";
  else if (!logo && refPaths.length) prompt += "\nThe reference image is another icon from the same set: copy only its drawing style (line weight, colors, background, padding). Draw the subject described above, not the subject of the reference.";
  if (opts.change) prompt += `\nRequested change: ${opts.change}`;
  const iconModel = visualModelKey(opts.model);
  const key = imageCacheKey({ model: iconModel, prompt, aspect: "1:1", seed: null, referenceHashes: await Promise.all(refPaths.map(fileHash)) });
  const cached = opts.force ? null : await findCached(join(deckDir(deckId), "images"), key);
  if (cached) {
    await update({ status: "done", file: cached, model: iconModel, error: null, prompt: icon }, 0, opts.change);
    return "cached";
  }
  await update({ status: "generating", error: null });
  try {
    const references = await Promise.all(refPaths.map((p) => imageDataUrl(p)));
    const res = await withRetry(() => generateImage({ model: iconModel, prompt, aspect: "1:1", references, palette: paletteOf(opts.profile), kind: "icon" }));
    const rel = `images/${key}${extensionFor(res.mediaType)}`;
    await Bun.write(join(deckDir(deckId), rel), res.bytes);
    await update({ status: "done", file: rel, model: res.model, error: null, prompt: icon }, res.cost, opts.change);
    return "generated";
  } catch (e) {
    if (e instanceof ImageError && e.kind === "credits") {
      await update({ status: "none", error: WAITING_FOR_CREDITS });
      return "credits";
    }
    await update({ status: "failed", error: (e as Error).message });
    return "failed";
  }
}

export async function generateCardImages(
  deckId: string,
  slideId: string,
  opts: { profile: StyleProfile; model: string; force: boolean; concurrency: number; onDone?: (outcome: SlideImageOutcome) => void; stopped?: () => boolean },
): Promise<SlideImageOutcome[]> {
  const slide = (await requireDeck(deckId)).slides.find((s) => s.id === slideId);
  if (!slide) return [];
  const indexes = slide.cards.map((c, i) => (needsCardImage(c, opts.force) ? i : -1)).filter((i) => i >= 0);
  if (!indexes.length) return [];
  const outcomes: SlideImageOutcome[] = [];
  const record = (outcome: SlideImageOutcome) => {
    outcomes.push(outcome);
    opts.onDone?.(outcome);
  };
  const stopped = () => outcomes.includes("credits") || (opts.stopped?.() ?? false);
  const logos = indexes.filter((i) => isLogoRequest(slide.cards[i]!.icon));
  const icons = indexes.filter((i) => !isLogoRequest(slide.cards[i]!.icon));

  await runQueue(logos, opts.concurrency, async (i) => record(await generateCardImage(deckId, slideId, i, { ...opts, reference: null })), stopped);

  if (icons.length && !stopped()) {
    const existingRef = slide.cards.find((c, i) => !indexes.includes(i) && !isLogoRequest(c.icon) && c.image?.file && visionReadable(c.image.file))?.image?.file ?? null;
    let reference = existingRef ? join(deckDir(deckId), existingRef) : null;
    let rest = icons;
    if (!reference) {
      const first = icons[0]!;
      const outcome = await generateCardImage(deckId, slideId, first, { ...opts, reference: null });
      record(outcome);
      const file = (await requireDeck(deckId)).slides.find((s) => s.id === slideId)?.cards[first]?.image?.file;
      reference = file && visionReadable(file) && outcome !== "failed" && outcome !== "credits" ? join(deckDir(deckId), file) : null;
      rest = icons.slice(1);
    }
    await runQueue(rest, opts.concurrency, async (i) => record(await generateCardImage(deckId, slideId, i, { ...opts, reference })), stopped);
  }
  return outcomes;
}

export async function reviseImage(deckId: string, slideId: string, opts: { instruction: string; card?: number | null; model?: string; mode?: "edit" | "new" }): Promise<SlideImageOutcome> {
  return runDeckJob(deckId, "images", () => reviseImageCore(deckId, slideId, opts));
}

export async function reviseImageCore(deckId: string, slideId: string, opts: { instruction: string; card?: number | null; model?: string; mode?: "edit" | "new" }): Promise<SlideImageOutcome> {
  {
    const deck = await requireDeck(deckId);
    const slide = deck.slides.find((s) => s.id === slideId);
    if (!slide) throw new Error("Slide not found");
    const style = await getStyle(deck.styleId);
    if (!style?.profile) throw new Error("The deck's style has no profile");
    const settings = getSettings();
    const model = opts.model || settings.imageModel;
    const instruction = opts.instruction.trim();
    if (!instruction) throw new Error("instruction is required");
    let outcome: SlideImageOutcome;
    if (typeof opts.card === "number") {
      const card = slide.cards[opts.card];
      if (!card) throw new Error("Card not found");
      if (!card.icon) {
        await mutateDeck(deckId, (d) => {
          const c = d.slides.find((x) => x.id === slideId)?.cards[opts.card!];
          if (c) c.icon = instruction.slice(0, 120);
        });
      }
      outcome = await generateCardImage(deckId, slideId, opts.card, { profile: style.profile, model, force: true, change: card.icon ? instruction : null, useCurrent: opts.mode !== "new" && Boolean(card.image?.file) });
    } else {
      if (!slide.image) throw new Error("This slide has no picture. Change the layout or add an image element first.");
      const current = slide.image.file && opts.mode !== "new" ? join(deckDir(deckId), slide.image.file) : null;
      outcome = await generateSlideImage(deckId, slideId, {
        profile: style.profile,
        model,
        force: true,
        useExemplars: settings.useExemplarsAsImageReferences,
        extraReferences: current ? [current] : [],
        referenceMode: "edit",
        change: instruction,
      });
    }
    await mutateDeck(deckId, (d) => {
      const s = d.slides.find((x) => x.id === slideId);
      if (!s) return;
      const at = new Date().toISOString();
      const label = typeof opts.card === "number" ? `card ${opts.card + 1} image` : "picture";
      s.comments = [...s.comments, { id: crypto.randomUUID().replace(/-/g, "").slice(0, 10), text: `${label}: ${instruction}`, status: "applied", createdAt: at, appliedAt: at, attachments: [], changes: outcome === "generated" || outcome === "cached" ? `new ${label} version` : `${label} not changed (${outcome})`, diff: null, kind: "instruction" }];
    });
    return outcome;
  }
}

export async function selectCardImage(deckId: string, slideId: string, index: number, file: string): Promise<Deck> {
  return mutateDeck(deckId, (d) => {
    const c = d.slides.find((x) => x.id === slideId)?.cards[index];
    if (!c?.image) throw new Error("Card has no image");
    if (!/^images\/[a-zA-Z0-9._-]+$/.test(file) || ![...(c.image.history ?? []), c.image.file].includes(file)) throw new Error("Image is not in this card's history");
    const previous = c.image.file;
    c.image = { ...c.image, status: "done", file, error: null, history: pushHistory((c.image.history ?? []).filter((h) => h !== file), previous) };
  });
}

function uploadExtension(name: string): string | null {
  const lower = extname(name).toLowerCase();
  return UPLOAD_TYPES[lower] ?? (lower === ".svg" ? ".svg" : null);
}

export async function useImageFileOnSlide(deckId: string, slideId: string, sourcePath: string): Promise<string> {
  const ext = uploadExtension(sourcePath);
  if (!ext) throw new Error("Image must be png, jpg, webp or svg");
  const bytes = cleanUploadBytes(new Uint8Array(await Bun.file(sourcePath).arrayBuffer()), ext);
  const rel = `images/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}${ext}`;
  await Bun.write(join(deckDir(deckId), rel), bytes);
  await mutateDeck(deckId, (d) => {
    const s = d.slides.find((x) => x.id === slideId);
    if (!s?.image) throw new Error("This slide has no image slot");
    s.image = { ...s.image, status: "uploaded", file: rel, error: null, model: null, history: pushHistory(s.image.history, s.image.file) };
  });
  emitDeckEvent(deckId, { type: "image", slideId, status: "uploaded", file: rel, error: null });
  return rel;
}

function cleanUploadBytes(bytes: Uint8Array, ext: string): Uint8Array {
  return ext === ".svg" ? new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(bytes))) : bytes;
}

export async function copyIntoImages(deckId: string, sourcePath: string): Promise<string> {
  const ext = UPLOAD_TYPES[extname(sourcePath).toLowerCase()] ?? (extname(sourcePath).toLowerCase() === ".svg" ? ".svg" : null);
  if (!ext) throw new Error("Image must be png, jpg, webp or svg");
  const bytes = cleanUploadBytes(new Uint8Array(await Bun.file(sourcePath).arrayBuffer()), ext);
  const rel = `images/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}${ext}`;
  await Bun.write(join(deckDir(deckId), rel), bytes);
  return rel;
}

export async function saveDeckImage(deckId: string, upload: { name: string; data: Blob }): Promise<string> {
  const ext = UPLOAD_TYPES[extname(upload.name).toLowerCase()] ?? (extname(upload.name).toLowerCase() === ".svg" ? ".svg" : null);
  if (!ext) throw new Error("Image must be png, jpg, webp or svg");
  await requireDeck(deckId);
  const bytes = cleanUploadBytes(new Uint8Array(await upload.data.arrayBuffer()), ext);
  const rel = `images/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}${ext}`;
  await Bun.write(join(deckDir(deckId), rel), bytes);
  return rel;
}

export async function saveAttachment(deckId: string, upload: { name: string; data: Blob }): Promise<string> {
  const ext = UPLOAD_TYPES[extname(upload.name).toLowerCase()];
  if (!ext) throw new Error("Attachments must be png, jpg or webp images");
  await requireDeck(deckId);
  const bytes = new Uint8Array(await upload.data.arrayBuffer());
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Attachment is larger than 15 MB");
  const rel = `attachments/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}${ext}`;
  await Bun.write(join(deckDir(deckId), rel), bytes);
  return rel;
}

export type ImageRunResult = { generated: number; cached: number; failed: number; skipped: number; cardsGenerated: number };

export async function generateDeckImages(deckId: string, opts: { slideIds?: string[]; force?: boolean; model?: string } = {}): Promise<ImageRunResult> {
  return runDeckJob(deckId, "images", () => generateImagesCore(deckId, opts));
}

export async function generateImagesCore(deckId: string, opts: { slideIds?: string[]; force?: boolean; model?: string } = {}): Promise<ImageRunResult> {
  {
    const deck = await requireDeck(deckId);
    const style = await getStyle(deck.styleId);
    if (!style?.profile) throw new Error("The deck's style has no profile");
    const profile = style.profile;
    const settings = getSettings();
    const model = opts.model || settings.imageModel;
    const ids = opts.slideIds?.length ? new Set(opts.slideIds) : null;
    const eligible = deck.slides.filter((s) => (ids ? ids.has(s.id) : !s.locked));
    const targets = eligible.filter((s) => needsImage(s, Boolean(opts.force)));
    const cardTargets = eligible.filter((s) => s.layout === "cards" && s.cards.some((c) => needsCardImage(c, Boolean(opts.force))));
    const cardCount = cardTargets.reduce((n, s) => n + s.cards.filter((c) => needsCardImage(c, Boolean(opts.force))).length, 0);
    const result: ImageRunResult = { generated: 0, cached: 0, failed: 0, skipped: deck.slides.filter((s) => s.image).length - targets.length, cardsGenerated: 0 };
    if (!targets.length && !cardTargets.length) return result;

    const previousStatus = deck.status;
    await mutateDeck(deckId, (d) => {
      d.status = "imaging";
      d.error = null;
      for (const s of d.slides) if (targets.some((t) => t.id === s.id) && s.image) s.image = { ...s.image, status: "pending", error: null };
    });

    let done = 0;
    const total = targets.length + cardCount;
    emitDeckEvent(deckId, { type: "progress", stage: "images", done, total });
    let outOfCredits = false;
    const count = (outcome: SlideImageOutcome) => {
      if (outcome === "credits") outOfCredits = true;
      if (outcome === "generated") result.generated++;
      else if (outcome === "cached") result.cached++;
      else if (outcome === "failed") result.failed++;
      emitDeckEvent(deckId, { type: "progress", stage: "images", done: ++done, total });
    };

    await runQueue(
      targets,
      settings.imageConcurrency,
      async (target) => {
        count(await generateSlideImage(deckId, target.id, { profile, model, force: Boolean(opts.force), useExemplars: settings.useExemplarsAsImageReferences }));
      },
      () => outOfCredits,
    );
    for (const slide of cardTargets) {
      if (outOfCredits) break;
      await generateCardImages(deckId, slide.id, {
        profile,
        model,
        force: Boolean(opts.force),
        concurrency: settings.imageConcurrency,
        onDone: (outcome) => {
          if (outcome === "generated") result.cardsGenerated++;
          count(outcome);
        },
        stopped: () => outOfCredits,
      });
    }

    await mutateDeck(deckId, (d) => {
      const busy = (st?: string) => st === "pending" || st === "generating";
      const pending = !outOfCredits && d.slides.some((s) => busy(s.image?.status) || s.cards.some((c) => busy(c.image?.status)));
      d.status = pending ? d.status : previousStatus === "outlined" || previousStatus === "draft" ? previousStatus : "ready";
      if (outOfCredits) {
        for (const s of d.slides) {
          if (s.image && (s.image.status === "pending" || s.image.status === "generating")) s.image = { ...s.image, status: "none", error: WAITING_FOR_CREDITS };
          for (const c of s.cards) if (c.image && (c.image.status === "pending" || c.image.status === "generating")) c.image = { ...c.image, status: "none", error: WAITING_FOR_CREDITS };
        }
      }
      d.error = outOfCredits ? WAITING_FOR_CREDITS : result.failed ? `${result.failed} image(s) failed` : null;
    });
    return result;
  }
}

const UPLOAD_TYPES: Record<string, string> = { ".png": ".png", ".jpg": ".jpg", ".jpeg": ".jpg", ".webp": ".webp" };

export async function uploadSlideImage(deckId: string, slideId: string, upload: { name: string; data: Blob }): Promise<Deck> {
  const ext = uploadExtension(upload.name);
  if (!ext) throw new Error("Image must be png, jpg, webp or svg");
  const bytes = cleanUploadBytes(new Uint8Array(await upload.data.arrayBuffer()), ext);
  const key = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  const rel = `images/${key}${ext}`;
  await Bun.write(join(deckDir(deckId), rel), bytes);
  const deck = await mutateDeck(deckId, (d) => {
    const s = d.slides.find((x) => x.id === slideId);
    if (!s) throw new Error("Slide not found");
    if (!s.image) throw new Error("This layout has no image slot. Change the layout first.");
    s.image = { ...s.image, status: "uploaded", file: rel, error: null, model: null, history: pushHistory(s.image.history, s.image.file) };
  });
  emitDeckEvent(deckId, { type: "image", slideId, status: "uploaded", file: rel, error: null });
  return deck;
}

export async function selectSlideImage(deckId: string, slideId: string, file: string | null): Promise<Deck> {
  return mutateDeck(deckId, (d) => {
    const s = d.slides.find((x) => x.id === slideId);
    if (!s?.image) throw new Error("Slide has no image");
    if (file === null) {
      s.image = { ...s.image, status: "none", file: null, history: pushHistory(s.image.history, s.image.file) };
      return;
    }
    if (!/^images\/[a-zA-Z0-9._-]+$/.test(file)) throw new Error("Invalid image file");
    const known = [...s.image.history, s.image.file, d.imageReferenceFile].includes(file);
    if (!known) throw new Error("Image is not in this slide's history");
    s.image = { ...s.image, status: "done", file, error: null, history: pushHistory(s.image.history.filter((h) => h !== file), s.image.file) };
  });
}
