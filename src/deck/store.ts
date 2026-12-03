import { basename, extname, join, normalize, sep } from "node:path";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { currentContext } from "../workspace/context.ts";
import { config } from "../config.ts";
import { HttpError } from "../http.ts";
import { getStyle } from "../store.ts";
import { assertStyleAccess } from "../workspace/access.ts";
import { extractSource, SOURCE_EXTENSIONS, sourceKind, type SourceKind, type SourceText } from "../sources/index.ts";
import { DECK_LANGUAGES, type Deck, type DeckLanguage, type Slide, type SlideComment } from "./types.ts";
import { blankSlideFor, normalizeDeck, normalizeSlide, normalizeStoredDeck } from "./schema.ts";
import { int, oneOf } from "../util/coerce.ts";

export type DeckEvent =
  | { type: "status"; status: Deck["status"]; error: string | null }
  | { type: "progress"; stage: "outline" | "write" | "images" | "summarize" | "comments" | "deck"; done: number; total: number; message?: string }
  | { type: "slide"; slideId: string }
  | { type: "image"; slideId: string; status: string; file: string | null; error: string | null }
  | { type: "deck"; updatedAt: string }
  | { type: "agent"; entry: { role: string; text: string; at: string; tool?: string; attachments?: string[] } };

export type DeckInput = {
  title: string;
  styleId: string;
  language?: string;
  aspect?: string;
  slideCount?: number | string;
  audience?: string;
  goal?: string;
  instructions?: string;
  text?: string;
  sourcePath?: string;
};

export type DeckUpload = { name: string; data: Blob | Uint8Array | ArrayBuffer } | { name: string; path: string };

const decksRoot = join(config.dataDir, "decks");
const running = new Map<string, string>();
const locks = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<(e: DeckEvent) => void>>();

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "deck"
  );
}

function safeFileName(name: string): string {
  const ext = extname(name).toLowerCase();
  const stem = basename(name, extname(name)).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80) || "file";
  return `${stem}${ext}`;
}

export function deckDir(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid deck id");
  return join(decksRoot, id);
}

async function writeJsonAtomic(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await Bun.write(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, path);
}

async function readJson<T>(path: string): Promise<T | null> {
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  try {
    return (await f.json()) as T;
  } catch {
    return null;
  }
}

export function onDeckEvent(id: string, fn: (e: DeckEvent) => void): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) listeners.delete(id);
  };
}

export function emitDeckEvent(id: string, event: DeckEvent) {
  for (const fn of listeners.get(id) ?? []) {
    try {
      fn(event);
    } catch {}
  }
}

export function withDeckLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(id, next);
  next.finally(() => {
    if (locks.get(id) === next) locks.delete(id);
  }).catch(() => {});
  return next;
}

export async function getDeck(id: string): Promise<Deck | null> {
  const raw = await readJson<unknown>(join(deckDir(id), "deck.json"));
  return raw ? normalizeStoredDeck(raw) : null;
}

export async function requireDeck(id: string): Promise<Deck> {
  const deck = await getDeck(id);
  if (!deck) throw new Error("Deck not found");
  return deck;
}

async function writeDeck(deck: Deck): Promise<Deck> {
  deck.updatedAt = new Date().toISOString();
  await writeJsonAtomic(join(deckDir(deck.id), "deck.json"), deck);
  emitDeckEvent(deck.id, { type: "deck", updatedAt: deck.updatedAt });
  return deck;
}

async function enforceSlideLimit(before: number, after: number) {
  if (after <= before || !currentContext()) return;
  const { config } = await import("../config.ts");
  if (after > config.maxSlidesPerDeck) throw new HttpError(400, `Decks can have up to ${config.maxSlidesPerDeck} slides (MAX_SLIDES_PER_DECK)`, { code: "slide_limit" });
}

export function mutateDeck(id: string, fn: (deck: Deck) => void | Promise<void>): Promise<Deck> {
  return withDeckLock(id, async () => {
    const deck = await requireDeck(id);
    const before = deck.status;
    const slidesBefore = deck.slides.length;
    await fn(deck);
    await enforceSlideLimit(slidesBefore, deck.slides.length);
    const saved = await writeDeck(deck);
    if (saved.status !== before) emitDeckEvent(id, { type: "status", status: saved.status, error: saved.error });
    return saved;
  });
}

export async function listDecks(): Promise<Deck[]> {
  let ids: string[] = [];
  try {
    ids = await readdir(decksRoot);
  } catch {
    return [];
  }
  const decks: Deck[] = [];
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const d = await getDeck(id).catch(() => null);
    if (d) decks.push(d);
  }
  return decks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function readSourceTexts(id: string): Promise<SourceText[]> {
  return (await readJson<SourceText[]>(join(deckDir(id), "sources", "extracted.json"))) ?? [];
}

export async function createDeck(input: DeckInput, uploads: DeckUpload[]): Promise<Deck> {
  const title = (input.title ?? "").trim();
  if (!title) throw new Error("title is required");
  if (input.styleId) await assertStyleAccess(input.styleId);
  const style = input.styleId ? await getStyle(input.styleId) : null;
  if (!style) throw new Error("Style not found");
  if (!style.profile) throw new Error("This style has no profile yet. Wait for analysis to finish.");
  for (const u of uploads) {
    if (!sourceKind(u.name)) throw new Error(`Unsupported source file: ${u.name}. Use ${SOURCE_EXTENSIONS.join(", ")}`);
  }

  const id = `${slug(title)}-${crypto.randomUUID().slice(0, 6)}`;
  const dir = deckDir(id);
  const sourcesDir = join(dir, "sources");
  await mkdir(sourcesDir, { recursive: true });
  await mkdir(join(dir, "images"), { recursive: true });

  const texts: SourceText[] = [];
  try {
    const used = new Set<string>();
    const store = async (name: string, write: (target: string) => Promise<unknown>, kind?: SourceKind) => {
      let fileName = safeFileName(name);
      while (used.has(fileName)) fileName = `${basename(fileName, extname(fileName))}_${used.size}${extname(fileName)}`;
      used.add(fileName);
      const target = join(sourcesDir, fileName);
      await write(target);
      texts.push(await extractSource(target, fileName, kind));
    };
    for (const u of uploads) {
      await store(u.name, (target) => ("path" in u ? Bun.write(target, Bun.file(u.path)) : Bun.write(target, u.data)));
    }
    if (input.sourcePath?.trim()) {
      const path = input.sourcePath.trim();
      const file = Bun.file(path);
      if (!(await file.exists())) throw new Error(`Meeting Notes file not found: ${path}`);
      if (!/\.(md|markdown|txt)$/i.test(path)) throw new Error("Meeting Notes path must point to a .md or .txt summary");
      await store(basename(path), (target) => Bun.write(target, file), "meeting-notes");
    }
    if (input.text?.trim()) await store("pasted.txt", (target) => Bun.write(target, input.text!), "pasted");
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
  await writeJsonAtomic(join(sourcesDir, "extracted.json"), texts);

  const now = new Date().toISOString();
  const deck: Deck = {
    id,
    title,
    styleId: style.meta.id,
    language: oneOf(input.language, DECK_LANGUAGES, defaultLanguage(style.profile.tone.languages)),
    aspect: oneOf(input.aspect, ["16:9", "4:3"] as const, style.profile.aspect === "4:3" ? "4:3" : "16:9"),
    audience: (input.audience ?? "").trim(),
    goal: (input.goal ?? "").trim(),
    instructions: (input.instructions ?? "").trim(),
    slideCount: int(input.slideCount, 1, 60, 10),
    status: "draft",
    error: null,
    issues: [],
    sources: texts.map((t) => ({ file: t.file, kind: t.kind, chars: t.text.length })),
    outline: [],
    slides: [],
    imageReferenceFile: null,
    comments: [],
    usage: { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 },
    createdAt: now,
    updatedAt: now,
  };
  await writeJsonAtomic(join(dir, "deck.json"), deck);
  return deck;
}

function defaultLanguage(languages: string[]): DeckLanguage {
  const l = languages.map((x) => x.toLowerCase());
  const km = l.some((x) => x.startsWith("km") || x.startsWith("khmer"));
  const en = l.some((x) => x.startsWith("en"));
  const fr = l.some((x) => x.startsWith("fr"));
  if (km && en) return "km+en";
  if (km) return "km";
  if (fr && en) return "fr+en";
  if (fr) return "fr";
  return "en";
}

function mergeServerImageState(next: Slide, prev: Slide | undefined) {
  if (!prev) return;
  next.cards = next.cards.map((card, i) => {
    const old = prev.cards[i];
    return old && old.icon === card.icon ? { ...card, image: old.image ?? null } : card.image?.file ? card : { ...card, image: null };
  });
  if (!prev.image || !next.image) return;
  next.image = {
    ...next.image,
    status: prev.image.status,
    file: prev.image.file,
    error: prev.image.error,
    model: prev.image.model,
    seed: prev.image.seed,
    history: prev.image.history,
  };
}

export function keepServerComments(client: SlideComment[], server: SlideComment[], deleted: Set<string>): SlideComment[] {
  const clientIds = new Set(client.map((c) => c.id));
  const merged = [...client];
  for (const s of server) if (!clientIds.has(s.id) && !deleted.has(s.id)) merged.push(s);
  return merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function saveDeck(id: string, raw: unknown): Promise<{ deck: Deck; issues: string[] }> {
  const issues: string[] = [];
  const deletedRaw = raw && typeof raw === "object" ? (raw as Record<string, unknown>).deletedCommentIds : null;
  const deleted = new Set(Array.isArray(deletedRaw) ? deletedRaw.filter((x): x is string => typeof x === "string") : []);
  const deck = await mutateDeck(id, (current) => {
    const next = normalizeDeck(raw, current, { maxBullets: 20, maxWordsPerBullet: 200 }, issues);
    const prevById = new Map(current.slides.map((s) => [s.id, s]));
    for (const s of next.slides) {
      const prev = prevById.get(s.id);
      mergeServerImageState(s, prev);
      if (prev) s.comments = keepServerComments(s.comments, prev.comments, deleted);
    }
    const comments = keepServerComments(next.comments, current.comments, deleted);
    Object.assign(current, next, {
      id: current.id,
      styleId: current.styleId,
      status: current.status,
      error: current.error,
      issues: current.issues,
      sources: current.sources,
      usage: current.usage,
      createdAt: current.createdAt,
      comments,
    });
  });
  return { deck, issues };
}

export async function restyleDeck(id: string, styleId: string, opts: { fixDensity?: boolean; aspect?: "16:9" | "4:3"; insideJob?: boolean } = {}): Promise<{ deck: Deck; issues: string[] }> {
  if (running.has(id) && !opts.insideJob) throw new Error("Deck is busy");
  await assertStyleAccess(styleId);
  const style = await getStyle(styleId);
  if (!style?.profile) throw new Error("Style not found or not analyzed yet");
  const profile = style.profile;
  const issues: string[] = [];
  const deck = await mutateDeck(id, (d) => {
    d.styleId = style.meta.id;
    if (opts.aspect) d.aspect = opts.aspect;
    const rules = opts.fixDensity
      ? { aspect: d.aspect, maxBullets: profile.density.maxBullets, maxWordsPerBullet: profile.density.maxWordsPerBullet, keepImageState: true }
      : { aspect: d.aspect, maxBullets: 20, maxWordsPerBullet: 200, keepImageState: true };
    d.slides = d.slides.map((s, i) => {
      const next = normalizeSlide({ ...s, fit: undefined }, rules, issues, i);
      if (next.image && s.image) next.image = { ...s.image, slot: next.image.slot, aspect: next.image.aspect };
      return next;
    });
  });
  return { deck, issues };
}

export async function deleteDeck(id: string) {
  if (running.has(id)) throw new Error("Deck is being processed");
  await rm(deckDir(id), { recursive: true, force: true });
}

export function resolveDeckFile(id: string, rel: string): string | null {
  const dir = deckDir(id);
  const full = normalize(join(dir, rel));
  if (!full.startsWith(dir + sep)) return null;
  if (!/^(images|exports|sources|attachments)[\\/]/.test(rel)) return null;
  return full;
}

export function deckJob(id: string): string | null {
  return running.get(id) ?? null;
}

export function releaseDeckJob(id: string) {
  running.delete(id);
}

export async function runDeckJob<T>(id: string, name: string, fn: () => Promise<T>): Promise<T> {
  if (running.has(id)) throw new Error(`Deck is busy (${running.get(id)})`);
  running.set(id, name);
  try {
    return await fn();
  } finally {
    running.delete(id);
  }
}

export function startDeckJob(id: string, name: string, fn: () => Promise<unknown>) {
  if (running.has(id)) throw new Error(`Deck is busy (${running.get(id)})`);
  const job = fn();
  if (!running.has(id)) throw new Error(`Job ${name} did not start`);
  job.catch((e) => console.error(`[deck ${id}] ${name} failed: ${(e as Error).message}`));
}

export async function seedStarterSlide(id: string): Promise<Deck> {
  return mutateDeck(id, (d) => {
    if (d.slides.length) return;
    const starter = blankSlideFor("title", d.aspect);
    starter.title = d.title;
    d.slides = [starter];
    d.outline = [{ id: starter.id, layout: starter.layout, title: starter.title, keyPoints: [], needsImage: Boolean(starter.image) }];
    d.status = "written";
  });
}

export async function addDeckSources(id: string, uploads: DeckUpload[], pastedText?: string): Promise<Deck> {
  const deck = await requireDeck(id);
  for (const u of uploads) {
    if (!sourceKind(u.name)) throw new Error(`Unsupported source file: ${u.name}. Use ${SOURCE_EXTENSIONS.join(", ")}`);
  }
  const sourcesDir = join(deckDir(id), "sources");
  await mkdir(sourcesDir, { recursive: true });
  const texts = await readSourceTexts(id);
  const used = new Set(texts.map((t) => t.file));
  const uniqueName = (name: string) => {
    let candidate = safeFileName(name);
    for (let n = 2; used.has(candidate); n++) candidate = `${basename(safeFileName(name), extname(name))}_${n}${extname(name).toLowerCase()}`;
    used.add(candidate);
    return candidate;
  };
  const added: SourceText[] = [];
  for (const u of uploads) {
    const fileName = uniqueName(u.name);
    const target = join(sourcesDir, fileName);
    await ("path" in u ? Bun.write(target, Bun.file(u.path)) : Bun.write(target, u.data));
    added.push(await extractSource(target, fileName));
  }
  if (pastedText?.trim()) {
    const fileName = uniqueName("pasted.txt");
    const target = join(sourcesDir, fileName);
    await Bun.write(target, pastedText);
    added.push(await extractSource(target, fileName, "pasted"));
  }
  if (!added.length) throw new Error("Add at least one file or some text");
  await writeJsonAtomic(join(sourcesDir, "extracted.json"), [...texts, ...added]);
  return mutateDeck(id, (d) => {
    d.sources = [...texts, ...added].map((t) => ({ file: t.file, kind: t.kind, chars: t.text.length }));
  });
}

export async function removeDeckSource(id: string, file: string): Promise<Deck> {
  const texts = await readSourceTexts(id);
  if (!texts.some((t) => t.file === file)) throw new Error("Source not found");
  const remaining = texts.filter((t) => t.file !== file);
  const sourcesDir = join(deckDir(id), "sources");
  await writeJsonAtomic(join(sourcesDir, "extracted.json"), remaining);
  await rm(join(sourcesDir, basename(file)), { force: true });
  return mutateDeck(id, (d) => {
    d.sources = remaining.map((t) => ({ file: t.file, kind: t.kind, chars: t.text.length }));
  });
}
