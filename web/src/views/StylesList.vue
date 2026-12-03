<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import GettingStarted from "@/components/GettingStarted.vue";
import { useRoute, useRouter } from "vue-router";
import type { StyleMeta, StyleProfile } from "@server/types.ts";
import type { Slide } from "@server/deck/types.ts";
import { sampleSlide } from "@shared/samples.ts";
import SlideCanvas from "@/slides/SlideCanvas.vue";
import { api, styleFileUrl, type PublicSettings, type StyleRecord } from "@/api.ts";
import DropZone from "@/components/DropZone.vue";
import Icon from "@/components/Icon.vue";
import Modal from "@/components/Modal.vue";

type Card = { meta: StyleMeta; record: StyleRecord | null };
type LibraryStyle = { id: string; name: string; description: string; profile: StyleProfile };

const router = useRouter();
const route = useRoute();
const cards = ref<Card[]>([]);
const loading = ref(true);
const error = ref("");
const showNew = ref(false);
const name = ref("");
const files = ref<File[]>([]);
const useAi = ref(true);
const hasKey = ref(false);
const creating = ref(false);
const createError = ref("");
const library = ref<LibraryStyle[]>([]);
const adding = ref("");
const libraryError = ref("");

const previewSlide: Slide = (() => {
  const slide = sampleSlide("title");
  slide.kicker = "NORTHWIND · 2026";
  slide.title = "Quarterly review";
  slide.subtitle = "Results, priorities and next steps";
  return slide;
})();

async function loadLibrary() {
  try {
    library.value = await api.get<LibraryStyle[]>("/styles/library");
  } catch {
    library.value = [];
  }
}

const addedPresets = computed(() => new Set(cards.value.map((c) => c.meta.preset).filter(Boolean)));

async function usePreset(preset: LibraryStyle) {
  adding.value = preset.id;
  libraryError.value = "";
  try {
    const meta = await api.post<StyleMeta>(`/styles/library/${preset.id}`);
    await load();
    router.push(`/styles/${meta.id}`);
  } catch (e) {
    libraryError.value = (e as Error).message;
  } finally {
    adding.value = "";
  }
}
let timer: number | undefined;

const ACCEPT = ".pdf,.pptx,.potx,.ppsx,.pptm,.ppt,.pps,.odp,.key,.png,.jpg,.jpeg,.webp";

async function load() {
  try {
    const metas = await api.get<StyleMeta[]>("/styles");
    const records = await Promise.all(metas.map((m) => api.get<StyleRecord>(`/styles/${m.id}`).catch(() => null)));
    cards.value = metas.map((meta, i) => ({ meta, record: records[i] ?? null }));
    error.value = "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
  schedule();
}

function schedule() {
  window.clearTimeout(timer);
  if (cards.value.some((c) => c.meta.status === "processing")) timer = window.setTimeout(load, 2000);
}

const thumbOf = (c: Card) => {
  const first = c.record?.profile?.exemplarPages[0] ?? c.record?.ingest?.[0]?.pages[0]?.image;
  return first ? styleFileUrl(c.meta.id, first) : null;
};

const paletteOf = (c: Card) => (c.record?.profile ? Object.values(c.record.profile.palette) : []);

const canCreate = computed(() => name.value.trim() && files.value.length && !creating.value);

async function openNew() {
  showNew.value = true;
  createError.value = "";
  try {
    hasKey.value = (await api.get<PublicSettings>("/settings")).hasApiKey;
    useAi.value = hasKey.value;
  } catch {
    hasKey.value = false;
  }
}

async function create() {
  creating.value = true;
  createError.value = "";
  try {
    const form = new FormData();
    form.set("name", name.value.trim());
    form.set("ai", String(useAi.value));
    for (const f of files.value) form.append("files", f, f.name);
    const meta = await api.post<StyleMeta>("/styles", form);
    showNew.value = false;
    name.value = "";
    files.value = [];
    router.push(`/styles/${meta.id}`);
  } catch (e) {
    createError.value = (e as Error).message;
  } finally {
    creating.value = false;
  }
}

function openFromQuery() {
  if (!route.query.new || loading.value) return;
  router.replace({ path: "/styles" });
  openNew();
}

onMounted(async () => {
  loadLibrary();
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
        <h1>Styles</h1>
        <p class="page-sub">
          Upload your template, or start from a ready-made style in the library below.
        </p>
      </div>
      <button class="primary" @click="openNew"><Icon name="plus" :size="17" /> New style</button>
    </div>
    <GettingStarted />
    <p v-if="error" class="notice error">{{ error }}</p>

    <div v-if="loading" class="cards">
      <div v-for="n in 3" :key="n" class="skeleton-card"><div class="skeleton-thumb" /><div class="skeleton-line" /><div class="skeleton-line short" /></div>
    </div>

    <div v-else-if="!cards.length" class="empty">
      <span class="empty-icon"><Icon name="styles" :size="26" /></span>
      <h2>Create your first style</h2>
      <p>Upload a reference deck or PDF. The app learns the colors, fonts, layouts and logo, then writes new decks that match.</p>
      <button class="primary" @click="openNew"><Icon name="plus" :size="17" /> New style</button>
    </div>

    <div v-else class="cards">
      <RouterLink v-for="c in cards" :key="c.meta.id" :to="`/styles/${c.meta.id}`" class="card">
        <div class="thumb">
          <img v-if="thumbOf(c)" :src="thumbOf(c)!" alt="" loading="lazy" />
          <SlideCanvas v-else-if="c.record?.profile" :slide="previewSlide" :profile="c.record.profile" aspect="16:9" :measure="false" :show-image-placeholder-text="false" />
        </div>
        <div class="body">
          <div class="row">
            <strong class="style-name" :title="c.meta.name">{{ c.meta.name }}</strong>
            <span v-if="c.meta.preset" class="badge library-badge">library</span>
            <span v-else class="badge" :class="c.meta.status">{{ c.meta.status }}</span>
          </div>
          <div class="swatches">
            <span v-for="(hex, i) in paletteOf(c)" :key="i" class="swatch" :style="{ background: hex }" :title="hex" />
          </div>
          <div class="muted small-text sources">{{ c.meta.preset ? "Ready-made style, edit it to make it yours" : c.meta.sources.join(", ") }}</div>
        </div>
      </RouterLink>
    </div>

    <section id="library" class="library">
      <div class="library-head">
        <div>
          <h2>Style library</h2>
          <p class="muted">Ready-made styles. Use one as it is, or as a starting point and change the colours and fonts later.</p>
        </div>
      </div>
      <p v-if="libraryError" class="notice error">{{ libraryError }}</p>
      <div class="cards">
        <div v-for="preset in library" :key="preset.id" class="card library-card">
          <div class="thumb"><SlideCanvas :slide="previewSlide" :profile="preset.profile" aspect="16:9" :measure="false" :show-image-placeholder-text="false" /></div>
          <div class="body">
            <div class="row"><strong class="style-name">{{ preset.name }}</strong></div>
            <div class="swatches">
              <span v-for="(hex, i) in Object.values(preset.profile.palette)" :key="i" class="swatch" :style="{ background: hex }" :title="hex" />
            </div>
            <p class="muted small-text library-text">{{ preset.description }}</p>
            <button :class="addedPresets.has(preset.id) ? '' : 'primary'" :disabled="adding === preset.id" @click="usePreset(preset)">
              {{ adding === preset.id ? "Adding…" : addedPresets.has(preset.id) ? "Add another copy" : "Use this style" }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <Modal v-if="showNew" title="New style" subtitle="Upload reference slides. The app reads their colors, fonts, layouts and logo." @close="showNew = false">
      <label class="field">
        <span>Name</span>
        <input v-model="name" placeholder="e.g. Riverside formal" autofocus />
      </label>
      <div class="field">
        <span class="field-label">Reference files</span>
        <DropZone v-model="files" :accept="ACCEPT" title="Drop reference files here or click to browse" hint="PDF, PowerPoint, Keynote, ODP, PNG, JPG or WebP" />
      </div>
      <label class="check ai-check">
        <input v-model="useAi" type="checkbox" :disabled="!hasKey" />
        Use AI analysis
        <span v-if="!hasKey" class="muted small-text">(add an OpenRouter key in Settings)</span>
      </label>
      <p v-if="createError" class="notice error">{{ createError }}</p>
      <template #footer>
        <button @click="showNew = false">Cancel</button>
        <button class="primary" :disabled="!canCreate" @click="create">{{ creating ? "Uploading…" : "Create style" }}</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.library {
  margin-top: 40px;
}
.library-head h2 {
  margin: 0;
  font-size: 18px;
}
.library-head p {
  margin: 4px 0 16px;
}
.library-card .body {
  gap: 8px;
}
.library-text {
  margin: 0;
  min-height: 38px;
}
.library-card button {
  align-self: flex-start;
}
.library-badge {
  background: var(--brand-soft);
  color: var(--brand-ink);
}
.style-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 650;
}
.sources {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-check {
  margin: 4px 0 14px;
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
:deep(.modal-body .field) {
  margin-bottom: 18px;
}
</style>
