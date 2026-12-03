<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { OutlineItem } from "@server/deck/types.ts";
import { LAYOUT_IDS, type LayoutId } from "@server/types.ts";
import { LAYOUT_CONTRACT } from "@shared/contract.ts";
import { api } from "@/api.ts";
import { describeProgress, useDeckSource, type DeckWithJob } from "@/useDeck.ts";

const props = defineProps<{ id: string }>();
const router = useRouter();
const deck = ref<DeckWithJob | null>(null);
const outline = ref<OutlineItem[]>([]);
const savedJson = ref("[]");
const saving = ref(false);
const actionError = ref("");
const instructions = ref("");
const showRegenerate = ref(false);
const dragIndex = ref<number | null>(null);
let saveTimer: number | undefined;

const source = useDeckSource(
  () => props.id,
  (d) => {
    deck.value = d;
    const serverJson = JSON.stringify(d.outline);
    const localDirty = JSON.stringify(outline.value) !== savedJson.value;
    if (!localDirty || d.status === "outlined" || d.running === "outline") {
      outline.value = structuredClone(d.outline);
      savedJson.value = serverJson;
    }
    if (!instructions.value) instructions.value = d.instructions;
  },
);

const styleLayouts = computed(() => new Set<LayoutId>(["title", "section", "closing", ...(source.style.value?.profile?.layouts.map((l) => l.id) ?? [])]));
const busy = computed(() => Boolean(deck.value?.running));
const dirty = computed(() => JSON.stringify(outline.value) !== savedJson.value);
const status = computed(() => describeProgress(source.progress.value, deck.value?.running ?? null));
const hasSlides = computed(() => (deck.value?.slides.length ?? 0) > 0);

watch(
  outline,
  () => {
    if (!dirty.value || busy.value) return;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 800);
  },
  { deep: true },
);

async function save() {
  if (!dirty.value) return;
  saving.value = true;
  try {
    const snapshot = JSON.stringify(outline.value);
    const res = await api.put<{ deck: DeckWithJob }>(`/decks/${props.id}`, { outline: outline.value });
    savedJson.value = snapshot;
    deck.value = res.deck;
  } catch (e) {
    actionError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

function newId() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}

function addAfter(i: number) {
  outline.value.splice(i + 1, 0, { id: newId(), layout: "bullets", title: "New slide", keyPoints: [], needsImage: false });
}

function remove(i: number) {
  outline.value.splice(i, 1);
}

function setLayout(item: OutlineItem, layout: LayoutId) {
  item.layout = layout;
  if (LAYOUT_CONTRACT[layout].imageRequired) item.needsImage = true;
  if (!LAYOUT_CONTRACT[layout].imageSlot) item.needsImage = false;
}

function points(item: OutlineItem) {
  return item.keyPoints.join("\n");
}

function setPoints(item: OutlineItem, value: string) {
  item.keyPoints = value.split("\n").map((l) => l.trim()).filter(Boolean);
}

function onDrop(i: number) {
  if (dragIndex.value === null || dragIndex.value === i) return;
  const [item] = outline.value.splice(dragIndex.value, 1);
  outline.value.splice(i, 0, item!);
  dragIndex.value = null;
}

async function regenerate() {
  actionError.value = "";
  if (hasSlides.value && !confirm("Re-planning replaces the outline. Existing slides stay until you write again. Continue?")) return;
  try {
    await api.post(`/decks/${props.id}/outline`, { instructions: instructions.value });
    showRegenerate.value = false;
    source.markRunning();
    await source.reload();
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}

async function write() {
  actionError.value = "";
  try {
    window.clearTimeout(saveTimer);
    await save();
    if (hasSlides.value && !confirm("Rewrite all unlocked slides from this outline? Locked slides are kept.")) return;
    await api.post(`/decks/${props.id}/write`, {});
    router.push(`/decks/${props.id}`);
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}

onMounted(source.start);
</script>

<template>
  <div class="page narrow">
    <template v-if="deck">
      <div class="page-head">
        <div>
          <div class="row small-text">
            <RouterLink to="/decks" class="muted">Decks</RouterLink>
            <span class="muted">/</span>
            <span class="muted">Outline</span>
          </div>
          <h1>{{ deck.title }}</h1>
        </div>
        <div class="row">
          <span class="saved-indicator">{{ saving ? "Saving…" : dirty ? "Unsaved" : "Saved" }}</span>
          <RouterLink v-if="hasSlides" :to="`/decks/${id}`" class="btn">Open editor</RouterLink>
          <button :disabled="busy" @click="showRegenerate = !showRegenerate">Re-plan…</button>
          <button class="primary" :disabled="busy || !outline.length" @click="write">{{ hasSlides ? "Rewrite slides" : "Write slides" }}</button>
        </div>
      </div>

      <div v-if="status" class="progress-banner">{{ status }}</div>
      <p v-if="deck.error" class="error-text">{{ deck.error }}</p>
      <p v-if="actionError" class="error-text">{{ actionError }}</p>
      <details v-if="deck.issues.length" class="issues">
        <summary>{{ deck.issues.length }} adjustment(s) made to the model output</summary>
        <ul class="warnings">
          <li v-for="(issue, i) in deck.issues" :key="i">{{ issue }}</li>
        </ul>
      </details>

      <div v-if="showRegenerate" class="panel regen">
        <label class="field"><span>Instructions for the new outline</span><textarea v-model="instructions" rows="3" /></label>
        <div class="row">
          <button class="primary" @click="regenerate">Plan again</button>
          <button class="ghost" @click="showRegenerate = false">Cancel</button>
        </div>
      </div>

      <div v-if="!outline.length && !busy" class="empty">
        No outline yet.
        <button class="primary" style="margin-left: 8px" @click="regenerate">Plan the outline</button>
      </div>

      <ol class="outline">
        <li
          v-for="(item, i) in outline"
          :key="item.id"
          class="item panel"
          :class="{ dragging: dragIndex === i }"
          @dragover.prevent
          @drop="onDrop(i)"
        >
          <div class="num" draggable="true" title="Drag to reorder" @dragstart="dragIndex = i" @dragend="dragIndex = null">{{ i + 1 }}</div>
          <div class="fields">
            <div class="row">
              <input v-model="item.title" class="title-input" :disabled="busy" />
              <select :value="item.layout" :disabled="busy" @change="setLayout(item, ($event.target as HTMLSelectElement).value as LayoutId)">
                <option v-for="l in LAYOUT_IDS" :key="l" :value="l">{{ l }}{{ styleLayouts.has(l) ? "" : " (not in style)" }}</option>
              </select>
              <label class="check small-text" :class="{ muted: !LAYOUT_CONTRACT[item.layout].imageSlot }">
                <input v-model="item.needsImage" type="checkbox" :disabled="busy || !LAYOUT_CONTRACT[item.layout].imageSlot || LAYOUT_CONTRACT[item.layout].imageRequired" />
                Image
              </label>
            </div>
            <textarea :value="points(item)" rows="2" :disabled="busy" placeholder="Key points, one per line" @change="setPoints(item, ($event.target as HTMLTextAreaElement).value)" />
          </div>
          <div class="actions">
            <button class="ghost small" title="Add slide after" :disabled="busy" @click="addAfter(i)">＋</button>
            <button class="ghost small" title="Remove" :disabled="busy" @click="remove(i)">✕</button>
          </div>
        </li>
      </ol>
      <button v-if="outline.length" :disabled="busy" @click="addAfter(outline.length - 1)">Add slide</button>
    </template>
    <p v-else-if="source.error.value" class="error-text">{{ source.error.value }}</p>
  </div>
</template>

<style scoped>
.narrow {
  max-width: 920px;
}
.page-head h1 {
  font-size: 20px;
}
.progress-banner {
  background: #fff4dc;
  color: var(--warn);
  padding: 10px 14px;
  border-radius: 4px;
  margin-bottom: 12px;
  font-weight: 500;
}
.issues {
  margin-bottom: 12px;
  font-size: 12px;
}
.regen {
  margin-bottom: 16px;
}
.outline {
  list-style: none;
  padding: 0;
  margin: 0 0 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.item {
  display: grid;
  grid-template-columns: 32px 1fr auto;
  gap: 12px;
  padding: 12px;
}
.item.dragging {
  opacity: 0.4;
}
.num {
  font-weight: 700;
  color: var(--muted);
  padding-top: 7px;
  text-align: center;
  cursor: grab;
}
.fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fields select {
  width: 200px;
}
.title-input {
  font-weight: 600;
}
.actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
