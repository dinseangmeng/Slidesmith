<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { DecorFlags, LayoutId, StyleProfile } from "@server/types.ts";
import { LAYOUT_IDS } from "@server/types.ts";
import { deriveDecor } from "@shared/geometry.ts";
import { api, styleFileUrl, type PublicSettings, type StyleRecord, type TextModel } from "@/api.ts";
import ColorField from "@/components/ColorField.vue";
import ModelSelect from "@/components/ModelSelect.vue";
import TagInput from "@/components/TagInput.vue";
import { fontStack, loadFonts } from "@/fonts.ts";
import StylePreview from "@/slides/StylePreview.vue";

const props = defineProps<{ id: string }>();
const router = useRouter();

const record = ref<StyleRecord | null>(null);
const draft = ref<StyleProfile | null>(null);
const savedJson = ref("");
const loadError = ref("");
const saveErrors = ref<string[]>([]);
const saving = ref(false);
const savedAt = ref("");
const showReanalyze = ref(false);
const reanalyzeModel = ref("");
const reingest = ref(false);
const textModels = ref<TextModel[]>([]);
const modelsLoading = ref(false);
const actionError = ref("");
let timer: number | undefined;

const PALETTE_KEYS: (keyof StyleProfile["palette"])[] = ["primary", "secondary", "accent", "background", "surface", "text", "mutedText"];
const FONT_SAMPLE = "ប្រព័ន្ធគ្រប់គ្រង · Management system";
const DECOR_KEYS: (keyof DecorFlags)[] = ["topBar", "sideBar", "bottomBar", "cornerShape", "wash", "waves"];

const processing = computed(() => record.value?.meta.status === "processing" || record.value?.running);
const dirty = computed(() => draft.value !== null && JSON.stringify(draft.value) !== savedJson.value);
const pages = computed(() => (record.value?.ingest ?? []).flatMap((f) => f.pages));
const logoCandidates = computed(() => {
  const list = (record.value?.ingest ?? []).flatMap((f) => f.facts?.logoCandidates.map((c) => c.file) ?? []);
  if (draft.value?.logo.file && !list.includes(draft.value.logo.file)) list.unshift(draft.value.logo.file);
  return [...new Set(list)];
});
const visionModels = computed(() => textModels.value.filter((m) => m.acceptsImages).map((m) => ({ id: m.id, name: m.name })));
const derivedDecor = computed(() => (draft.value ? deriveDecor({ decoration: draft.value.decoration, decorFlags: null }) : null));

async function load() {
  try {
    const rec = await api.get<StyleRecord>(`/styles/${props.id}`);
    record.value = rec;
    loadError.value = "";
    if (rec.profile && (!dirty.value || !draft.value)) {
      draft.value = structuredClone({ ...rec.profile, decorFlags: rec.profile.decorFlags ?? null });
      savedJson.value = JSON.stringify(draft.value);
    }
  } catch (e) {
    loadError.value = (e as Error).message;
  }
  window.clearTimeout(timer);
  if (processing.value) timer = window.setTimeout(load, 2000);
}

async function save() {
  if (!draft.value) return;
  saving.value = true;
  saveErrors.value = [];
  try {
    const res = await api.put<{ profile: StyleProfile; errors: string[] }>(`/styles/${props.id}/profile`, draft.value);
    saveErrors.value = res.errors;
    draft.value = structuredClone({ ...res.profile, decorFlags: res.profile.decorFlags ?? null });
    savedJson.value = JSON.stringify(draft.value);
    savedAt.value = new Date().toLocaleTimeString();
    if (record.value) record.value.meta.name = res.profile.name;
  } catch (e) {
    saveErrors.value = [(e as Error).message];
  } finally {
    saving.value = false;
  }
}

function revert() {
  draft.value = JSON.parse(savedJson.value);
}

async function openReanalyze() {
  showReanalyze.value = true;
  if (!reanalyzeModel.value) {
    try {
      reanalyzeModel.value = (await api.get<PublicSettings>("/settings")).styleModel;
    } catch {
      reanalyzeModel.value = "";
    }
  }
  if (!textModels.value.length) {
    modelsLoading.value = true;
    try {
      textModels.value = await api.get<TextModel[]>("/models/text");
    } catch {
      textModels.value = [];
    } finally {
      modelsLoading.value = false;
    }
  }
}

async function reanalyze(ai: boolean) {
  actionError.value = "";
  try {
    await api.post(`/styles/${props.id}/analyze`, { model: reanalyzeModel.value || undefined, reingest: reingest.value, ai });
    showReanalyze.value = false;
    draft.value = null;
    await load();
  } catch (e) {
    actionError.value = (e as Error).message;
  }
}

async function remove() {
  if (!confirm(`Delete style "${record.value?.meta.name}"? This removes its files from disk.`)) return;
  await api.del(`/styles/${props.id}`);
  router.push("/styles");
}

function toggleExemplar(image: string) {
  if (!draft.value) return;
  const list = draft.value.exemplarPages;
  draft.value.exemplarPages = list.includes(image) ? list.filter((p) => p !== image) : [...list, image].slice(-6);
}

function layoutEntry(id: LayoutId) {
  return draft.value?.layouts.find((l) => l.id === id) ?? null;
}

function toggleLayout(id: LayoutId) {
  if (!draft.value) return;
  if (layoutEntry(id)) draft.value.layouts = draft.value.layouts.filter((l) => l.id !== id);
  else draft.value.layouts = [...draft.value.layouts, { id, description: "", frequency: "sometimes" }];
}

async function uploadLogo(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file || !draft.value) return;
  const form = new FormData();
  form.set("file", file, file.name);
  try {
    const res = await api.post<{ file: string }>(`/styles/${props.id}/media`, form);
    draft.value.logo = { ...draft.value.logo, file: res.file, present: true, position: draft.value.logo.position === "none" ? "top-right" : draft.value.logo.position };
  } catch (err) {
    actionError.value = (err as Error).message;
  }
}

async function uploadImageRefs(e: Event) {
  const files = Array.from((e.target as HTMLInputElement).files ?? []);
  (e.target as HTMLInputElement).value = "";
  for (const file of files) {
    const form = new FormData();
    form.set("file", file, file.name);
    try {
      const refs = await api.post<string[]>(`/styles/${props.id}/image-refs`, form);
      if (record.value) record.value.imageRefs = refs;
    } catch (err) {
      actionError.value = (err as Error).message;
    }
  }
}

async function removeImageRef(path: string) {
  const refs = await api.del<string[]>(`/styles/${props.id}/image-refs/${encodeURIComponent(path.split("/").pop()!)}`);
  if (record.value) record.value.imageRefs = refs;
}

function setDecorOverride(on: boolean) {
  if (!draft.value) return;
  draft.value.decorFlags = on ? { ...(derivedDecor.value ?? { topBar: false, sideBar: false, bottomBar: false, cornerShape: false }) } : null;
}

watch(
  () => draft.value?.fonts,
  (f) => f && loadFonts([f.heading, f.body, f.khmerHeading, f.khmerBody]),
  { deep: true, immediate: true },
);

function beforeUnload(e: BeforeUnloadEvent) {
  if (dirty.value) e.preventDefault();
}

onMounted(() => {
  load();
  window.addEventListener("beforeunload", beforeUnload);
});
onBeforeUnmount(() => {
  window.clearTimeout(timer);
  window.removeEventListener("beforeunload", beforeUnload);
});
</script>

<template>
  <div class="editor-page">
    <p v-if="loadError" class="error-text pad">{{ loadError }}</p>
    <template v-if="record">
      <div class="page-head pad">
        <div class="row">
          <RouterLink to="/styles" class="muted">Styles</RouterLink>
          <span class="muted">/</span>
          <h1>{{ record.meta.name }}</h1>
          <span class="badge" :class="record.meta.status">{{ processing ? "processing" : record.meta.status }}</span>
        </div>
        <div class="row">
          <span v-if="savedAt && !dirty" class="saved-indicator">Saved {{ savedAt }}</span>
          <span v-if="dirty" class="saved-indicator">Unsaved changes</span>
          <button v-if="dirty" @click="revert">Revert</button>
          <button class="primary" :disabled="!dirty || saving || !draft" @click="save">{{ saving ? "Saving…" : "Save" }}</button>
        </div>
      </div>
      <ul v-if="saveErrors.length" class="warnings pad-x">
        <li v-for="(e, i) in saveErrors" :key="i">{{ e }}</li>
      </ul>
      <p v-if="actionError" class="error-text pad-x">{{ actionError }}</p>
      <p v-if="record.meta.error" class="error-text pad-x">{{ record.meta.error }}</p>

      <div class="columns">
        <aside class="left">
          <section v-if="record.meta.preset" class="panel">
            <h2>From the style library</h2>
            <p class="muted">This style has no reference files. Change its colours, fonts and layouts on the right, or create a new style from your own template to match your brand exactly.</p>
          </section>
          <section v-else class="panel">
            <div class="row">
              <h2>Reference pages</h2>
              <span class="spacer" />
              <span class="muted small-text">Click to mark exemplars</span>
            </div>
            <div v-if="processing && !pages.length" class="muted">Processing references…</div>
            <div class="thumbs">
              <button
                v-for="p in pages"
                :key="p.image"
                class="thumb"
                :class="{ on: draft?.exemplarPages.includes(p.image) }"
                :title="`${p.sourceFile} p.${p.pageNumber}${p.layoutName ? ' · ' + p.layoutName : ''}`"
                @click="toggleExemplar(p.image)"
              >
                <img :src="styleFileUrl(id, p.image)" alt="" loading="lazy" />
                <span v-if="draft?.exemplarPages.includes(p.image)" class="star">★ {{ draft.exemplarPages.indexOf(p.image) + 1 }}</span>
              </button>
            </div>
          </section>

          <section class="panel">
            <h2>Logo</h2>
            <div class="logos">
              <button v-for="file in logoCandidates" :key="file" class="logo-option" :class="{ on: draft?.logo.file === file }" @click="draft && (draft.logo = { ...draft.logo, file, present: true })">
                <img :src="styleFileUrl(id, file)" alt="" />
              </button>
              <button v-if="draft?.logo.file" class="logo-option none" @click="draft && (draft.logo = { ...draft.logo, file: null, present: false })">No logo</button>
            </div>
            <div class="row">
              <label class="btn">
                Upload logo
                <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg" hidden @change="uploadLogo" />
              </label>
              <select v-if="draft" v-model="draft.logo.position">
                <option v-for="p in ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center', 'none']" :key="p" :value="p">{{ p }}</option>
              </select>
            </div>
          </section>

          <section class="panel">
            <h2>Image style references</h2>
            <p class="muted small-text">Optional pictures that show the look you want for generated images. Used instead of exemplar pages when present.</p>
            <div class="thumbs small">
              <div v-for="r in record.imageRefs" :key="r" class="thumb">
                <img :src="styleFileUrl(id, r)" alt="" />
                <button class="ghost small remove" @click="removeImageRef(r)">✕</button>
              </div>
            </div>
            <label class="btn">
              Add images
              <input type="file" accept=".png,.jpg,.jpeg,.webp" multiple hidden @change="uploadImageRefs" />
            </label>
          </section>

          <section v-if="record.meta.warnings.length" class="panel">
            <h2>Warnings</h2>
            <ul class="warnings">
              <li v-for="(w, i) in record.meta.warnings" :key="i">{{ w }}</li>
            </ul>
          </section>

          <section class="panel">
            <div class="row">
              <button v-if="!record.meta.preset" :disabled="processing" @click="openReanalyze">Re-analyze…</button>
              <span class="spacer" />
              <button class="danger" @click="remove">Delete style</button>
            </div>
            <div v-if="showReanalyze" class="reanalyze">
              <label class="field">
                <span>Vision model</span>
                <ModelSelect v-model="reanalyzeModel" :options="visionModels" :loading="modelsLoading" />
              </label>
              <label class="check"><input v-model="reingest" type="checkbox" /> Re-render pages from the source files</label>
              <p class="muted small-text">Re-analyzing replaces the profile. Unsaved edits are lost.</p>
              <div class="row">
                <button class="primary" @click="reanalyze(true)">Run analysis</button>
                <button @click="reanalyze(false)">Draft from file data only</button>
                <button class="ghost" @click="showReanalyze = false">Cancel</button>
              </div>
            </div>
          </section>
        </aside>

        <div v-if="draft" class="right">
          <section class="panel">
            <h2>Preview</h2>
            <StylePreview :profile="draft" :style-id="id" />
          </section>

          <section class="panel">
            <label class="field"><span>Name</span><input v-model="draft.name" /></label>
            <label class="field"><span>Summary</span><textarea v-model="draft.summary" rows="2" /></label>
            <label class="field">
              <span>Aspect</span>
              <select v-model="draft.aspect"><option>16:9</option><option>4:3</option><option>other</option></select>
            </label>
          </section>

          <section class="panel">
            <h2>Palette</h2>
            <div class="palette">
              <ColorField v-for="k in PALETTE_KEYS" :key="k" v-model="draft.palette[k]" :label="k" />
            </div>
          </section>

          <section class="panel">
            <h2>Fonts</h2>
            <div class="grid2">
              <label class="field">
                <span>Heading</span><input v-model="draft.fonts.heading" />
                <div class="font-sample heading" :style="{ fontFamily: fontStack(draft.fonts.heading, draft.fonts.khmerHeading) }">{{ FONT_SAMPLE }}</div>
              </label>
              <label class="field">
                <span>Body</span><input v-model="draft.fonts.body" />
                <div class="font-sample" :style="{ fontFamily: fontStack(draft.fonts.body, draft.fonts.khmerBody) }">{{ FONT_SAMPLE }}</div>
              </label>
              <label class="field">
                <span>Khmer heading</span><input :value="draft.fonts.khmerHeading ?? ''" @input="draft.fonts.khmerHeading = ($event.target as HTMLInputElement).value || null" />
                <div class="font-sample heading" :style="{ fontFamily: fontStack(draft.fonts.khmerHeading) }">{{ FONT_SAMPLE }}</div>
              </label>
              <label class="field">
                <span>Khmer body</span><input :value="draft.fonts.khmerBody ?? ''" @input="draft.fonts.khmerBody = ($event.target as HTMLInputElement).value || null" />
                <div class="font-sample" :style="{ fontFamily: fontStack(draft.fonts.khmerBody) }">{{ FONT_SAMPLE }}</div>
              </label>
            </div>
            <p v-if="draft.fonts.alsoUsed.length" class="muted small-text">Also used: {{ draft.fonts.alsoUsed.join(", ") }}</p>
          </section>

          <section class="panel">
            <h2>Typography</h2>
            <div class="grid2">
              <label class="field"><span>Title size</span><select v-model="draft.typography.titleSize"><option v-for="v in ['small', 'medium', 'large', 'huge']" :key="v">{{ v }}</option></select></label>
              <label class="field"><span>Title case</span><select v-model="draft.typography.titleCase"><option v-for="v in ['sentence', 'title', 'upper']" :key="v">{{ v }}</option></select></label>
              <label class="field"><span>Alignment</span><select v-model="draft.typography.alignment"><option v-for="v in ['left', 'center', 'mixed']" :key="v">{{ v }}</option></select></label>
              <label class="field"><span>Weight</span><select v-model="draft.typography.weight"><option v-for="v in ['light', 'regular', 'bold']" :key="v">{{ v }}</option></select></label>
            </div>
          </section>

          <section class="panel">
            <h2>Layouts</h2>
            <div class="chips">
              <span v-for="l in LAYOUT_IDS" :key="l" class="chip" :class="{ on: layoutEntry(l) }" @click="toggleLayout(l)">{{ l }}</span>
            </div>
            <div v-for="entry in draft.layouts" :key="entry.id" class="layout-row">
              <strong>{{ entry.id }}</strong>
              <select v-model="entry.frequency"><option>often</option><option>sometimes</option><option>rare</option></select>
              <input v-model="entry.description" placeholder="Structure description" />
            </div>
          </section>

          <section class="panel">
            <h2>Density</h2>
            <div class="grid3">
              <label class="field"><span>Level</span><select v-model="draft.density.level"><option v-for="v in ['minimal', 'low', 'medium', 'high']" :key="v">{{ v }}</option></select></label>
              <label class="field"><span>Max bullets</span><input v-model.number="draft.density.maxBullets" type="number" min="1" max="12" /></label>
              <label class="field"><span>Max words per bullet</span><input v-model.number="draft.density.maxWordsPerBullet" type="number" min="2" max="40" /></label>
            </div>
            <label class="check"><input v-model="draft.density.usesFullSentences" type="checkbox" /> Uses full sentences</label>
          </section>

          <section class="panel">
            <h2>Tone</h2>
            <label class="field"><span>Voice</span><input v-model="draft.tone.voice" /></label>
            <label class="field"><span>Languages</span><TagInput v-model="draft.tone.languages" placeholder="km, en, fr…" /></label>
            <label class="check"><input v-model="draft.tone.bilingualTitles" type="checkbox" /> Bilingual titles</label>
            <label class="field" style="margin-top: 12px"><span>Notes</span><textarea v-model="draft.tone.notes" rows="2" /></label>
          </section>

          <section class="panel">
            <h2>Imagery</h2>
            <div class="grid2">
              <label class="field"><span>Usage</span><select v-model="draft.imagery.usage"><option v-for="v in ['none', 'light', 'moderate', 'heavy']" :key="v">{{ v }}</option></select></label>
              <label class="field"><span>Text overlay</span><select v-model="draft.imagery.textOverlay"><option v-for="v in ['none', 'dark-scrim', 'light-scrim', 'side-panel']" :key="v">{{ v }}</option></select></label>
            </div>
            <label class="field"><span>Style (image prompt fragment)</span><textarea v-model="draft.imagery.style" rows="3" /></label>
            <label class="field"><span>Subjects</span><TagInput v-model="draft.imagery.subjects" /></label>
            <label class="field"><span>Avoid</span><TagInput v-model="draft.imagery.avoid" /></label>
          </section>

          <section class="panel">
            <h2>Decoration</h2>
            <label class="field"><span>Background</span><input v-model="draft.decoration.background" /></label>
            <label class="field"><span>Shapes</span><input v-model="draft.decoration.shapes" /></label>
            <label class="field"><span>Accents</span><input v-model="draft.decoration.accents" /></label>
            <label class="check"><input type="checkbox" :checked="draft.decorFlags !== null && draft.decorFlags !== undefined" @change="setDecorOverride(($event.target as HTMLInputElement).checked)" /> Set slide decoration manually</label>
            <div class="chips" style="margin-top: 8px">
              <template v-if="draft.decorFlags">
                <span v-for="k in DECOR_KEYS" :key="k" class="chip" :class="{ on: draft.decorFlags[k] }" @click="draft.decorFlags![k] = !draft.decorFlags![k]">{{ k }}</span>
              </template>
              <template v-else-if="derivedDecor">
                <span v-for="k in DECOR_KEYS" :key="k" class="chip" :class="{ on: derivedDecor[k] }" style="cursor: default">{{ k }}</span>
                <span class="muted small-text">derived from the description</span>
              </template>
            </div>
          </section>

          <section class="panel">
            <h2>Do nots</h2>
            <TagInput v-model="draft.doNots" placeholder="e.g. no gradients" />
          </section>

          <section class="panel">
            <h2>Design rules</h2>
            <p class="muted small-text">
              Learned from the reference deck.
              <template v-if="draft.rules.metrics"> Measured on {{ draft.rules.metrics.sampledPages }} page{{ draft.rules.metrics.sampledPages === 1 ? "" : "s" }} and applied to every slide.</template>
              <template v-else> No measurements yet, sizes and margins use the style defaults.</template>
            </p>
            <div v-if="draft.rules.metrics" class="rule-metrics">
              <span class="badge">title {{ draft.rules.metrics.titlePt }}pt</span>
              <span class="badge">body {{ draft.rules.metrics.bodyPt }}pt</span>
              <span class="badge">line {{ draft.rules.metrics.lineHeight }}x</span>
              <span class="badge">{{ draft.rules.metrics.columns }} col</span>
              <span class="badge">{{ draft.rules.metrics.bulletGlyph }} bullets</span>
              <span class="badge">margin {{ draft.rules.metrics.marginLeftPt }}/{{ draft.rules.metrics.marginTopPt }}pt</span>
            </div>
            <label class="field"><span>Typography</span><textarea v-model="draft.rules.typography" rows="2" /></label>
            <label class="field"><span>Title placement</span><textarea v-model="draft.rules.titlePlacement" rows="2" /></label>
            <label class="field"><span>Spacing and grid</span><textarea v-model="draft.rules.spacing" rows="2" /></label>
            <label class="field"><span>Bullets</span><textarea v-model="draft.rules.bulletStyle" rows="2" /></label>
            <label class="field"><span>Big numbers</span><textarea v-model="draft.rules.numberStyle" rows="2" /></label>
            <label class="field"><span>Images</span><textarea v-model="draft.rules.imageStyle" rows="2" /></label>
            <label class="field"><span>Colour roles</span><TagInput v-model="draft.rules.colorRoles" placeholder="e.g. primary: slide titles" /></label>
            <label class="field"><span>Hard constraints</span><TagInput v-model="draft.rules.constraints" placeholder="e.g. never centre body text" /></label>
          </section>

          <p class="muted small-text">Provenance: {{ draft.provenance.model }} · fonts from {{ draft.provenance.fontsFrom }}<span v-if="draft.provenance.colorsSnapped.length"> · snapped {{ draft.provenance.colorsSnapped.join("; ") }}</span></p>
        </div>
        <div v-else class="right">
          <div class="empty">{{ processing ? "Analyzing references… the profile appears here when ready." : "No profile yet." }}</div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.editor-page {
  max-width: 1400px;
  margin: 0 auto;
}
.pad {
  padding: 20px 24px 0;
}
.pad-x {
  padding: 0 24px;
}
.page-head h1 {
  font-size: 20px;
}
.columns {
  display: grid;
  grid-template-columns: minmax(300px, 400px) 1fr;
  gap: 20px;
  padding: 16px 24px 40px;
  align-items: start;
}
.left,
.right {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.left {
  position: sticky;
  top: 16px;
}
.thumbs {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  max-height: 420px;
  overflow: auto;
}
.thumbs.small {
  grid-template-columns: repeat(3, 1fr);
  margin-bottom: 10px;
}
.thumb {
  position: relative;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 3px;
  overflow: hidden;
  background: #eef0f3;
  aspect-ratio: 16 / 9;
}
.thumb.on {
  border-color: var(--brand);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.star {
  position: absolute;
  top: 4px;
  left: 4px;
  background: var(--brand);
  color: white;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
}
.remove {
  position: absolute;
  top: 2px;
  right: 2px;
  background: white;
}
.logos {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.logo-option {
  width: 96px;
  height: 56px;
  padding: 4px;
  background: repeating-conic-gradient(#f0f0f0 0 25%, white 0 50%) 0 0 / 12px 12px;
}
.logo-option.on {
  border-color: var(--brand);
  box-shadow: 0 0 0 2px var(--brand-soft);
}
.logo-option img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.logo-option.none {
  background: white;
  font-size: 12px;
}
.reanalyze {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.palette {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 0 12px;
}
.font-sample {
  font-size: 18px;
  padding: 6px 0;
  line-height: 1.6;
}
.font-sample.heading {
  font-weight: 700;
}
.rule-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 4px 0 12px;
}
.layout-row {
  display: grid;
  grid-template-columns: 110px 120px 1fr;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
  font-size: 13px;
}
</style>
