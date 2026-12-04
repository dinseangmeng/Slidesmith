<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import GettingStarted from "@/components/GettingStarted.vue";
import { useRoute, useRouter } from "vue-router";
import type { Deck, DeckLanguage } from "@server/deck/types.ts";
import type { StyleMeta } from "@server/types.ts";
import { api, type PublicSettings, type StyleRecord } from "@/api.ts";
import DropZone from "@/components/DropZone.vue";
import Icon from "@/components/Icon.vue";
import Modal from "@/components/Modal.vue";
import SlideCanvas from "@/slides/SlideCanvas.vue";

type DeckRow = Deck & { running?: string | null; workerAlive?: boolean };

const SOURCE_ACCEPT = ".pdf,.docx,.pptx,.txt,.md,.markdown";

const router = useRouter();
const route = useRoute();
const decks = ref<DeckRow[]>([]);
const styles = ref<Record<string, StyleRecord>>({});
const styleMetas = ref<StyleMeta[]>([]);
const loading = ref(true);
const error = ref("");
const showNew = ref(false);
const creating = ref(false);
const createError = ref("");
const hasKey = ref(true);
const showPaste = ref(false);
const workerAlive = ref(true);
let timer: number | undefined;

const form = ref({
  title: "",
  description: "",
  styleId: "",
  language: "km+en" as DeckLanguage,
  aspect: "16:9" as "16:9" | "4:3",
  text: "",
  files: [] as File[],
});

const readyStyles = computed(() => styleMetas.value.filter((s) => s.status === "analyzed" || s.status === "ingested"));
const selectedPalette = computed(() => {
  const profile = styles.value[form.value.styleId]?.profile;
  return profile ? Object.values(profile.palette).slice(0, 6) : [];
});
const canCreate = computed(() => Boolean(form.value.title.trim() && form.value.description.trim() && form.value.styleId) && !creating.value);

async function load() {
  try {
    const [d, s] = await Promise.all([api.get<DeckRow[]>("/decks"), api.get<StyleMeta[]>("/styles")]);
    decks.value = d;
    if (d.length && typeof d[0]!.workerAlive === "boolean") workerAlive.value = d[0]!.workerAlive;
    styleMetas.value = s;
    const needed = [...new Set(d.map((x) => x.styleId))].filter((id) => !styles.value[id]);
    const records = await Promise.all(needed.map((id) => api.get<StyleRecord>(`/styles/${id}`).catch(() => null)));
    needed.forEach((id, i) => {
      const r = records[i];
      if (r) styles.value = { ...styles.value, [id]: r };
    });
    error.value = "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
  window.clearTimeout(timer);
  if (decks.value.some((d) => ["outlining", "writing", "imaging"].includes(d.status))) timer = window.setTimeout(load, 3000);
}

async function applyStyleDefaults() {
  const id = form.value.styleId;
  if (!id) return;
  const rec = styles.value[id] ?? (await api.get<StyleRecord>(`/styles/${id}`).catch(() => null));
  if (!rec?.profile) return;
  styles.value = { ...styles.value, [id]: rec };
  const langs = rec.profile.tone.languages.map((l) => l.toLowerCase());
  const km = langs.some((l) => l.startsWith("km"));
  const en = langs.some((l) => l.startsWith("en"));
  form.value.language = km && en ? "km+en" : km ? "km" : langs.some((l) => l.startsWith("fr")) ? (en ? "fr+en" : "fr") : "en";
  form.value.aspect = rec.profile.aspect === "4:3" ? "4:3" : "16:9";
}

function openNew() {
  showNew.value = true;
  createError.value = "";
  if (!form.value.styleId && readyStyles.value[0]) {
    form.value.styleId = readyStyles.value[0].id;
    applyStyleDefaults();
  }
  api.get<PublicSettings>("/settings").then((s) => (hasKey.value = s.hasApiKey)).catch(() => {});
}

async function createWithAssistant() {
  creating.value = true;
  createError.value = "";
  try {
    const f = form.value;
    const body = new FormData();
    body.set("title", f.title.trim());
    body.set("styleId", f.styleId);
    body.set("language", f.language);
    body.set("aspect", f.aspect);
    body.set("instructions", f.description.trim());
    body.set("text", f.text.trim());
    body.set("quick", "true");
    for (const file of f.files) body.append("files", file, file.name);
    const deck = await api.post<Deck>("/decks", body);
    showNew.value = false;
    form.value = { ...form.value, title: "", description: "", text: "", files: [] };
    showPaste.value = false;
    router.push({ path: `/decks/${deck.id}`, query: hasKey.value ? { assistant: "1", start: "1" } : { assistant: "1" } });
  } catch (e) {
    createError.value = (e as Error).message;
  } finally {
    creating.value = false;
  }
}

async function remove(d: DeckRow) {
  if (!confirm(`Delete deck "${d.title}"? Its files, images and exports are removed from disk.`)) return;
  try {
    await api.del(`/decks/${d.id}`);
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function open(d: DeckRow) {
  router.push(d.slides.length ? `/decks/${d.id}` : `/decks/${d.id}/outline`);
}

function updated(d: DeckRow): string {
  return new Date(d.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function openFromQuery() {
  if (!route.query.new || loading.value) return;
  router.replace({ path: "/decks" });
  if (readyStyles.value.length) openNew();
  else if (styleMetas.value.length) error.value = "Your style is still being analyzed. Try again in a minute.";
  else router.push("/styles?new=1");
}

onMounted(async () => {
  await load();
  openFromQuery();
});
watch(() => route.query.new, openFromQuery);
onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Decks</h1>
        <p class="page-sub">{{ decks.length ? `${decks.length} deck${decks.length === 1 ? "" : "s"} in your workspace` : "Your presentations live here." }}</p>
      </div>
      <button class="primary" :disabled="!readyStyles.length && !loading" :title="readyStyles.length ? '' : 'Create a style first'" @click="openNew"><Icon name="plus" :size="17" /> New deck</button>
    </div>
    <GettingStarted />
    <p v-if="error" class="notice error">{{ error }}</p>
    <p v-if="!workerAlive" class="notice error">
      No job worker is running, so new decks, slides, images, exports and the assistant will wait in the queue. Start one with <code>bun run worker</code>, or restart the server with <code>bun run dev</code>.
    </p>

    <div v-if="loading" class="cards">
      <div v-for="n in 3" :key="n" class="skeleton-card"><div class="skeleton-thumb" /><div class="skeleton-line" /><div class="skeleton-line short" /></div>
    </div>

    <div v-else-if="!decks.length" class="empty">
      <span class="empty-icon"><Icon name="decks" :size="26" /></span>
      <template v-if="readyStyles.length">
        <h2>Create your first deck</h2>
        <p>Give it a name, describe what you need and add your documents. The assistant builds the slides in your brand style.</p>
        <button class="primary" @click="openNew"><Icon name="sparkles" :size="17" /> New deck</button>
      </template>
      <template v-else>
        <h2>Start with a style</h2>
        <p>A style teaches the app your brand from a reference deck or PDF. Every new deck uses one.</p>
        <RouterLink to="/styles" class="btn primary">Create a style</RouterLink>
        <p class="muted">or <RouterLink to="/styles#library">pick a ready-made one from the library</RouterLink></p>
      </template>
    </div>

    <div v-else class="cards">
      <div v-for="d in decks" :key="d.id" class="card deck-card" @click="open(d)">
        <div class="thumb">
          <SlideCanvas v-if="d.slides[0] && styles[d.styleId]?.profile" :slide="d.slides[0]" :profile="styles[d.styleId]!.profile!" :aspect="d.aspect" :style-id="d.styleId" :deck-id="d.id" :measure="false" :show-image-placeholder-text="false" />
          <div v-else class="thumb-empty">{{ d.outline.length ? `${d.outline.length} slides outlined` : "No slides yet" }}</div>
        </div>
        <button class="delete-button icon small" title="Delete deck" aria-label="Delete deck" @click.stop="remove(d)"><Icon name="trash" :size="15" /></button>
        <div class="body">
          <div class="row">
            <strong class="title" :title="d.title">{{ d.title }}</strong>
            <span class="badge" :class="d.status">{{ d.status }}</span>
          </div>
          <div class="meta">{{ d.slides.length || d.outline.length }} slides · {{ styles[d.styleId]?.meta.name ?? d.styleId }} · {{ updated(d) }}</div>
        </div>
      </div>
    </div>

    <Modal v-if="showNew" title="New deck" subtitle="Tell the assistant what to build. It reads your documents and writes the slides." @close="showNew = false">
      <label class="field">
        <span>Name</span>
        <input v-model="form.title" autofocus placeholder="e.g. HIS rollout results" maxlength="120" />
      </label>
      <label class="field">
        <span>Description</span>
        <textarea v-model="form.description" rows="5" placeholder="Who is it for, what should they take away, how long, tone, language. For example: a 10 minute update for the ministry board on the HIS rollout: results by province, budget used, risks and next steps. Khmer and English, formal." />
      </label>
      <div class="field">
        <span class="field-label">Context documents</span>
        <DropZone v-model="form.files" :accept="SOURCE_ACCEPT" title="Drop documents here or click to browse" hint="PDF, Word, PowerPoint, text or Markdown. The assistant reads them as source material." />
        <button v-if="!showPaste" type="button" class="link-button" @click="showPaste = true">Or paste text instead</button>
        <textarea v-else v-model="form.text" rows="4" placeholder="Paste notes, a report, an email…" />
      </div>
      <label class="field">
        <span>Style</span>
        <div class="style-row">
          <select v-model="form.styleId" @change="applyStyleDefaults">
            <option v-for="s in readyStyles" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <span v-if="selectedPalette.length" class="swatches"><span v-for="(hex, i) in selectedPalette" :key="i" class="swatch" :style="{ background: hex }" :title="hex" /></span>
        </div>
      </label>
      <p v-if="!hasKey" class="notice error">The AI key is not set on this server, so the assistant can't write slides. You can still create the deck and edit it by hand.</p>
      <p v-if="createError" class="notice error">{{ createError }}</p>
      <template #footer>
        <span class="spacer" />
        <button @click="showNew = false">Cancel</button>
        <button class="primary" :disabled="!canCreate" @click="createWithAssistant"><Icon name="sparkles" :size="17" /> {{ creating ? "Creating…" : "Create deck with assistant" }}</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.deck-card .thumb {
  position: relative;
}
.thumb-empty {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-size: 13px;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 650;
}
.meta {
  color: var(--muted);
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.delete-button {
  position: absolute;
  top: 10px;
  right: 10px;
  opacity: 0;
  background: rgba(255, 255, 255, 0.95);
  color: var(--danger);
  transition: opacity 0.12s;
}
.deck-card:hover .delete-button,
.delete-button:focus-visible {
  opacity: 1;
}
.skeleton-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}
.skeleton-thumb {
  aspect-ratio: 16 / 9;
  background: linear-gradient(90deg, #eceef4, #f5f6fa, #eceef4);
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite linear;
}
.skeleton-line {
  height: 12px;
  margin: 0 16px;
  border-radius: 3px;
  background: #eceef4;
}
.skeleton-line.short {
  width: 45%;
}
@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}
.link-button {
  align-self: flex-start;
  height: auto;
  padding: 0;
  border: none;
  background: none;
  box-shadow: none;
  color: var(--brand);
  font-weight: 550;
  margin-top: 8px;
}
.link-button:hover:not(:disabled) {
  background: none;
  text-decoration: underline;
}
.style-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.notice {
  margin: 0 0 12px;
}
:deep(.modal-body .field) {
  margin-bottom: 18px;
}
:deep(.modal-body .field textarea) {
  margin-top: 0;
}
</style>
