<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { CommentStatus, DesignBox, DesignColor, FontKey, FreeElement, LogoCorner, OutlineItem, Slide, SlideDesign } from "@server/deck/types.ts";
import { boxes as computeBoxes } from "@shared/geometry.ts";
import { LAYOUT_IDS, type LayoutId, type StyleMeta } from "@server/types.ts";
import { imageAspectForSlot, LAYOUT_CONTRACT } from "@shared/contract.ts";
import { api, deckFileUrl } from "@/api.ts";
import { waitForJob } from "@/jobs.ts";
import CommentComposer from "@/components/CommentComposer.vue";
import ContentPanel from "@/components/ContentPanel.vue";
import ImageVersions from "@/components/ImageVersions.vue";
import AssistantPanel from "@/components/AssistantPanel.vue";
import type { AgentEntry } from "@/useDeck.ts";
import Modal from "@/components/Modal.vue";
import SlideCanvas from "@/slides/SlideCanvas.vue";
import type { SlidePatch } from "@/slides/context.ts";
import Icon from "@/components/Icon.vue";
import { describeProgress, useDeckSource, type DeckWithJob } from "@/useDeck.ts";

const props = defineProps<{ id: string }>();

type Tab = "content" | "comments" | "layout" | "image" | "ai" | "notes";

const TABS: Tab[] = ["content", "comments", "layout", "image", "ai", "notes"];

const deck = ref<DeckWithJob | null>(null);
const savedJson = ref("");
const saving = ref(false);
const saveError = ref("");
const actionError = ref("");
const current = ref(0);
const tab = ref<Tab>("content");
const undoStack = ref<string[]>([]);
const redoStack = ref<string[]>([]);
const overflow = ref<Record<string, string[]>>({});
const instruction = ref("");
const aiBusy = ref(false);
const layoutWithAi = ref(true);
const presenting = ref(false);
const presentIndex = ref(0);
const dragFrom = ref<number | null>(null);
const exporting = ref<"" | "pptx" | "pdf">("");
const commentDraft = ref("");
const showDeckComments = ref(false);
const route = useRoute();
const router = useRouter();
const assistantOpenKey = `assistant-open:${props.id}`;
const readAssistantOpen = () => {
  try {
    return localStorage.getItem(assistantOpenKey) === "1";
  } catch {
    return false;
  }
};
const showAssistant = ref(route.query.assistant === "1" || readAssistantOpen());
watch(showAssistant, (open) => {
  try {
    if (open) localStorage.setItem(assistantOpenKey, "1");
    else localStorage.removeItem(assistantOpenKey);
  } catch {}
});
watch(
  () => deck.value?.running,
  (running) => {
    if (running === "agent") showAssistant.value = true;
  },
  { immediate: true },
);
const agentEntries = ref<AgentEntry[]>([]);
const supervisorModel = ref<string | null>(null);
const selected = ref<string | null>(null);
const editingName = ref<string | null>(null);
const deckBusy = ref(false);
const commentFiles = ref<{ file: File; url: string }[]>([]);
const uploadingAttachments = ref(false);
const showRestyle = ref(false);
const restyleId = ref("");
const fixDensity = ref(false);
const styleOptions = ref<StyleMeta[]>([]);
const showNotes = ref(false);
const presentStarted = ref(0);
const now = ref(Date.now());
let saveTimer: number | undefined;
let clock: number | undefined;
const deletedComments = new Set<string>();
const serverCommentState = new Map<string, string>();

function commentKey(c: { status: string; appliedAt: string | null; changes: string | null; diff: string | null }) {
  return `${c.status}|${c.appliedAt ?? ""}|${c.changes ?? ""}|${c.diff ?? ""}`;
}

function mergeComments<T extends { id: string; status: string; appliedAt: string | null; changes: string | null; diff: string | null }>(local: T[], server: T[]): T[] {
  const serverById = new Map(server.map((c) => [c.id, c]));
  const out = local
    .filter((c) => serverById.has(c.id) || !serverCommentState.has(c.id))
    .map((c) => {
      const s = serverById.get(c.id);
      if (!s) return c;
      const known = serverCommentState.get(c.id);
      return known !== undefined && known !== commentKey(s) ? { ...c, status: s.status, appliedAt: s.appliedAt, changes: s.changes, diff: s.diff } : c;
    });
  const ids = new Set(out.map((c) => c.id));
  for (const s of server) if (!ids.has(s.id) && !deletedComments.has(s.id)) out.push(s);
  return out;
}

function rememberServerComments(d: DeckWithJob) {
  serverCommentState.clear();
  for (const c of d.comments) serverCommentState.set(c.id, commentKey(c));
  for (const s of d.slides) for (const c of s.comments) serverCommentState.set(c.id, commentKey(c));
}

const SERVER_IMAGE_KEYS = ["status", "file", "error", "model", "seed", "history"] as const;

function editableJson(d: DeckWithJob): string {
  return JSON.stringify({
    title: d.title,
    imageReferenceFile: d.imageReferenceFile,
    comments: d.comments,
    slides: d.slides.map((s) => ({ ...s, cards: s.cards.map((c) => ({ heading: c.heading, text: c.text, icon: c.icon })), image: s.image ? { prompt: s.image.prompt, slot: s.image.slot, aspect: s.image.aspect } : null })),
  });
}

function mergeServerState(local: DeckWithJob, server: DeckWithJob) {
  local.status = server.status;
  local.running = server.running;
  local.error = server.error;
  local.issues = server.issues;
  local.usage = server.usage;
  local.updatedAt = server.updatedAt;
  local.outline = server.outline;
  local.comments = mergeComments(local.comments, server.comments);
  const byId = new Map(server.slides.map((s) => [s.id, s]));
  for (const s of local.slides) {
    const remoteSlide = byId.get(s.id);
    const remote = remoteSlide?.image;
    if (s.image && remote) for (const k of SERVER_IMAGE_KEYS) (s.image as Record<string, unknown>)[k] = remote[k];
    if (remoteSlide) s.comments = mergeComments(s.comments, remoteSlide.comments);
    if (remoteSlide) s.cards = s.cards.map((c, i) => (remoteSlide.cards[i] && remoteSlide.cards[i]!.icon === c.icon ? { ...c, image: remoteSlide.cards[i]!.image ?? null } : c));
  }
}

const source = useDeckSource(
  () => props.id,
  (server) => {
    if (!deck.value || !dirty.value || server.running === "write") {
      deck.value = server;
      savedJson.value = editableJson(server);
    } else {
      mergeServerState(deck.value, server);
    }
    rememberServerComments(server);
    if (current.value >= (deck.value?.slides.length ?? 0)) current.value = Math.max(0, (deck.value?.slides.length ?? 1) - 1);
  },
  (entry) => {
    agentEntries.value = [...agentEntries.value, entry];
  },
);

const profile = computed(() => source.style.value?.profile ?? null);
const slides = computed(() => deck.value?.slides ?? []);
const slide = computed(() => slides.value[current.value] ?? null);
const dirty = computed(() => Boolean(deck.value) && editableJson(deck.value!) !== savedJson.value);
const writing = computed(() => ["write", "comments", "deck-comments", "agent"].includes(deck.value?.running ?? "") || deck.value?.status === "writing");
const busyLabel = computed(() => describeProgress(source.progress.value, deck.value?.running ?? null));
const workerStalled = computed(() => Boolean(deck.value?.running) && source.workerAlive.value === false);
const canEdit = computed(() => !writing.value && !presenting.value);
const missingImages = computed(
  () =>
    slides.value.filter((s) => s.image && s.image.prompt && !(s.image.file && (s.image.status === "done" || s.image.status === "uploaded"))).length +
    slides.value.reduce((n, s) => n + (s.layout === "cards" ? s.cards.filter((c) => c.icon && !c.image?.file).length : 0), 0),
);
const cardIcons = computed(() => (slide.value?.layout === "cards" ? slide.value.cards.map((c, i) => ({ c, i })).filter(({ c }) => c.icon || c.image?.file) : []));

async function reviseImageOf(text: string, card: number | null) {
  if (!slide.value) return;
  await runAction(() => api.post(`/decks/${props.id}/slides/${slide.value!.id}/image/revise`, { instruction: text, card }));
  source.markRunning();
  await source.reload();
}

async function selectCardVersion(card: number, file: string) {
  if (!slide.value) return;
  await runAction(() => api.post(`/decks/${props.id}/slides/${slide.value!.id}/image`, { card, file }));
  await source.reload();
}

const selectedCardIndex = computed(() => (selected.value && /^card\d+$/.test(selected.value) ? Number(selected.value.slice(4)) : null));

async function generateCardIcons(force: boolean) {
  if (!slide.value) return;
  await runAction(() => api.post(`/decks/${props.id}/images`, { slideIds: [slide.value!.id], force }));
  source.markRunning();
  await source.reload();
}
const openCommentsOf = (s: Slide) => s.comments.filter((c) => c.status === "open");
const slideOpenComments = computed(() => (slide.value ? openCommentsOf(slide.value) : []));
const slideClosedComments = computed(() => (slide.value ? slide.value.comments.filter((c) => c.status !== "open").slice().reverse() : []));
const deckOpenComments = computed(() => slides.value.reduce((n, s) => n + (s.locked ? 0 : openCommentsOf(s).length), 0));
const styleLayouts = computed(() => new Set<LayoutId>(["title", "section", "closing", ...(profile.value?.layouts.map((l) => l.id) ?? [])]));
const imageHistory = computed(() => {
  const img = slide.value?.image;
  if (!img) return [];
  return [img.file, ...img.history].filter((f): f is string => Boolean(f)).filter((f, i, all) => all.indexOf(f) === i);
});

function snapshot(): string {
  return JSON.stringify({ title: deck.value!.title, slides: deck.value!.slides });
}

function edit(mutator: (d: DeckWithJob) => void) {
  if (!deck.value || !canEdit.value) return;
  undoStack.value.push(snapshot());
  if (undoStack.value.length > 50) undoStack.value.shift();
  redoStack.value = [];
  mutator(deck.value);
}

function restore(json: string) {
  if (!deck.value) return;
  const state = JSON.parse(json) as { title: string; slides: Slide[] };
  const liveImages = new Map(deck.value.slides.map((s) => [s.id, s.image]));
  deck.value.title = state.title;
  deck.value.slides = state.slides.map((s) => {
    const live = liveImages.get(s.id);
    if (s.image && live) for (const k of SERVER_IMAGE_KEYS) (s.image as Record<string, unknown>)[k] = live[k];
    return s;
  });
  current.value = Math.min(current.value, deck.value.slides.length - 1);
}

function undo() {
  const prev = undoStack.value.pop();
  if (!prev) return;
  redoStack.value.push(snapshot());
  restore(prev);
}

function redo() {
  const next = redoStack.value.pop();
  if (!next) return;
  undoStack.value.push(snapshot());
  restore(next);
}

function syncOutline(d: DeckWithJob) {
  const existing = new Map(d.outline.map((o) => [o.id, o]));
  d.outline = d.slides.map<OutlineItem>((s) => {
    const o = existing.get(s.id);
    return o ? { ...o, layout: s.layout, title: o.title || s.title } : { id: s.id, layout: s.layout, title: s.title, keyPoints: s.bullets.slice(0, 5), needsImage: Boolean(s.image) };
  });
}

async function save() {
  if (!deck.value || !dirty.value || writing.value) return;
  window.clearTimeout(saveTimer);
  saving.value = true;
  saveError.value = "";
  const sentJson = editableJson(deck.value);
  try {
    const res = await api.put<{ deck: DeckWithJob; issues: string[] }>(`/decks/${props.id}`, {
      title: deck.value.title,
      imageReferenceFile: deck.value.imageReferenceFile,
      comments: deck.value.comments,
      slides: deck.value.slides,
      outline: deck.value.outline,
      deletedCommentIds: [...deletedComments],
    });
    deletedComments.clear();
    savedJson.value = sentJson;
    mergeServerState(deck.value, res.deck);
    rememberServerComments(res.deck);
  } catch (e) {
    saveError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

watch(
  () => (deck.value ? editableJson(deck.value) : ""),
  () => {
    if (!dirty.value) return;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 800);
  },
);

function updateSlide(index: number, patch: SlidePatch) {
  edit((d) => {
    const s = d.slides[index];
    if (!s) return;
    Object.assign(s, patch);
    if (patch.title !== undefined || patch.bullets !== undefined || patch.body !== undefined) s.fit = undefined;
  });
}

function onFit(index: number, fit: Record<string, number>, over: string[]) {
  const s = deck.value?.slides[index];
  if (!s || !canEdit.value) return;
  overflow.value = { ...overflow.value, [s.id]: over };
  if (JSON.stringify(s.fit ?? {}) !== JSON.stringify(fit)) s.fit = Object.keys(fit).length ? fit : undefined;
  const sorted = [...over].sort();
  if (JSON.stringify([...(s.overflow ?? [])].sort()) !== JSON.stringify(sorted)) s.overflow = sorted.length ? sorted : undefined;
}

function newId() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}

function addSlide() {
  edit((d) => {
    const s: Slide = {
      id: newId(),
      layout: "bullets",
      title: "",
      subtitle: null,
      kicker: null,
      bullets: [""],
      body: null,
      columns: [],
      cards: [],
      number: null,
      quote: null,
      chart: null,
      table: null,
      timeline: [],
      image: null,
      notes: "",
      locked: false,
      comments: [],
    };
    d.slides.splice(current.value + 1, 0, s);
    syncOutline(d);
  });
  current.value++;
}

function duplicate(i: number) {
  edit((d) => {
    const copy = structuredClone(JSON.parse(JSON.stringify(d.slides[i]))) as Slide;
    copy.id = newId();
    copy.locked = false;
    copy.comments = [];
    d.slides.splice(i + 1, 0, copy);
    syncOutline(d);
  });
  current.value = i + 1;
}

function remove(i: number) {
  if (slides.value.length <= 1) return;
  edit((d) => {
    d.slides.splice(i, 1);
    syncOutline(d);
  });
  current.value = Math.min(current.value, slides.value.length - 1);
}

function toggleLock(i: number) {
  edit((d) => {
    d.slides[i]!.locked = !d.slides[i]!.locked;
  });
}

function onDrop(to: number) {
  const from = dragFrom.value;
  dragFrom.value = null;
  if (from === null || from === to) return;
  edit((d) => {
    const [s] = d.slides.splice(from, 1);
    d.slides.splice(to, 0, s!);
    syncOutline(d);
  });
  current.value = to;
}

async function runAction<T>(fn: () => Promise<T>): Promise<T | null> {
  actionError.value = "";
  try {
    await save();
    return await fn();
  } catch (e) {
    actionError.value = (e as Error).message;
    return null;
  }
}

function replaceSlide(next: Slide) {
  if (!deck.value) return;
  undoStack.value.push(snapshot());
  redoStack.value = [];
  const i = deck.value.slides.findIndex((s) => s.id === next.id);
  if (i >= 0) deck.value.slides[i] = next;
  savedJson.value = editableJson(deck.value);
}

async function regenerate() {
  if (!slide.value) return;
  aiBusy.value = true;
  const res = await runAction(() => api.post<{ slide: Slide }>(`/decks/${props.id}/slides/${slide.value!.id}/regenerate`, { instruction: instruction.value }));
  aiBusy.value = false;
  if (res) {
    replaceSlide(res.slide);
    instruction.value = "";
  }
}

function onCommentFiles(e: Event) {
  const files = Array.from((e.target as HTMLInputElement).files ?? []).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name));
  (e.target as HTMLInputElement).value = "";
  commentFiles.value = [...commentFiles.value, ...files.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, 6);
}

function onCommentPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  commentFiles.value = [
    ...commentFiles.value,
    ...files.map((f, i) => {
      const file = new File([f], f.name && f.name !== "image.png" ? f.name : `pasted-${Date.now()}-${i}.png`, { type: f.type });
      return { file, url: URL.createObjectURL(file) };
    }),
  ].slice(0, 6);
}

function removeCommentFile(i: number) {
  URL.revokeObjectURL(commentFiles.value[i]!.url);
  commentFiles.value = commentFiles.value.filter((_, n) => n !== i);
}

async function addComment(applyNow: boolean) {
  const text = commentDraft.value.trim();
  if ((!text && !commentFiles.value.length) || !slide.value) return;
  let attachments: string[] = [];
  if (commentFiles.value.length) {
    uploadingAttachments.value = true;
    try {
      const form = new FormData();
      for (const f of commentFiles.value) form.append("files", f.file, f.file.name);
      attachments = (await api.post<{ files: string[] }>(`/decks/${props.id}/attachments`, form)).files;
    } catch (e) {
      actionError.value = (e as Error).message;
      return;
    } finally {
      uploadingAttachments.value = false;
    }
  }
  const id = newId();
  edit((d) => {
    d.slides[current.value]!.comments.push({ id, text, status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments, changes: null, diff: null, kind: "comment" });
  });
  commentDraft.value = "";
  for (const f of commentFiles.value) URL.revokeObjectURL(f.url);
  commentFiles.value = [];
  if (applyNow) applyComments([id]);
}

function setCommentStatus(id: string, status: CommentStatus) {
  edit((d) => {
    const s = d.slides[current.value];
    if (s) s.comments = s.comments.map((c) => (c.id === id ? { ...c, status, appliedAt: status === "open" ? null : c.appliedAt } : c));
  });
}

function editComment(id: string, text: string) {
  const value = text.trim();
  edit((d) => {
    const s = d.slides[current.value];
    if (!s) return;
    s.comments = s.comments.map((c) => (c.id === id ? { ...c, text: value } : c)).filter((c) => c.text || c.attachments.length || !deletedComments.add(c.id));
  });
}

function deleteComment(id: string) {
  deletedComments.add(id);
  edit((d) => {
    const s = d.slides[current.value];
    if (s) s.comments = s.comments.filter((c) => c.id !== id);
  });
}

async function applyComments(commentIds?: string[]) {
  if (!slide.value) return;
  aiBusy.value = true;
  const res = await runAction(() => api.post<{ slide: Slide }>(`/decks/${props.id}/slides/${slide.value!.id}/comments/apply`, { commentIds }));
  aiBusy.value = false;
  if (res) replaceSlide(res.slide);
}

const deckOpen = computed(() => (deck.value?.comments ?? []).filter((c) => c.status === "open"));
const deckClosed = computed(() => (deck.value?.comments ?? []).filter((c) => c.status !== "open").slice().reverse());

async function uploadAttachments(files: File[]): Promise<string[] | null> {
  if (!files.length) return [];
  try {
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    return (await api.post<{ files: string[] }>(`/decks/${props.id}/attachments`, form)).files;
  } catch (e) {
    actionError.value = (e as Error).message;
    return null;
  }
}

async function addDeckComment(payload: { text: string; files: File[]; apply: boolean }) {
  if (!deck.value) return;
  deckBusy.value = true;
  const attachments = await uploadAttachments(payload.files);
  deckBusy.value = false;
  if (attachments === null) return;
  const id = newId();
  deck.value.comments.push({ id, text: payload.text, status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments, changes: null, diff: null, kind: "comment" });
  if (payload.apply) await applyWholeDeck([id]);
  else await save();
}

function setDeckCommentStatus(id: string, status: CommentStatus) {
  if (!deck.value) return;
  deck.value.comments = deck.value.comments.map((c) => (c.id === id ? { ...c, status, appliedAt: status === "open" ? null : c.appliedAt } : c));
}

function editDeckComment(id: string, text: string) {
  if (!deck.value) return;
  const value = text.trim();
  deck.value.comments = deck.value.comments.map((c) => (c.id === id ? { ...c, text: value } : c)).filter((c) => c.text || c.attachments.length || !deletedComments.add(c.id));
}

function deleteDeckComment(id: string) {
  deletedComments.add(id);
  if (deck.value) deck.value.comments = deck.value.comments.filter((c) => c.id !== id);
}

async function applyWholeDeck(commentIds?: string[]) {
  await runAction(() => api.post(`/decks/${props.id}/deck-comments/apply`, { commentIds }));
  undoStack.value = [];
  redoStack.value = [];
  source.markRunning();
  await source.reload();
}

async function applyAllDeckComments() {
  await runAction(() => api.post(`/decks/${props.id}/comments/apply`, {}));
  source.markRunning();
  await source.reload();
}

const DESIGN_COLOR_OPTIONS: DesignColor[] = ["primary", "secondary", "accent", "text", "mutedText", "white", "black"];
const designColorHex = (c: DesignColor) => (c === "white" ? "#FFFFFF" : c === "black" ? "#111111" : (profile.value?.palette[c] ?? "#000000"));
const currentDesign = computed<SlideDesign>(() => ({ textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false, background: null, decorColor: null, hideDecor: false, ...(slide.value?.design ?? {}) }));
const hasFullImage = computed(() => Boolean(slide.value && LAYOUT_CONTRACT[slide.value.layout].imageSlot === "full-bg" && slide.value.image));

function setDesign(patch: Partial<SlideDesign>) {
  edit((d) => {
    const s = d.slides[current.value];
    if (!s) return;
    const next = { ...currentDesign.value, ...patch };
    const isDefault =
      !next.textPosition && !next.textAlign && !next.overlay && !next.titleColor && !next.textColor && !next.logo && !next.hideStyleLogo && !next.background && !next.decorColor && !next.hideDecor && !next.fontScale && !next.boxes && !next.cardColumns && !next.cardHeight && !next.pageNumber && !next.hidden?.length;
    s.design = isDefault ? null : next;
    s.fit = undefined;
  });
}

const FONT_LABELS: Record<FontKey, string> = {
  title: "Title",
  subtitle: "Subtitle",
  kicker: "Kicker",
  body: "Body text",
  bullets: "Bullets",
  columns: "Columns",
  cards: "Card text",
  cardHeading: "Card titles",
  number: "Number",
  quote: "Quote",
  table: "Table",
  timeline: "Timeline",
  chart: "Chart labels",
};

const presentFonts = computed<FontKey[]>(() => {
  if (!slide.value || !profile.value || !deck.value) return [];
  const g = computeBoxes(slide.value.layout, deck.value.aspect, profile.value, slide.value);
  const b = g.boxes;
  const list: FontKey[] = [];
  if (b.kicker) list.push("kicker");
  if (b.title) list.push("title");
  if (b.subtitle) list.push("subtitle");
  if (b.body) list.push("body");
  if (b.bullets) list.push("bullets");
  if (b.colA) list.push("columns");
  if (g.cards.length) list.push("cardHeading", "cards");
  if (b.number) list.push("number");
  if (b.quote) list.push("quote");
  if (b.table) list.push("table");
  if (b.timeline) list.push("timeline");
  if (b.chart) list.push("chart");
  return list;
});

function setFontScale(key: FontKey, percent: number) {
  const scale = { ...(currentDesign.value.fontScale ?? {}) };
  if (percent === 100) delete scale[key];
  else scale[key] = percent / 100;
  setDesign({ fontScale: Object.keys(scale).length ? scale : null });
}

function setBox(name: string, box: DesignBox) {
  setDesign({ boxes: { ...(currentDesign.value.boxes ?? {}), [name]: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) } } });
}

const HIDEABLE_NAMES = new Set(["title", "subtitle", "kicker", "body", "bullets", "colA", "colB", "number", "numberLabel", "numberCaption", "quote", "quoteAuthor", "chart", "table", "timeline", "image"]);

const selectedElement = computed<FreeElement | null>(() => {
  const name = selected.value;
  if (!name?.startsWith("el:") || !slide.value) return null;
  return slide.value.elements?.find((e) => e.id === name.slice(3)) ?? null;
});

const hiddenParts = computed(() => slide.value?.design?.hidden ?? []);

watch(current, () => {
  selected.value = null;
  editingName.value = null;
});

function currentBoxOf(name: string): DesignBox | null {
  const s = slide.value;
  if (!s || !profile.value || !deck.value) return null;
  if (name.startsWith("el:")) {
    const el = s.elements?.find((e) => e.id === name.slice(3));
    return el ? { x: el.x, y: el.y, w: el.w, h: el.h } : null;
  }
  const g = computeBoxes(s.layout, deck.value.aspect, profile.value, s);
  const card = name.match(/^card(\d+)$/);
  if (card) return g.cards[Number(card[1])] ?? null;
  return (g.boxes as Record<string, DesignBox | undefined>)[name] ?? null;
}

function updateElement(id: string, patch: Partial<FreeElement>) {
  edit((d) => {
    const s = d.slides[current.value];
    if (!s?.elements) return;
    s.elements = s.elements.map((e) => (e.id === id ? { ...e, ...patch } : e));
    if (s.fit) delete s.fit[`el:${id}`];
  });
}

function onCanvasBox(name: string, box: DesignBox) {
  if (name.startsWith("el:")) updateElement(name.slice(3), box);
  else setBox(name, box);
}

function newElement(kind: FreeElement["kind"], patch: Partial<FreeElement> = {}): FreeElement {
  const W = deck.value?.aspect === "4:3" ? 960 : 1280;
  const base: FreeElement = {
    id: newId(),
    kind,
    x: Math.round(W / 2 - 200),
    y: 300,
    w: 400,
    h: kind === "text" ? 80 : 200,
    text: kind === "text" ? "New text" : "",
    fontSize: 24,
    color: "text",
    bold: false,
    italic: false,
    align: "left",
    valign: "top",
    file: null,
    fit: "contain",
    shape: "rounded",
    fill: kind === "shape" ? "accent" : "none",
    stroke: "none",
    strokeWidth: 0,
    opacity: 1,
    behind: false,
  };
  return { ...base, ...patch };
}

function insertElement(el: FreeElement) {
  edit((d) => {
    const s = d.slides[current.value];
    if (s) s.elements = [...(s.elements ?? []), el];
  });
  selected.value = `el:${el.id}`;
}

function addText() {
  insertElement(newElement("text"));
}

function addShape() {
  insertElement(newElement("shape"));
}

async function addImage(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  const size = await new Promise<{ w: number; h: number }>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 400, h: img.naturalHeight || 300 });
    img.onerror = () => resolve({ w: 400, h: 300 });
    img.src = URL.createObjectURL(file);
  });
  const form = new FormData();
  form.set("file", file, file.name);
  const res = await runAction(() => api.post<{ file: string }>(`/decks/${props.id}/assets`, form));
  if (!res) return;
  const w = Math.min(480, size.w);
  const h = Math.round((w * size.h) / size.w);
  insertElement(newElement("image", { file: res.file, w, h, y: Math.max(40, 360 - h / 2) }));
}

function moveLayer(id: string, to: "up" | "down" | "top" | "bottom") {
  edit((d) => {
    const s = d.slides[current.value];
    if (!s?.elements) return;
    const list = [...s.elements];
    const i = list.findIndex((e) => e.id === id);
    if (i < 0) return;
    const [el] = list.splice(i, 1);
    const j = to === "top" ? list.length : to === "bottom" ? 0 : to === "up" ? Math.min(list.length, i + 1) : Math.max(0, i - 1);
    list.splice(j, 0, el!);
    s.elements = list;
  });
}

function duplicateElement(id: string) {
  const el = slide.value?.elements?.find((e) => e.id === id);
  if (el) insertElement({ ...structuredClone(JSON.parse(JSON.stringify(el))), id: newId(), x: el.x + 24, y: el.y + 24 });
}

function deleteSelected() {
  const name = selected.value;
  const s = slide.value;
  if (!name || !s || s.locked || !canEdit.value) return;
  if (name.startsWith("el:")) {
    edit((d) => {
      const t = d.slides[current.value]!;
      t.elements = (t.elements ?? []).filter((e) => e.id !== name.slice(3));
    });
  } else if (/^card\d+$/.test(name)) {
    const i = Number(name.slice(4));
    edit((d) => {
      const t = d.slides[current.value]!;
      t.cards = t.cards.filter((_, n) => n !== i);
      if (t.design?.boxes) {
        const boxes: Record<string, DesignBox> = {};
        for (const [k, v] of Object.entries(t.design.boxes)) {
          const m = k.match(/^card(\d+)$/);
          if (!m) boxes[k] = v;
          else if (Number(m[1]) < i) boxes[k] = v;
          else if (Number(m[1]) > i) boxes[`card${Number(m[1]) - 1}`] = v;
        }
        t.design = { ...t.design, boxes: Object.keys(boxes).length ? boxes : null };
      }
      t.fit = undefined;
    });
  } else if (name === "logo") setDesign({ hideStyleLogo: true });
  else if (name === "logo2") setDesign({ logo: null });
  else if (name === "pageNumber") setDesign({ pageNumber: null });
  else if (HIDEABLE_NAMES.has(name)) setDesign({ hidden: [...new Set([...(currentDesign.value.hidden ?? []), name])] });
  selected.value = null;
}

function showHidden(name: string) {
  const hidden = (currentDesign.value.hidden ?? []).filter((n) => n !== name);
  setDesign({ hidden: hidden.length ? hidden : null });
}

function nudge(dx: number, dy: number) {
  const name = selected.value;
  if (!name) return;
  const box = currentBoxOf(name);
  if (box) onCanvasBox(name, { ...box, x: box.x + dx, y: box.y + dy });
}

function startEditing(name: string, x: number, y: number) {
  if (!slide.value || slide.value.locked || !canEdit.value) return;
  if (name.startsWith("el:")) {
    const el = slide.value.elements?.find((e) => e.id === name.slice(3));
    if (!el || el.kind !== "text") return;
  } else if (["image", "logo", "logo2", "pageNumber", "chart"].includes(name)) return;
  selected.value = name;
  editingName.value = name;
  nextTick(() => {
    const target = (name.startsWith("el:")
      ? document.querySelector(`[data-element-text="${name.slice(3)}"] [contenteditable]`)
      : document.elementsFromPoint(x, y).find((n) => (n as HTMLElement).isContentEditable)) as HTMLElement | undefined;
    if (!target) {
      editingName.value = null;
      return;
    }
    target.focus();
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    let range = doc.caretRangeFromPoint?.(x, y) ?? null;
    if (!range || !target.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(target);
      range.collapse(false);
    }
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
}

function onCanvasFocusOut(e: FocusEvent) {
  const next = e.relatedTarget as HTMLElement | null;
  if (next?.isContentEditable) return;
  window.setTimeout(() => {
    if (!(document.activeElement as HTMLElement | null)?.isContentEditable) editingName.value = null;
  }, 0);
}

function resetSizes() {
  setDesign({ fontScale: null, boxes: null, cardColumns: null, cardHeight: null });
}

async function uploadSlideLogo(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  const form = new FormData();
  form.set("file", file, file.name);
  const res = await runAction(() => api.post<{ file: string }>(`/decks/${props.id}/assets`, form));
  if (res) setDesign({ logo: { file: res.file, position: currentDesign.value.logo?.position ?? "top-right" } });
}

const timeAgo = (iso: string) => {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
};

async function changeLayout(layout: LayoutId) {
  if (!slide.value || slide.value.layout === layout) return;
  aiBusy.value = true;
  const res = await runAction(() => api.post<{ slide: Slide }>(`/decks/${props.id}/slides/${slide.value!.id}/layout`, { layout, ai: layoutWithAi.value }));
  aiBusy.value = false;
  if (res) replaceSlide(res.slide);
}

async function generateImage(force = true) {
  if (!slide.value) return;
  await runAction(() => api.post(`/decks/${props.id}/slides/${slide.value!.id}/image`, { generate: true, force }));
  source.markRunning();
  await source.reload();
}

async function generateMissing() {
  await runAction(() => api.post(`/decks/${props.id}/images`, {}));
  source.markRunning();
  await source.reload();
}

async function uploadImage(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file || !slide.value) return;
  const form = new FormData();
  form.set("file", file, file.name);
  await runAction(() => api.post(`/decks/${props.id}/slides/${slide.value!.id}/image`, form));
  await source.reload();
}

async function selectImage(file: string | null) {
  if (!slide.value) return;
  await runAction(() => api.post(`/decks/${props.id}/slides/${slide.value!.id}/image`, { file }));
  await source.reload();
}

function setImageSpec(patch: Partial<NonNullable<Slide["image"]>>) {
  edit((d) => {
    const s = d.slides[current.value];
    if (s?.image) s.image = { ...s.image, ...patch };
  });
}

function addImageSpec() {
  const s = slide.value;
  const slot = s ? LAYOUT_CONTRACT[s.layout].imageSlot : null;
  if (!s || !slot || !deck.value) return;
  const aspect = imageAspectForSlot(slot, deck.value.aspect);
  edit((d) => {
    d.slides[current.value]!.image = { prompt: s.title, slot, aspect, status: "none", file: null, seed: null, model: null, error: null, history: [] };
  });
}

function useAsReference(file: string | null) {
  edit((d) => {
    d.imageReferenceFile = file;
  });
}

async function exportDeck(format: "pptx" | "pdf") {
  exporting.value = format;
  const started = await runAction(() => api.post<{ jobId: string }>(`/decks/${props.id}/export`, { format }));
  const job = started ? await runAction(() => waitForJob(started.jobId)) : null;
  exporting.value = "";
  if (job?.status === "succeeded" && typeof job.result?.url === "string") window.location.href = job.result.url;
  else if (job) actionError.value = job.error ?? "Export failed";
}

function present() {
  presentIndex.value = current.value;
  presenting.value = true;
  presentStarted.value = Date.now();
  now.value = Date.now();
  window.clearInterval(clock);
  clock = window.setInterval(() => (now.value = Date.now()), 1000);
  nextTick(() => document.documentElement.requestFullscreen?.().catch(() => {}));
}

function stopPresenting() {
  presenting.value = false;
  window.clearInterval(clock);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

const elapsed = computed(() => {
  const sec = Math.max(0, Math.floor((now.value - presentStarted.value) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
});

async function openRestyle() {
  showRestyle.value = true;
  restyleId.value = deck.value?.styleId ?? "";
  try {
    styleOptions.value = (await api.get<StyleMeta[]>("/styles")).filter((s) => s.status === "analyzed" || s.status === "ingested");
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}

async function restyle() {
  if (!restyleId.value) return;
  const res = await runAction(() => api.post<{ deck: DeckWithJob; issues: string[] }>(`/decks/${props.id}/restyle`, { styleId: restyleId.value, fixDensity: fixDensity.value }));
  if (!res) return;
  showRestyle.value = false;
  undoStack.value = [];
  redoStack.value = [];
  deck.value = res.deck;
  savedJson.value = editableJson(res.deck);
  await source.reload();
}

async function stopStalledJob() {
  await api.post(`/decks/${props.id}/agent/stop`, {}).catch((e: Error) => (actionError.value = e.message));
  await source.reload();
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return Boolean(t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)));
}

function onKey(e: KeyboardEvent) {
  if (presenting.value) {
    if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key)) presentIndex.value = Math.min(slides.value.length - 1, presentIndex.value + 1);
    else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key)) presentIndex.value = Math.max(0, presentIndex.value - 1);
    else if (e.key === "Escape") stopPresenting();
    else if (e.key.toLowerCase() === "n") showNotes.value = !showNotes.value;
    e.preventDefault();
    return;
  }
  if (isTyping(e)) return;
  const mod = e.metaKey || e.ctrlKey;
  if (selected.value && (e.key === "Delete" || e.key === "Backspace")) {
    e.preventDefault();
    deleteSelected();
    return;
  }
  if (selected.value && e.key === "Escape") {
    selected.value = null;
    return;
  }
  if (selected.value && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    nudge(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
    return;
  }
  if (mod && e.key.toLowerCase() === "d" && selectedElement.value) {
    e.preventDefault();
    duplicateElement(selectedElement.value.id);
    return;
  }
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
  } else if (e.key === "ArrowDown" || e.key === "ArrowRight") current.value = Math.min(slides.value.length - 1, current.value + 1);
  else if (e.key === "ArrowUp" || e.key === "ArrowLeft") current.value = Math.max(0, current.value - 1);
}

function onFullscreenChange() {
  if (!document.fullscreenElement && presenting.value) presenting.value = false;
}

function beforeUnload(e: BeforeUnloadEvent) {
  if (dirty.value) {
    save();
    e.preventDefault();
  }
}

let startHandled = false;

async function startAssistantFromNewDeck() {
  if (startHandled || route.query.start !== "1" || !deck.value) return;
  startHandled = true;
  const { start: _start, ...rest } = route.query;
  router.replace({ query: rest });
  const current = deck.value;
  if (current.running || current.slides.length > 1) return;
  const message = [
    "Build this deck from scratch.",
    `Name: ${current.title}`,
    `What I want: ${current.instructions || current.title}`,
    "Read the reference documents I added (use read_sources) and write the full deck in the style of this deck. Tell me what you made when you finish.",
  ].join("\n");
  showAssistant.value = true;
  const started = await runAction(() => api.post(`/decks/${props.id}/agent`, { message, attachments: [] }));
  if (started) {
    source.markRunning();
    await source.reload();
  }
}

onMounted(() => {
  source.start().then(startAssistantFromNewDeck);
  api.get<{ supervisorModel: string; useSupervisor: boolean }>("/settings").then((s) => (supervisorModel.value = s.useSupervisor ? s.supervisorModel : `off (${s.supervisorModel})`)).catch(() => {});
  window.addEventListener("keydown", onKey);
  window.addEventListener("beforeunload", beforeUnload);
  document.addEventListener("fullscreenchange", onFullscreenChange);
});

onBeforeUnmount(() => {
  if (dirty.value) save();
  window.clearInterval(clock);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("beforeunload", beforeUnload);
  document.removeEventListener("fullscreenchange", onFullscreenChange);
});
</script>

<template>
  <div v-if="deck && profile" class="editor">
    <header class="toolbar">
      <RouterLink to="/decks" class="back-link"><Icon name="back" :size="16" /> Decks</RouterLink>
      <input class="deck-title" :value="deck.title" :disabled="!canEdit" aria-label="Deck title" @change="edit((d) => (d.title = ($event.target as HTMLInputElement).value || d.title))" />
      <span class="badge" :class="deck.status">{{ deck.status }}</span>
      <span v-if="busyLabel" class="busy">{{ busyLabel }}</span>
      <button v-if="workerStalled" class="danger small" title="The job is queued but no worker is running" @click="stopStalledJob">Stop</button>
      <span class="spacer" />
      <span class="saved-indicator">{{ saving ? "Saving…" : dirty ? "Unsaved" : saveError ? "Save failed" : "Saved" }}</span>
      <div class="tool-group">
        <button class="ghost icon" title="Undo (⌘Z)" aria-label="Undo" :disabled="!undoStack.length" @click="undo">↶</button>
        <button class="ghost icon" title="Redo (⇧⌘Z)" aria-label="Redo" :disabled="!redoStack.length" @click="redo">↷</button>
      </div>
      <div class="tool-group">
        <RouterLink :to="`/decks/${id}/outline`" class="btn">Outline</RouterLink>
        <button :disabled="Boolean(deck.running)" @click="openRestyle">Restyle</button>
      </div>
      <div class="tool-group">
        <button class="primary" title="Talk to the supervisor agent" @click="showAssistant = !showAssistant; showDeckComments = false"><Icon name="sparkles" :size="16" /> Assistant</button>
        <button :class="{ primary: deckOpen.length }" title="Comments about the whole deck: redesign, add, remove or move slides, change several slides at once" @click="showDeckComments = true; showAssistant = false">
          Deck comments{{ deckOpen.length ? ` (${deckOpen.length})` : "" }}
        </button>
        <button v-if="deckOpenComments" :disabled="Boolean(deck.running)" title="Let AI apply every open comment in the deck" @click="applyAllDeckComments">Apply comments ({{ deckOpenComments }})</button>
      </div>
      <div class="tool-group">
        <button :disabled="!missingImages || Boolean(deck.running)" @click="generateMissing">Generate images{{ missingImages ? ` (${missingImages})` : "" }}</button>
        <button :disabled="Boolean(exporting)" @click="exportDeck('pptx')">{{ exporting === "pptx" ? "Exporting…" : "PPTX" }}</button>
        <button :disabled="Boolean(exporting)" @click="exportDeck('pdf')">{{ exporting === "pdf" ? "Exporting…" : "PDF" }}</button>
      </div>
      <button class="primary" :disabled="!slides.length" @click="present">Present</button>
    </header>
    <div v-if="saveError || actionError || deck.error" class="errors">
      <span v-if="saveError">Save failed: {{ saveError }}</span>
      <span v-if="actionError">
        {{ actionError.replace("https://openrouter.ai/settings/credits", "") }}
        <a v-if="actionError.includes('openrouter.ai/settings/credits')" href="https://openrouter.ai/settings/credits" target="_blank" rel="noopener">Add credits</a>
      </span>
      <span v-if="deck.error">
        {{ deck.error.replace("https://openrouter.ai/settings/credits", "") }}
        <a v-if="deck.error.includes('openrouter.ai/settings/credits')" href="https://openrouter.ai/settings/credits" target="_blank" rel="noopener">Add credits</a>
      </span>
    </div>

    <div class="workspace">
      <aside class="rail">
        <div
          v-for="(s, i) in slides"
          :key="s.id"
          class="rail-item"
          :class="{ active: i === current, dragging: dragFrom === i }"
          draggable="true"
          @click="current = i"
          @dragstart="dragFrom = i"
          @dragend="dragFrom = null"
          @dragover.prevent
          @drop="onDrop(i)"
        >
          <div class="rail-num">
            {{ i + 1 }}
            <span v-if="s.locked" title="Locked">🔒</span>
            <span v-if="overflow[s.id]?.length" class="dot" title="Text overflows" />
            <span v-if="openCommentsOf(s).length" class="comment-count" :title="`${openCommentsOf(s).length} open comment(s)`">💬 {{ openCommentsOf(s).length }}</span>
          </div>
          <div class="rail-thumb">
            <SlideCanvas :slide="s" :profile="profile" :aspect="deck.aspect" :style-id="deck.styleId" :deck-id="deck.id" :measure="false" :show-image-placeholder-text="false" :page-number="i + 1" />
          </div>
          <div class="rail-actions">
            <button class="ghost small" title="Duplicate" :disabled="!canEdit" @click.stop="duplicate(i)">⧉</button>
            <button class="ghost small" :title="s.locked ? 'Unlock' : 'Lock'" :disabled="!canEdit" @click.stop="toggleLock(i)">{{ s.locked ? "🔓" : "🔒" }}</button>
            <button class="ghost small" title="Delete" :disabled="!canEdit || slides.length <= 1" @click.stop="remove(i)">✕</button>
          </div>
        </div>
        <button class="add-slide" :disabled="!canEdit" @click="addSlide">+ Slide</button>
      </aside>

      <main class="stage">
        <div v-if="slide" class="stage-tools">
          <button :disabled="!canEdit || slide.locked" title="Add a text box" @click="addText">＋ Text</button>
          <label class="btn" :class="{ disabled: !canEdit || slide.locked }" title="Add an image">
            ＋ Image
            <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg" hidden @change="addImage" />
          </label>
          <button :disabled="!canEdit || slide.locked" title="Add a shape" @click="addShape">＋ Shape</button>
          <span class="spacer" />
          <button v-if="selected && !slide.locked" class="ghost" :disabled="!canEdit" title="Delete (⌫)" @click="deleteSelected">🗑 Delete {{ selected.startsWith("el:") ? selectedElement?.kind : selected }}</button>
          <button v-if="slide.design?.boxes || slide.design?.fontScale || slide.design?.cardColumns || slide.design?.cardHeight" class="ghost" :disabled="!canEdit || slide.locked" @click="resetSizes">Reset sizes</button>
        </div>
        <div v-if="slide" class="canvas-wrap" :style="{ aspectRatio: deck.aspect === '4:3' ? '4 / 3' : '16 / 9' }" @focusout="onCanvasFocusOut">
          <SlideCanvas
            :key="slide.id"
            :slide="slide"
            :profile="profile"
            :aspect="deck.aspect"
            :style-id="deck.styleId"
            :deck-id="deck.id"
            :editable="canEdit && !slide.locked"
            :selectable="canEdit && !slide.locked"
            :selected="selected"
            :editing-name="editingName"
            :page-number="current + 1"
            @update="(p) => updateSlide(current, p)"
            @fit="(f, o) => onFit(current, f, o)"
            @box="onCanvasBox"
            @select="(n) => { selected = n; if (n !== editingName) editingName = null; }"
            @edit="startEditing"
          />
        </div>
        <div v-else class="empty">{{ writing ? "Writing slides…" : "No slides yet." }}</div>
        <p v-if="slide && canEdit && !slide.locked" class="muted small-text center">Click to select · drag to move · handles to resize (Shift keeps proportions) · double-click to edit text · ⌫ to delete · arrows to nudge · ⌘D to duplicate</p>
        <p v-if="slide?.locked" class="muted small-text center">This slide is locked. Unlock it to edit or regenerate.</p>
        <p v-if="slide && overflow[slide.id]?.length" class="error-text small-text center">Text does not fit in: {{ overflow[slide.id]!.join(", ") }}. Shorten it or switch layout.</p>
      </main>

      <aside v-if="slide" class="side">
        <section v-if="selectedElement" class="element-panel">
          <header class="row">
            <strong>{{ selectedElement.kind === "text" ? "Text box" : selectedElement.kind === "image" ? "Image" : "Shape" }}</strong>
            <span class="spacer" />
            <button class="ghost small" @click="selected = null">✕</button>
          </header>
          <template v-if="selectedElement.kind === 'text'">
            <textarea :value="selectedElement.text" rows="3" @change="updateElement(selectedElement.id, { text: ($event.target as HTMLTextAreaElement).value })" />
            <div class="grid2">
              <label class="field"><span>Font size (pt)</span><input type="number" min="6" max="200" :value="selectedElement.fontSize" @change="updateElement(selectedElement.id, { fontSize: Number(($event.target as HTMLInputElement).value) || 20 })" /></label>
              <label class="field">
                <span>Align</span>
                <select :value="selectedElement.align" @change="updateElement(selectedElement.id, { align: ($event.target as HTMLSelectElement).value as FreeElement['align'] })">
                  <option>left</option><option>center</option><option>right</option>
                </select>
              </label>
            </div>
            <div class="row wrap" style="margin-bottom: 8px">
              <label class="check small-text"><input type="checkbox" :checked="selectedElement.bold" @change="updateElement(selectedElement.id, { bold: ($event.target as HTMLInputElement).checked })" /> Bold</label>
              <label class="check small-text"><input type="checkbox" :checked="selectedElement.italic" @change="updateElement(selectedElement.id, { italic: ($event.target as HTMLInputElement).checked })" /> Italic</label>
              <select :value="selectedElement.valign" style="width: auto" @change="updateElement(selectedElement.id, { valign: ($event.target as HTMLSelectElement).value as FreeElement['valign'] })">
                <option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option>
              </select>
            </div>
          </template>
          <template v-if="selectedElement.kind === 'shape'">
            <label class="field">
              <span>Shape</span>
              <select :value="selectedElement.shape" @change="updateElement(selectedElement.id, { shape: ($event.target as HTMLSelectElement).value as FreeElement['shape'] })">
                <option value="rect">Rectangle</option><option value="rounded">Rounded rectangle</option><option value="ellipse">Ellipse</option><option value="line">Line</option>
              </select>
            </label>
          </template>
          <template v-if="selectedElement.kind === 'image'">
            <div class="row wrap" style="margin-bottom: 8px">
              <select :value="selectedElement.fit" style="width: auto" @change="updateElement(selectedElement.id, { fit: ($event.target as HTMLSelectElement).value as FreeElement['fit'] })">
                <option value="contain">Fit inside</option><option value="cover">Fill and crop</option>
              </select>
            </div>
          </template>
          <div v-for="key in selectedElement.kind === 'text' ? (['color', 'fill'] as const) : selectedElement.kind === 'shape' ? (['fill', 'stroke'] as const) : ([] as const)" :key="key" class="field">
            <span class="small-text muted">{{ { color: "Text color", fill: selectedElement.kind === "text" ? "Background" : "Fill", stroke: "Border" }[key] }}</span>
            <div class="swatch-row">
              <button v-if="key !== 'color'" type="button" class="swatch-btn default" :class="{ on: selectedElement[key] === 'none' }" title="None" @click="updateElement(selectedElement.id, { [key]: 'none' })">∅</button>
              <button
                v-for="c in ['primary', 'secondary', 'accent', 'text', 'mutedText', 'surface', 'white', 'black']"
                :key="c"
                type="button"
                class="swatch-btn"
                :class="{ on: selectedElement[key] === c }"
                :title="c"
                :style="{ background: c === 'white' ? '#FFFFFF' : c === 'black' ? '#111111' : (profile.palette as Record<string, string>)[c] }"
                @click="updateElement(selectedElement.id, { [key]: c })"
              />
              <input type="color" :value="selectedElement[key].startsWith('#') ? selectedElement[key] : '#2D5BD7'" title="Custom color" @change="updateElement(selectedElement.id, { [key]: ($event.target as HTMLInputElement).value.toUpperCase() })" />
            </div>
          </div>
          <div v-if="selectedElement.kind === 'shape' || selectedElement.stroke !== 'none'" class="size-row">
            <span>Border</span>
            <input type="range" min="0" max="20" :value="selectedElement.strokeWidth" @change="updateElement(selectedElement.id, { strokeWidth: Number(($event.target as HTMLInputElement).value) })" />
            <span class="pct">{{ selectedElement.strokeWidth }}px</span>
          </div>
          <div class="size-row">
            <span>Opacity</span>
            <input type="range" min="5" max="100" :value="Math.round(selectedElement.opacity * 100)" @change="updateElement(selectedElement.id, { opacity: Number(($event.target as HTMLInputElement).value) / 100 })" />
            <span class="pct">{{ Math.round(selectedElement.opacity * 100) }}%</span>
          </div>
          <label class="check small-text"><input type="checkbox" :checked="selectedElement.behind" @change="updateElement(selectedElement.id, { behind: ($event.target as HTMLInputElement).checked })" /> Behind slide content (title, text, pictures)</label>
          <div class="row wrap">
            <button class="small" title="Bring to front" @click="moveLayer(selectedElement.id, 'top')">⤒ Front</button>
            <button class="small" @click="moveLayer(selectedElement.id, 'up')">↑</button>
            <button class="small" @click="moveLayer(selectedElement.id, 'down')">↓</button>
            <button class="small" title="Send to back" @click="moveLayer(selectedElement.id, 'bottom')">⤓ Back</button>
            <button class="small" @click="duplicateElement(selectedElement.id)">⧉ Duplicate</button>
            <button class="small danger" @click="deleteSelected">Delete</button>
          </div>
        </section>
        <section v-else-if="selected" class="element-panel">
          <header class="row">
            <strong>{{ selected }}</strong>
            <span class="spacer" />
            <button class="ghost small" @click="selected = null">✕</button>
          </header>
          <p class="muted small-text">Part of the {{ slide.layout }} layout. Drag or resize it on the slide, double-click to edit its text, or delete it.</p>
          <ImageVersions
            v-if="selected === 'image' && slide.image"
            :deck-id="deck.id"
            :file="slide.image.file"
            :history="slide.image.history"
            :notes="slide.image.notes"
            :status="slide.image.status"
            :error="slide.image.error"
            :busy="Boolean(deck.running)"
            label="this picture"
            @revise="(t) => reviseImageOf(t, null)"
            @select="selectImage"
          />
          <ImageVersions
            v-if="selectedCardIndex !== null && slide.cards[selectedCardIndex]"
            :deck-id="deck.id"
            :file="slide.cards[selectedCardIndex]!.image?.file ?? null"
            :history="slide.cards[selectedCardIndex]!.image?.history ?? []"
            :notes="slide.cards[selectedCardIndex]!.image?.notes"
            :status="slide.cards[selectedCardIndex]!.image?.status"
            :error="slide.cards[selectedCardIndex]!.image?.error"
            :busy="Boolean(deck.running)"
            :label="`card ${selectedCardIndex + 1}'s image`"
            @revise="(t) => reviseImageOf(t, selectedCardIndex)"
            @select="(f) => selectCardVersion(selectedCardIndex!, f)"
          />
          <div class="row wrap">
            <button v-if="slide.design?.boxes?.[selected]" class="small" @click="setDesign({ boxes: Object.fromEntries(Object.entries(slide.design!.boxes!).filter(([k]) => k !== selected)) })">Reset position</button>
            <button class="small danger" @click="deleteSelected">Delete</button>
          </div>
        </section>
        <section v-if="hiddenParts.length && !selected" class="element-panel">
          <strong class="small-text">Deleted from this slide</strong>
          <div class="chips" style="margin-top: 6px">
            <span v-for="h in hiddenParts" :key="h" class="chip" title="Bring back" @click="showHidden(h)">↺ {{ h }}</span>
          </div>
        </section>
        <nav class="tabs">
          <button v-for="t in TABS" :key="t" :class="{ on: tab === t }" @click="tab = t">
            {{ t === "ai" ? "AI" : t }}<span v-if="t === 'comments' && slideOpenComments.length" class="tab-count">{{ slideOpenComments.length }}</span>
          </button>
        </nav>
        <div class="tab-body">
          <ContentPanel v-if="tab === 'content'" :slide="slide" :disabled="!canEdit || slide.locked" @update="(p) => updateSlide(current, p)" />

          <template v-else-if="tab === 'comments'">
            <label class="field">
              <span>What should change on this slide?</span>
              <textarea
                v-model="commentDraft"
                rows="3"
                placeholder="e.g. Move the text to the right · Remove the dark overlay · Add my attached logo · Make the photo brighter · Make this a chart"
                :disabled="!canEdit"
                @paste="onCommentPaste"
                @keydown.meta.enter.prevent="addComment(false)"
                @keydown.ctrl.enter.prevent="addComment(false)"
              />
            </label>
            <div v-if="commentFiles.length" class="attach-row">
              <div v-for="(f, i) in commentFiles" :key="f.url" class="attach">
                <img :src="f.url" alt="" />
                <button class="ghost small" @click="removeCommentFile(i)">✕</button>
              </div>
            </div>
            <div class="row wrap">
              <label class="btn" :class="{ disabled: !canEdit }" title="Attach images: your own photo to use, or a reference for a new image. You can also paste an image.">
                📎 Image
                <input type="file" accept=".png,.jpg,.jpeg,.webp" multiple hidden :disabled="!canEdit" @change="onCommentFiles" />
              </label>
              <button :disabled="(!commentDraft.trim() && !commentFiles.length) || !canEdit || uploadingAttachments" @click="addComment(false)">Add comment</button>
              <button class="primary" :disabled="(!commentDraft.trim() && !commentFiles.length) || !canEdit || aiBusy || uploadingAttachments || slide.locked || Boolean(deck.running)" @click="addComment(true)">Add and apply with AI</button>
            </div>
            <p class="muted small-text">The AI can change text, layout, design (text position, overlay, colors, logo) and the picture: keep it, regenerate it, use your attached image, or generate a new one based on it. Collect several comments, then apply them together, or use Apply comments in the toolbar to update every slide.</p>

            <h3>Open ({{ slideOpenComments.length }})</h3>
            <p v-if="!slideOpenComments.length" class="muted small-text">No open comments on this slide.</p>
            <div v-for="c in slideOpenComments" :key="c.id" class="comment">
              <textarea class="comment-text" :value="c.text" rows="2" :disabled="!canEdit" @change="editComment(c.id, ($event.target as HTMLTextAreaElement).value)" />
              <div v-if="c.attachments.length" class="attach-row">
                <a v-for="a in c.attachments" :key="a" class="attach" :href="deckFileUrl(deck.id, a)" target="_blank"><img :src="deckFileUrl(deck.id, a)" alt="" /></a>
              </div>
              <div class="row comment-actions">
                <span class="muted small-text">{{ timeAgo(c.createdAt) }}</span>
                <span class="spacer" />
                <button class="small" :disabled="aiBusy || slide.locked || Boolean(deck.running)" @click="applyComments([c.id])">Apply</button>
                <button class="ghost small" :disabled="!canEdit" title="Mark as done without AI" @click="setCommentStatus(c.id, 'resolved')">Resolve</button>
                <button class="ghost small" :disabled="!canEdit" title="Delete" @click="deleteComment(c.id)">✕</button>
              </div>
            </div>
            <button v-if="slideOpenComments.length > 1" class="primary" style="width: 100%" :disabled="aiBusy || slide.locked || Boolean(deck.running)" @click="applyComments()">
              {{ aiBusy ? "Applying…" : `Apply all ${slideOpenComments.length} comments to this slide` }}
            </button>
            <p v-if="aiBusy" class="muted small-text">The AI is rewriting this slide…</p>
            <p v-if="slide.locked" class="muted small-text">Unlock the slide to let AI apply comments.</p>

            <details v-if="slideClosedComments.length" class="comment-history">
              <summary>History ({{ slideClosedComments.length }}) · the AI reads this before every change</summary>
              <div v-for="c in slideClosedComments" :key="c.id" class="comment done">
                <div><span v-if="c.kind === 'instruction'" class="kind">AI tab</span>{{ c.text }}</div>
                <div v-if="c.changes" class="changes">↳ {{ c.changes }}</div>
                <div v-if="c.diff" class="diff" title="Recorded by the app">{{ c.diff }}</div>
                <div v-if="c.attachments.length" class="attach-row">
                  <a v-for="a in c.attachments" :key="a" class="attach" :href="deckFileUrl(deck.id, a)" target="_blank"><img :src="deckFileUrl(deck.id, a)" alt="" /></a>
                </div>
                <div class="row comment-actions">
                  <span class="badge" :class="c.status === 'applied' ? 'done' : ''">{{ c.status }}</span>
                  <span class="muted small-text">{{ timeAgo(c.appliedAt ?? c.createdAt) }}</span>
                  <span class="spacer" />
                  <button class="ghost small" :disabled="!canEdit" @click="setCommentStatus(c.id, 'open')">Reopen</button>
                  <button class="ghost small" :disabled="!canEdit" @click="deleteComment(c.id)">✕</button>
                </div>
              </div>
            </details>
          </template>

          <template v-else-if="tab === 'layout'">
            <label class="check small-text" style="margin-bottom: 10px"><input v-model="layoutWithAi" type="checkbox" /> Use AI to restructure the content</label>
            <div class="layout-grid">
              <button v-for="l in LAYOUT_IDS" :key="l" class="layout-btn" :class="{ on: slide.layout === l, off: !styleLayouts.has(l) }" :disabled="aiBusy || !canEdit || slide.locked" @click="changeLayout(l)">
                {{ l }}
              </button>
            </div>
            <p class="muted small-text">Faded layouts are not used by this style.</p>
            <p v-if="aiBusy" class="muted">Changing layout…</p>

            <h3>Design of this slide</h3>
            <fieldset class="design" :disabled="!canEdit || slide.locked">
              <div class="grid2">
                <label class="field">
                  <span>Text position</span>
                  <select :value="currentDesign.textPosition ?? ''" @change="setDesign({ textPosition: (($event.target as HTMLSelectElement).value || null) as SlideDesign['textPosition'] })">
                    <option value="">Style default</option>
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </label>
                <label class="field">
                  <span>Text alignment</span>
                  <select :value="currentDesign.textAlign ?? ''" @change="setDesign({ textAlign: (($event.target as HTMLSelectElement).value || null) as SlideDesign['textAlign'] })">
                    <option value="">Style default</option>
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </label>
              </div>
              <label class="field">
                <span>Overlay between picture and text{{ hasFullImage ? "" : " (background-image slides only)" }}</span>
                <select :value="currentDesign.overlay ?? ''" @change="setDesign({ overlay: (($event.target as HTMLSelectElement).value || null) as SlideDesign['overlay'] })">
                  <option value="">Style default</option>
                  <option value="none">None</option>
                  <option value="dark-scrim">Dark tint</option>
                  <option value="light-scrim">Light tint</option>
                  <option value="side-panel">Solid panel</option>
                </select>
              </label>
              <div class="grid2">
                <label v-for="key in ['titleColor', 'textColor', 'background', 'decorColor'] as const" :key="key" class="field">
                  <span>{{ { titleColor: "Title color", textColor: "Text color", background: "Background", decorColor: "Decoration color" }[key] }}</span>
                  <div class="swatch-row">
                    <button type="button" class="swatch-btn default" :class="{ on: !currentDesign[key] }" title="Style default" @click="setDesign({ [key]: null })">∅</button>
                    <button
                      v-for="c in DESIGN_COLOR_OPTIONS"
                      :key="c"
                      type="button"
                      class="swatch-btn"
                      :class="{ on: currentDesign[key] === c }"
                      :title="c"
                      :style="{ background: designColorHex(c) }"
                      @click="setDesign({ [key]: c })"
                    />
                  </div>
                </label>
              </div>
              <label class="field">
                <span>Extra logo on this slide</span>
                <div class="row wrap">
                  <img v-if="currentDesign.logo" class="logo-preview" :src="deckFileUrl(deck.id, currentDesign.logo.file)" alt="" />
                  <label class="btn">
                    {{ currentDesign.logo ? "Replace" : "Upload logo" }}
                    <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg" hidden @change="uploadSlideLogo" />
                  </label>
                  <select v-if="currentDesign.logo" :value="currentDesign.logo.position" style="width: auto" @change="setDesign({ logo: { ...currentDesign.logo!, position: ($event.target as HTMLSelectElement).value as LogoCorner } })">
                    <option v-for="p in ['top-left', 'top-right', 'bottom-left', 'bottom-right']" :key="p" :value="p">{{ p }}</option>
                  </select>
                  <button v-if="currentDesign.logo" class="ghost small" @click="setDesign({ logo: null })">Remove</button>
                </div>
              </label>
              <h3>Sizes</h3>
              <div v-for="key in presentFonts" :key="key" class="size-row">
                <span>{{ FONT_LABELS[key] }}</span>
                <input type="range" min="50" max="250" step="5" :value="Math.round((currentDesign.fontScale?.[key] ?? 1) * 100)" @change="setFontScale(key, Number(($event.target as HTMLInputElement).value))" />
                <span class="pct">{{ Math.round((currentDesign.fontScale?.[key] ?? 1) * 100) }}%</span>
              </div>
              <div v-if="slide.layout === 'cards'" class="grid2">
                <label class="field">
                  <span>Card columns</span>
                  <select :value="currentDesign.cardColumns ?? ''" @change="setDesign({ cardColumns: Number(($event.target as HTMLSelectElement).value) || null })">
                    <option value="">Automatic</option>
                    <option v-for="n in [1, 2, 3, 4, 5, 6]" :key="n" :value="n">{{ n }}</option>
                  </select>
                </label>
                <label class="field">
                  <span>Card height {{ currentDesign.cardHeight ? `${currentDesign.cardHeight}px` : "(fill)" }}</span>
                  <input type="range" min="0" max="600" step="10" :value="currentDesign.cardHeight ?? 0" @change="setDesign({ cardHeight: Number(($event.target as HTMLInputElement).value) >= 40 ? Number(($event.target as HTMLInputElement).value) : null })" />
                </label>
              </div>
              <p class="muted small-text">To move or resize single elements, use ✥ Arrange elements under the slide, or ask in a comment ("make the cards taller", "title bigger", "image wider").</p>
              <label class="check small-text"><input type="checkbox" :checked="currentDesign.hideStyleLogo" @change="setDesign({ hideStyleLogo: ($event.target as HTMLInputElement).checked })" /> Hide the style logo on this slide</label>
              <label class="field">
                <span>Page number</span>
                <select :value="currentDesign.pageNumber ?? ''" @change="setDesign({ pageNumber: (($event.target as HTMLSelectElement).value || null) as SlideDesign['pageNumber'] })">
                  <option value="">None</option>
                  <option v-for="p in ['bottom-right', 'bottom-left', 'top-right', 'top-left']" :key="p" :value="p">{{ p }}</option>
                </select>
              </label>
              <label class="check small-text"><input type="checkbox" :checked="Boolean(currentDesign.hideDecor)" @change="setDesign({ hideDecor: ($event.target as HTMLInputElement).checked })" /> Hide the style decorations (bars, corner shape)</label>
              <button v-if="slide.design" class="ghost small" style="margin-top: 8px" @click="edit((d) => (d.slides[current]!.design = null))">Reset to style defaults</button>
            </fieldset>
          </template>

          <template v-else-if="tab === 'image'">
            <template v-if="slide.layout === 'cards'">
              <p class="muted small-text">Each card can have its own icon. Set the icon description in the Content tab (e.g. "globe with network lines"), or ask in a comment: "add an icon to each card".</p>
              <div v-for="(c, i) in slide.cards" :key="i" class="card-image-row">
                <div class="small-text"><strong>{{ i + 1 }}. {{ c.heading || "Card" }}</strong> <span class="muted">· {{ c.icon || "no icon" }}</span></div>
                <ImageVersions
                  :deck-id="deck.id"
                  :file="c.image?.file ?? null"
                  :history="c.image?.history ?? []"
                  :notes="c.image?.notes"
                  :status="c.image?.status"
                  :error="c.image?.error"
                  :busy="Boolean(deck.running)"
                  :label="`card ${i + 1}'s image`"
                  @revise="(t) => reviseImageOf(t, i)"
                  @select="(f) => selectCardVersion(i, f)"
                />
              </div>
              <div class="row wrap" style="margin-top: 10px">
                <button class="primary" :disabled="Boolean(deck.running) || !cardIcons.length" @click="generateCardIcons(false)">Generate missing icons</button>
                <button :disabled="Boolean(deck.running) || !cardIcons.length" @click="generateCardIcons(true)">Regenerate all icons</button>
              </div>
            </template>
            <template v-else-if="!LAYOUT_CONTRACT[slide.layout].imageSlot">
              <p class="muted">The {{ slide.layout }} layout has no image. Switch to title, section, image-left, image-right, full-image or closing to add one.</p>
            </template>
            <template v-else-if="!slide.image">
              <button @click="addImageSpec">Add an image to this slide</button>
            </template>
            <template v-else>
              <label class="field"><span>Prompt (scene only, no text)</span><textarea :value="slide.image.prompt" rows="4" :disabled="!canEdit" @change="setImageSpec({ prompt: ($event.target as HTMLTextAreaElement).value })" /></label>
              <div class="grid2">
                <label class="field"><span>Slot</span><input :value="slide.image.slot" disabled /></label>
                <label class="field">
                  <span>Aspect</span>
                  <select :value="slide.image.aspect" :disabled="!canEdit" @change="setImageSpec({ aspect: ($event.target as HTMLSelectElement).value as NonNullable<Slide['image']>['aspect'] })">
                    <option v-for="a in ['16:9', '4:3', '1:1', '3:4', '9:16']" :key="a">{{ a }}</option>
                  </select>
                </label>
              </div>
              <p class="small-text">
                Status: <span class="badge" :class="slide.image.status">{{ slide.image.status }}</span>
                <span v-if="slide.image.model" class="muted"> · {{ slide.image.model }}</span>
              </p>
              <p v-if="slide.image.error" class="error-text small-text">{{ slide.image.error }}</p>
              <div class="row wrap">
                <button class="primary" :disabled="Boolean(deck.running) || !slide.image.prompt" @click="generateImage(true)">{{ slide.image.file ? "Regenerate" : "Generate" }}</button>
                <label class="btn">
                  Upload
                  <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg" hidden @change="uploadImage" />
                </label>
                <button v-if="slide.image.file" class="ghost" @click="selectImage(null)">Remove</button>
              </div>
              <h3>Comment on this picture</h3>
              <ImageVersions
                :deck-id="deck.id"
                :file="slide.image.file"
                :history="slide.image.history"
                :notes="slide.image.notes"
                :status="slide.image.status"
                :busy="Boolean(deck.running)"
                label="this picture"
                @revise="(t) => reviseImageOf(t, null)"
                @select="selectImage"
              />
              <template v-if="imageHistory.length">
                <h3>Use as style reference</h3>
                <div class="history">
                  <div v-for="f in imageHistory" :key="f" class="hist" :class="{ on: f === slide.image.file }">
                    <img :src="deckFileUrl(deck.id, f)" alt="" @click="f !== slide.image.file && selectImage(f)" />
                    <button class="ghost small ref" :class="{ on: deck.imageReferenceFile === f }" :title="deck.imageReferenceFile === f ? 'Stop using as reference' : 'Use as style reference for the other images'" @click="useAsReference(deck.imageReferenceFile === f ? null : f)">
                      {{ deck.imageReferenceFile === f ? "★ reference" : "☆ use as reference" }}
                    </button>
                  </div>
                </div>
              </template>
            </template>
          </template>

          <template v-else-if="tab === 'ai'">
            <label class="field">
              <span>Instruction</span>
              <textarea v-model="instruction" rows="4" placeholder="e.g. shorter · make it a chart · translate to Khmer · add the budget figures" :disabled="aiBusy || slide.locked" />
            </label>
            <div class="chips" style="margin-bottom: 10px">
              <span v-for="q in ['Shorter', 'More detail', 'Make it a chart', 'Translate to Khmer', 'Translate to English', 'Split into cards']" :key="q" class="chip" @click="instruction = q">{{ q }}</span>
            </div>
            <button class="primary" :disabled="aiBusy || slide.locked || Boolean(deck.running)" @click="regenerate">{{ aiBusy ? "Rewriting…" : "Regenerate slide" }}</button>
            <p v-if="slide.locked" class="muted small-text">Unlock the slide to regenerate it.</p>
          </template>

          <template v-else-if="tab === 'notes'">
            <label class="field"><span>Speaker notes</span><textarea :value="slide.notes" rows="12" :disabled="!canEdit" @change="updateSlide(current, { notes: ($event.target as HTMLTextAreaElement).value })" /></label>
          </template>
        </div>
        <footer v-if="deck.usage.calls" class="usage muted small-text">AI usage: {{ deck.usage.calls }} calls · ${{ deck.usage.cost.toFixed(3) }}</footer>
      </aside>
    </div>

    <div v-if="presenting" class="presenter" :class="{ notes: showNotes }" @click="presentIndex = Math.min(slides.length - 1, presentIndex + 1)">
      <div class="present-slide" :style="{ aspectRatio: deck.aspect === '4:3' ? '4 / 3' : '16 / 9', width: showNotes ? 'min(64vw, calc(70vh * 16 / 9))' : deck.aspect === '4:3' ? 'min(100vw, calc(100vh * 4 / 3))' : 'min(100vw, calc(100vh * 16 / 9))' }">
        <SlideCanvas v-if="slides[presentIndex]" :slide="slides[presentIndex]!" :profile="profile" :aspect="deck.aspect" :style-id="deck.styleId" :deck-id="deck.id" :show-image-placeholder-text="false" :page-number="presentIndex + 1" />
      </div>
      <div v-if="showNotes" class="presenter-panel" @click.stop>
        <div class="timer">{{ elapsed }}</div>
        <div class="present-notes">{{ slides[presentIndex]?.notes || "No notes for this slide." }}</div>
        <div v-if="slides[presentIndex + 1]" class="next">
          <div class="next-label">Next</div>
          <SlideCanvas :slide="slides[presentIndex + 1]!" :profile="profile" :aspect="deck.aspect" :style-id="deck.styleId" :deck-id="deck.id" :measure="false" :show-image-placeholder-text="false" :page-number="presentIndex + 2" />
        </div>
      </div>
      <div class="present-count">{{ presentIndex + 1 }} / {{ slides.length }} · {{ elapsed }} · N for notes · Esc to exit</div>
    </div>

    <AssistantPanel
      v-if="showAssistant"
      :deck-id="deck.id"
      :running="deck.running"
      :worker-alive="source.workerAlive.value"
      :entries="agentEntries"
      :supervisor-model="supervisorModel"
      @close="showAssistant = false"
      @loaded="(e) => (agentEntries = e)"
      @started="source.markRunning(); source.reload()"
    />
    <aside v-if="showDeckComments" class="deck-drawer">
      <header class="row">
        <h2>Deck comments</h2>
        <span class="spacer" />
        <button class="ghost small" @click="showDeckComments = false">✕</button>
      </header>
      <div class="drawer-body">
        <p class="muted small-text">
          Ask for anything across the deck. Name slides by number ("on slide 3 and 5 …", "remove slide 7", "add a slide about pricing after slide 6"), or ask for deck-wide changes ("translate everything to Khmer", "all titles in primary color", "switch to my Riverside style"). The AI plans the steps, then rewrites, adds, removes or moves slides.
        </p>
        <CommentComposer
          placeholder="e.g. Slide 2 and 4: make the text shorter · Add a pricing slide after slide 6 · Remove the agenda · Use my attached logo on every slide · No dark overlay on any slide"
          :disabled="Boolean(deck.running)"
          :busy="deckBusy"
          @submit="addDeckComment"
        />
        <p v-if="busyLabel && deck.running === 'deck-comments'" class="busy-note">{{ busyLabel }}</p>

        <h3>Open ({{ deckOpen.length }})</h3>
        <p v-if="!deckOpen.length" class="muted small-text">No open deck comments.</p>
        <div v-for="c in deckOpen" :key="c.id" class="comment">
          <textarea class="comment-text" :value="c.text" rows="2" :disabled="Boolean(deck.running)" @change="editDeckComment(c.id, ($event.target as HTMLTextAreaElement).value)" />
          <div v-if="c.attachments.length" class="attach-row">
            <a v-for="a in c.attachments" :key="a" class="attach" :href="deckFileUrl(deck.id, a)" target="_blank"><img :src="deckFileUrl(deck.id, a)" alt="" /></a>
          </div>
          <div class="row comment-actions">
            <span class="muted small-text">{{ timeAgo(c.createdAt) }}</span>
            <span class="spacer" />
            <button class="small" :disabled="Boolean(deck.running)" @click="applyWholeDeck([c.id])">Apply</button>
            <button class="ghost small" :disabled="Boolean(deck.running)" @click="setDeckCommentStatus(c.id, 'resolved')">Resolve</button>
            <button class="ghost small" :disabled="Boolean(deck.running)" @click="deleteDeckComment(c.id)">✕</button>
          </div>
        </div>
        <button v-if="deckOpen.length > 1" class="primary" style="width: 100%" :disabled="Boolean(deck.running)" @click="applyWholeDeck()">Apply all {{ deckOpen.length }} deck comments together</button>

        <details v-if="deckClosed.length" class="comment-history" open>
          <summary>History ({{ deckClosed.length }}) · the AI reads this before every deck change</summary>
          <div v-for="c in deckClosed" :key="c.id" class="comment done">
            <div>{{ c.text }}</div>
            <div v-if="c.attachments.length" class="attach-row">
              <a v-for="a in c.attachments" :key="a" class="attach" :href="deckFileUrl(deck.id, a)" target="_blank"><img :src="deckFileUrl(deck.id, a)" alt="" /></a>
            </div>
            <div v-if="c.changes" class="changes">↳ {{ c.changes }}</div>
            <div v-if="c.diff" class="diff steps">{{ c.diff }}</div>
            <div class="row comment-actions">
              <span class="badge" :class="c.status === 'applied' ? 'done' : ''">{{ c.status }}</span>
              <span class="muted small-text">{{ timeAgo(c.appliedAt ?? c.createdAt) }}</span>
              <span class="spacer" />
              <button class="ghost small" :disabled="Boolean(deck.running)" @click="setDeckCommentStatus(c.id, 'open')">Reopen</button>
              <button class="ghost small" :disabled="Boolean(deck.running)" @click="deleteDeckComment(c.id)">✕</button>
            </div>
          </div>
        </details>
      </div>
    </aside>

    <Modal v-if="showRestyle" title="Restyle deck" @close="showRestyle = false">
      <p class="muted small-text">Switch the whole deck to another style. Content stays the same; colors, fonts, decoration and logo change.</p>
      <label class="field">
        <span>Style</span>
        <select v-model="restyleId"><option v-for="s in styleOptions" :key="s.id" :value="s.id">{{ s.name }}</option></select>
      </label>
      <label class="check"><input v-model="fixDensity" type="checkbox" /> Apply the new style's bullet limits (extra bullets move to notes)</label>
      <template #footer>
        <button @click="showRestyle = false">Cancel</button>
        <button class="primary" :disabled="!restyleId || restyleId === deck.styleId" @click="restyle">Restyle</button>
      </template>
    </Modal>
  </div>
  <div v-else class="page">
    <p v-if="source.error.value" class="error-text">{{ source.error.value }}</p>
    <p v-else class="muted">Loading…</p>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 10px 20px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  flex: none;
}
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: var(--control-h);
  padding: 0 8px 0 4px;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-weight: 550;
}
.back-link:hover {
  background: rgba(21, 26, 40, 0.06);
  color: var(--text);
}
.toolbar button,
.toolbar .btn {
  height: 32px;
  padding: 0 12px;
  font-size: 13px;
}
.toolbar button.icon {
  width: 32px;
  padding: 0;
}
.tool-group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
}
.deck-title {
  width: 260px;
  min-width: 120px;
  flex: 0 1 auto;
  border-color: transparent;
  background: transparent;
  font-weight: 650;
  font-size: 16px;
}
.deck-title:hover {
  border-color: var(--border);
  background: var(--surface);
}
.busy {
  color: var(--warn);
  font-size: 12px;
  font-weight: 500;
}
.errors {
  background: var(--danger-soft);
  color: var(--danger);
  padding: 8px 20px;
  font-size: 13px;
  display: flex;
  gap: 16px;
}
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 210px 1fr 340px;
}
.rail {
  overflow: auto;
  padding: 14px;
  border-right: 1px solid var(--border);
  background: #eef0f5;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rail-item {
  position: relative;
  cursor: pointer;
}
.rail-item.dragging {
  opacity: 0.4;
}
.rail-num {
  font-size: 11px;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
}
.comment-count {
  margin-left: auto;
  background: #fff4dc;
  color: var(--warn);
  border-radius: 4px;
  padding: 0 6px;
  font-weight: 600;
}
.tab-count {
  display: inline-block;
  margin-left: 4px;
  background: var(--warn);
  color: white;
  border-radius: 4px;
  font-size: 10px;
  padding: 0 5px;
  line-height: 15px;
}
.comment {
  border: 1px solid var(--border);
  border-left: 3px solid var(--warn);
  border-radius: 3px;
  padding: 8px;
  margin-bottom: 8px;
  background: #fffdf7;
}
.comment.done {
  border-left-color: var(--ok);
  background: #f8faf9;
  font-size: 13px;
}
.comment-text {
  border: 0;
  padding: 0;
  min-height: 0;
  background: transparent;
  resize: vertical;
}
.comment-text:focus {
  outline: none;
  box-shadow: none;
}
.comment-actions {
  gap: 4px;
  margin-top: 6px;
}
.attach-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0;
}
.attach {
  position: relative;
  width: 64px;
  height: 48px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border);
  display: block;
}
.attach img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.attach button {
  position: absolute;
  top: 0;
  right: 0;
  background: white;
  padding: 0 4px;
  font-size: 10px;
}
.btn.disabled {
  opacity: 0.5;
  pointer-events: none;
}
.icon-ph {
  aspect-ratio: 1;
  border: 2px dashed var(--border);
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--muted);
}
.stage-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 1100px;
}
.element-panel {
  border-bottom: 1px solid var(--border);
  padding: 12px 14px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.size-row {
  display: grid;
  grid-template-columns: 90px 1fr 44px;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  margin-bottom: 6px;
}
.size-row input {
  padding: 0;
}
.pct {
  text-align: right;
  color: var(--muted);
}
.card-image-row {
  border-top: 1px solid var(--border);
  padding: 8px 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.design {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.swatch-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.swatch-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid rgba(0, 0, 0, 0.2);
}
.swatch-btn.on {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}
.swatch-btn.default {
  background: white;
  font-size: 11px;
  color: var(--muted);
}
.logo-preview {
  height: 32px;
  max-width: 90px;
  object-fit: contain;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: repeating-conic-gradient(#f0f0f0 0 25%, white 0 50%) 0 0 / 10px 10px;
}
.changes {
  margin-top: 4px;
  color: var(--ok);
  font-size: 12px;
}
.deck-drawer {
  position: fixed;
  top: calc(var(--topbar-h) + var(--editor-bar-h));
  right: 0;
  bottom: 0;
  width: 420px;
  max-width: 100vw;
  background: white;
  border-left: 1px solid var(--border);
  box-shadow: -8px 0 24px rgba(0, 0, 0, 0.08);
  z-index: 60;
  display: flex;
  flex-direction: column;
}
.deck-drawer header {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.deck-drawer h2 {
  margin: 0;
}
.drawer-body {
  flex: 1;
  overflow: auto;
  padding: 14px 16px;
}
.busy-note {
  color: var(--warn);
  font-weight: 500;
  font-size: 13px;
}
.diff.steps {
  white-space: pre-wrap;
}
.diff {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
  font-family: ui-monospace, monospace;
}
.kind {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  background: var(--brand-soft);
  color: var(--brand);
  border-radius: 4px;
  padding: 0 5px;
  margin-right: 6px;
}
.comment-history {
  margin-top: 16px;
  font-size: 13px;
}
.comment-history summary {
  cursor: pointer;
  color: var(--muted);
  margin-bottom: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
}
.rail-thumb {
  border: 2px solid transparent;
  border-radius: 4px;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
  pointer-events: none;
}
.rail-item.active .rail-thumb {
  border-color: var(--brand);
}
.rail-actions {
  position: absolute;
  top: 14px;
  right: 2px;
  display: none;
  gap: 2px;
}
.rail-item:hover .rail-actions {
  display: flex;
}
.rail-actions button {
  background: white;
  padding: 1px 5px;
}
.add-slide {
  border-style: dashed;
}
.stage {
  overflow: auto;
  padding: 28px;
  background: #f1f2f7;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.canvas-wrap {
  width: 100%;
  max-width: 1100px;
  box-shadow: var(--shadow-md);
  border-radius: 3px;
  overflow: hidden;
  background: white;
}
.center {
  text-align: center;
}
.side {
  border-left: 1px solid var(--border);
  background: white;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.tabs {
  display: flex;
  border-bottom: 1px solid var(--border);
}
.tabs button {
  flex: 1;
  height: 42px;
  border: 0;
  border-radius: 0;
  border-bottom: 2px solid transparent;
  box-shadow: none;
  background: transparent;
  text-transform: capitalize;
  font-size: 13px;
  padding: 0 4px;
  color: var(--text-2);
}
.tabs button.on {
  border-bottom-color: var(--brand);
  color: var(--brand);
}
.tab-body {
  flex: 1;
  overflow: auto;
  padding: 14px;
}
.usage {
  padding: 8px 14px;
  border-top: 1px solid var(--border);
}
.layout-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.layout-btn {
  font-size: 12px;
  justify-content: flex-start;
}
.layout-btn.on {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--brand);
}
.layout-btn.off {
  opacity: 0.55;
}
.row.wrap {
  flex-wrap: wrap;
  gap: 6px;
}
.history {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.hist img {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
  border-radius: 4px;
  border: 2px solid transparent;
  cursor: pointer;
  display: block;
}
.hist.on img {
  border-color: var(--brand);
  cursor: default;
}
.ref {
  width: 100%;
  font-size: 11px;
}
.ref.on {
  color: var(--brand);
}
.presenter {
  position: fixed;
  inset: 0;
  background: black;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
}
.presenter.notes {
  justify-content: flex-start;
  gap: 24px;
  padding: 24px;
}
.presenter-panel {
  flex: 1;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: #e6e8eb;
  min-width: 0;
}
.timer {
  font: 600 40px/1 var(--ui-font);
  font-variant-numeric: tabular-nums;
}
.present-notes {
  flex: 1;
  overflow: auto;
  font-size: 20px;
  line-height: 1.6;
  white-space: pre-wrap;
}
.next-label {
  font-size: 12px;
  color: #9aa3ad;
  margin-bottom: 6px;
}
.next {
  width: 60%;
}
.present-count {
  position: absolute;
  bottom: 12px;
  right: 16px;
  color: rgba(255, 255, 255, 0.5);
  font-size: 12px;
}
</style>
