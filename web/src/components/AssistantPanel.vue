<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { Deck, DeckSource } from "@server/deck/types.ts";
import { api, deckFileUrl } from "@/api.ts";
import type { AgentEntry } from "@/useDeck.ts";
import CommentComposer from "./CommentComposer.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ deckId: string; running: string | null; workerAlive?: boolean; entries: AgentEntry[]; supervisorModel: string | null }>();
const emit = defineEmits<{ close: []; loaded: [entries: AgentEntry[]]; started: [] }>();

const sending = ref(false);
const error = ref("");
const showSteps = ref(true);
const list = ref<HTMLElement | null>(null);
const sources = ref<DeckSource[]>([]);
const showDocs = ref(true);
const docsBusy = ref(false);
const docsError = ref("");
const dragging = ref(false);
const pasted = ref("");
const showPaste = ref(false);
const SOURCE_ACCEPT = ".pdf,.docx,.pptx,.txt,.md,.markdown";
const busy = computed(() => props.running === "agent" || sending.value);
const stalled = computed(() => props.running === "agent" && props.workerAlive === false);

type Turn = { user: AgentEntry | null; steps: AgentEntry[]; answer: AgentEntry | null };

const turns = computed<Turn[]>(() => {
  const out: Turn[] = [];
  let cur: Turn | null = null;
  for (const e of props.entries) {
    if (e.role === "user") {
      cur = { user: e, steps: [], answer: null };
      out.push(cur);
    } else {
      if (!cur) {
        cur = { user: null, steps: [], answer: null };
        out.push(cur);
      }
      if (e.role === "assistant") cur.answer = e;
      else cur.steps.push(e);
    }
  }
  return out;
});

async function loadSources() {
  try {
    sources.value = (await api.get<Deck>(`/decks/${props.deckId}`)).sources;
  } catch (e) {
    docsError.value = (e as Error).message;
  }
}

async function addDocs(files: File[], text = "") {
  if (!files.length && !text.trim()) return;
  docsBusy.value = true;
  docsError.value = "";
  try {
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    if (text.trim()) form.set("text", text);
    sources.value = (await api.post<Deck>(`/decks/${props.deckId}/sources`, form)).sources;
    pasted.value = "";
    showPaste.value = false;
  } catch (e) {
    docsError.value = (e as Error).message;
  } finally {
    docsBusy.value = false;
  }
}

function onDocsPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  addDocs(Array.from(input.files ?? []));
  input.value = "";
}

function onDocsDropped(e: DragEvent) {
  dragging.value = false;
  addDocs(Array.from(e.dataTransfer?.files ?? []));
}

async function removeDoc(file: string) {
  docsBusy.value = true;
  docsError.value = "";
  try {
    sources.value = (await api.del<Deck>(`/decks/${props.deckId}/sources/${encodeURIComponent(file)}`)).sources;
  } catch (e) {
    docsError.value = (e as Error).message;
  } finally {
    docsBusy.value = false;
  }
}

async function load() {
  try {
    const res = await api.get<{ transcript: AgentEntry[] }>(`/decks/${props.deckId}/agent`);
    emit("loaded", res.transcript);
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function send(payload: { text: string; files: File[]; apply: boolean }) {
  error.value = "";
  sending.value = true;
  try {
    let attachments: string[] = [];
    if (payload.files.length) {
      const form = new FormData();
      for (const f of payload.files) form.append("files", f, f.name);
      attachments = (await api.post<{ files: string[] }>(`/decks/${props.deckId}/attachments`, form)).files;
    }
    await api.post(`/decks/${props.deckId}/agent`, { message: payload.text, attachments });
    emit("started");
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    sending.value = false;
  }
}

async function stop() {
  await api.post(`/decks/${props.deckId}/agent/stop`, {}).catch(() => {});
}

async function clear() {
  if (!confirm("Clear the conversation? The assistant forgets earlier messages (slide histories are kept).")) return;
  try {
    await api.post(`/decks/${props.deckId}/agent/clear`, {});
    emit("loaded", []);
  } catch (e) {
    error.value = (e as Error).message;
  }
}

watch(
  () => props.entries.length,
  () => nextTick(() => list.value?.scrollTo({ top: list.value.scrollHeight, behavior: "smooth" })),
);

onMounted(loadSources);
onMounted(load);
</script>

<template>
  <aside class="assistant">
    <header class="row">
      <span class="head-icon"><Icon name="sparkles" :size="18" /></span>
      <div class="head-text">
        <h2>Assistant</h2>
        <div class="muted small-text" :title="supervisorModel ? `Supervisor model: ${supervisorModel}` : ''">Builds and edits your slides</div>
      </div>
      <span class="spacer" />
      <label class="check small-text"><input v-model="showSteps" type="checkbox" /> Steps</label>
      <button class="ghost small" :disabled="busy" title="Clear conversation" @click="clear">Clear</button>
      <button class="ghost small icon" aria-label="Close assistant" @click="emit('close')"><Icon name="x" :size="17" /></button>
    </header>
    <section class="docs-zone" :class="{ dragging }" @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false" @drop.prevent="onDocsDropped">
      <div class="row">
        <button class="ghost small docs-toggle" @click="showDocs = !showDocs">{{ showDocs ? "▾" : "▸" }} Reference documents ({{ sources.length }})</button>
        <span class="spacer" />
        <label class="btn small" :class="{ disabled: docsBusy }">
          + Add files
          <input type="file" multiple :accept="SOURCE_ACCEPT" hidden :disabled="docsBusy" @change="onDocsPicked" />
        </label>
        <button class="ghost small" @click="showPaste = !showPaste; showDocs = true">Paste text</button>
      </div>
      <template v-if="showDocs">
        <p v-if="!sources.length" class="muted small-text">Drop PDF, Word, PowerPoint, text or Markdown files here. The assistant reads them as context when it builds or changes slides.</p>
        <ul v-else class="docs-list">
          <li v-for="s in sources" :key="s.file">
            <span class="doc-name" :title="s.file">{{ s.file }}</span>
            <span class="muted small-text">{{ s.kind }} · {{ s.chars.toLocaleString() }} chars</span>
            <button class="ghost small danger" :disabled="docsBusy" title="Remove from context" @click="removeDoc(s.file)">✕</button>
          </li>
        </ul>
        <div v-if="showPaste" class="paste-box">
          <textarea v-model="pasted" rows="4" placeholder="Paste notes, a report, an email…" />
          <button class="small primary" :disabled="docsBusy || !pasted.trim()" @click="addDocs([], pasted)">Add text</button>
        </div>
      </template>
      <p v-if="docsError" class="error-text small-text">{{ docsError }}</p>
    </section>
    <div ref="list" class="messages">
      <div v-if="!turns.length" class="muted small-text intro">
        Tell the assistant what you want. It plans the work, sends jobs to the writer and image agents, checks the results by looking at the slides, and reports back.
        <ul>
          <li>"Slide 3: make it a 2×3 grid of cards with icons"</li>
          <li>"Translate everything to Khmer except technical terms"</li>
          <li>"Add page numbers bottom right except first and last slide"</li>
          <li>"Check every slide for overflow and fix it"</li>
        </ul>
      </div>
      <div v-for="(t, i) in turns" :key="i" class="turn">
        <div v-if="t.user" class="bubble user">
          {{ t.user.text }}
          <div v-if="t.user.attachments?.length" class="atts">
            <img v-for="a in t.user.attachments" :key="a" :src="deckFileUrl(deckId, a)" alt="" />
          </div>
        </div>
        <div v-if="showSteps && t.steps.length" class="steps">
          <div v-for="(s, j) in t.steps" :key="j" class="step" :class="{ result: s.text.startsWith('→'), error: s.role === 'error', note: !s.tool && s.role === 'step' }">{{ s.text }}</div>
        </div>
        <div v-if="t.answer" class="bubble answer">{{ t.answer.text }}</div>
        <div v-else-if="i === turns.length - 1 && running === 'agent'" class="working">{{ stalled ? "Waiting for a job worker to pick this up…" : "Working…" }} {{ t.steps.filter((s) => s.tool && !s.text.startsWith("→")).length }} step(s)</div>
      </div>
    </div>
    <footer>
      <p v-if="error" class="error-text small-text">{{ error }}</p>
      <CommentComposer placeholder="Ask the assistant… (⌘Enter to send)" :disabled="busy" :busy="busy" apply-label="Send" @submit="(p) => send({ ...p, apply: true })" />
      <p v-if="stalled" class="error-text small-text">
        This request is queued but no job worker is running, so the assistant cannot start. Start one with <code>bun run worker</code> (or restart with <code>bun run dev</code>), then send the message again.
      </p>
      <button v-if="running === 'agent'" class="danger small" style="margin-top: 6px" @click="stop">■ Stop</button>
    </footer>
  </aside>
</template>

<style scoped>
.assistant {
  position: fixed;
  top: calc(var(--topbar-h) + var(--editor-bar-h));
  right: 0;
  bottom: 0;
  width: 440px;
  max-width: 100vw;
  background: var(--surface);
  border-left: 1px solid var(--border);
  box-shadow: -12px 0 32px rgba(21, 26, 40, 0.1);
  z-index: 61;
  display: flex;
  flex-direction: column;
}
header {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  gap: 10px;
}
header h2 {
  margin: 0;
  font-size: 16px;
}
.head-icon {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand);
}
.head-text {
  line-height: 1.3;
}
.messages {
  flex: 1;
  overflow: auto;
  padding: 16px;
  background: #fafbfd;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.intro ul {
  padding-left: 18px;
}
.turn {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bubble {
  padding: 10px 13px;
  border-radius: 6px;
  white-space: pre-wrap;
  font-size: 13px;
  line-height: 1.5;
}
.bubble.user {
  align-self: flex-end;
  background: var(--brand);
  color: white;
  max-width: 85%;
}
.bubble.answer {
  background: var(--surface);
  border: 1px solid var(--border);
  max-width: 95%;
}
.atts {
  display: flex;
  gap: 4px;
  margin-top: 6px;
}
.atts img {
  width: 48px;
  height: 36px;
  object-fit: cover;
  border-radius: 3px;
}
.steps {
  border-left: 2px solid var(--border);
  padding-left: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.step {
  font: 11px/1.4 ui-monospace, monospace;
  color: #3b4652;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.step.result {
  color: var(--muted);
}
.step.note {
  font-family: var(--ui-font);
  font-style: italic;
}
.step.error {
  color: var(--danger);
}
.working {
  color: var(--warn);
  font-size: 12px;
}
footer {
  border-top: 1px solid var(--border);
  padding: 12px 16px 14px;
  background: var(--surface);
}
.docs-zone {
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.docs-zone.dragging {
  background: rgba(37, 99, 235, 0.08);
  outline: 2px dashed var(--accent, #2563eb);
  outline-offset: -4px;
}
.docs-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  max-height: 140px;
  overflow-y: auto;
}
.docs-list li {
  display: flex;
  align-items: center;
  gap: 8px;
}
.doc-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.paste-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}
.paste-box textarea {
  width: 100%;
}
</style>
