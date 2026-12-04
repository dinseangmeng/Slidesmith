<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, type ImageModel, type KeyCheck, type ProviderId, type ProviderInfo, type PublicSettings, type TextModel } from "@/api.ts";
import ModelSelect from "@/components/ModelSelect.vue";

const settings = ref<PublicSettings | null>(null);
const apiKey = ref("");
const textModels = ref<TextModel[]>([]);
const imageModels = ref<ImageModel[]>([]);
const loadingModels = ref(true);
const modelsError = ref("");
const saving = ref(false);
const message = ref("");
const error = ref("");
const credits = ref<{ total: number; used: number; remaining: number } | null>(null);
const providers = ref<ProviderInfo[]>([]);
const savedProvider = ref<ProviderId | null>(null);
const checking = ref(false);
const keyNote = ref("");

const keyFields: Record<ProviderId, "openrouterApiKey" | "googleApiKey" | "anthropicApiKey" | "rayuApiKey"> = { openrouter: "openrouterApiKey", google: "googleApiKey", anthropic: "anthropicApiKey", rayu: "rayuApiKey" };
const provider = computed(() => providers.value.find((p) => p.id === settings.value?.aiProvider) ?? null);
const currentKey = computed(() => (settings.value ? settings.value[keyFields[settings.value.aiProvider]] : null));

function changeProvider() {
  if (!settings.value || !provider.value) return;
  apiKey.value = "";
  keyNote.value = "";
  textModels.value = [];
  imageModels.value = [];
  if (settings.value.aiProvider === savedProvider.value) return load();
  const d = provider.value.defaults;
  settings.value.textModel = d.textModel;
  settings.value.styleModel = d.styleModel;
  settings.value.supervisorModel = d.supervisorModel;
  settings.value.imageModel = d.imageModel ?? "";
  settings.value.visualMode = provider.value.supportsImages && d.imageModel ? "image" : "svg";
}

async function checkKey() {
  if (!settings.value) return;
  checking.value = true;
  keyNote.value = "";
  try {
    const res = await api.post<KeyCheck>("/settings/check-key", { provider: settings.value.aiProvider, apiKey: apiKey.value });
    textModels.value = res.textModels.map((m) => ({ ...m, contextLength: null, pricing: {} }));
    imageModels.value = res.imageModels.map((m) => ({ ...m, description: "", acceptsImages: false, supportedParameters: {} }));
    keyNote.value = `Key works. ${res.textModels.length} models available.`;
  } catch (e) {
    keyNote.value = (e as Error).message;
  } finally {
    checking.value = false;
  }
}

const priceHint = (m: TextModel) => {
  const p = Number(m.pricing.prompt);
  const c = Number(m.pricing.completion);
  if (!Number.isFinite(p) || !Number.isFinite(c)) return m.acceptsImages ? "vision" : "";
  return `${m.acceptsImages ? "vision · " : ""}$${(p * 1e6).toFixed(2)} / $${(c * 1e6).toFixed(2)} per M`;
};

const textOptions = computed(() => textModels.value.map((m) => ({ id: m.id, name: m.name, hint: priceHint(m) })));
const visionOptions = computed(() => textModels.value.filter((m) => m.acceptsImages).map((m) => ({ id: m.id, name: m.name, hint: priceHint(m) })));
const imageOptions = computed(() =>
  imageModels.value.map((m) => ({ id: m.id, name: m.name, hint: Object.keys(m.supportedParameters).filter((k) => k !== "n").join(", ") })),
);

async function load() {
  loadingModels.value = true;
  modelsError.value = "";
  if (!providers.value.length) providers.value = await api.get<ProviderInfo[]>("/providers");
  settings.value = await api.get<PublicSettings>("/settings");
  savedProvider.value = settings.value.aiProvider;
  api.get<typeof credits.value>("/credits").then((c) => (credits.value = c)).catch(() => {});
  try {
    const [t, i] = await Promise.all([api.get<TextModel[]>("/models/text"), api.get<ImageModel[]>("/models/image")]);
    textModels.value = t;
    imageModels.value = i;
  } catch (e) {
    modelsError.value = (e as Error).message;
  } finally {
    loadingModels.value = false;
  }
}

async function save() {
  if (!settings.value) return;
  saving.value = true;
  message.value = "";
  error.value = "";
  try {
    const res = await api.put<PublicSettings & { errors: string[] }>("/settings", {
      aiProvider: settings.value.aiProvider,
      ...(apiKey.value.trim() ? { [keyFields[settings.value.aiProvider]]: apiKey.value.trim() } : {}),
      visualMode: settings.value.visualMode,
      supervisorModel: settings.value.supervisorModel,
      useSupervisor: settings.value.useSupervisor,
      supervisorMaxSteps: settings.value.supervisorMaxSteps,
      supervisorAutoContinue: settings.value.supervisorAutoContinue,
      styleModel: settings.value.styleModel,
      textModel: settings.value.textModel,
      imageModel: settings.value.imageModel,
      imageConcurrency: settings.value.imageConcurrency,
      useExemplarsAsImageReferences: settings.value.useExemplarsAsImageReferences,
    });
    settings.value = res;
    savedProvider.value = res.aiProvider;
    apiKey.value = "";
    if (res.errors.length) error.value = res.errors.join("; ");
    else message.value = "Settings saved";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page narrow">
    <div class="page-head">
      <div>
        <h1>Settings</h1>
        <p class="page-sub">AI provider, keys and models for this Slidesmith.</p>
      </div>
      <button class="primary" :disabled="saving || !settings" @click="save">{{ saving ? "Saving…" : "Save changes" }}</button>
    </div>
    <p v-if="message" class="notice ok-notice">{{ message }}</p>
    <p v-if="error" class="notice error">{{ error }}</p>
    <template v-if="settings">
      <section class="panel">
        <h2>AI provider</h2>
        <label class="field">
          <span>Provider</span>
          <select v-model="settings.aiProvider" @change="changeProvider">
            <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ provider?.label }} API key</span>
          <div class="key-row">
            <input v-model="apiKey" type="password" autocomplete="off" :placeholder="currentKey ? `Current: ${currentKey} (leave empty to keep)` : provider?.keyPrefixHint" />
            <button type="button" :disabled="checking || (!apiKey.trim() && !currentKey)" @click="checkKey">{{ checking ? "Checking…" : "Check key" }}</button>
          </div>
        </label>
        <p v-if="keyNote" class="small-text" :class="keyNote.startsWith('Key works') ? 'muted' : 'error-text'">{{ keyNote }}</p>
        <p class="muted small-text">Keys are stored in data/settings.json on this machine and override the .env values. <a v-if="provider" :href="provider.keyUrl" target="_blank" rel="noopener">Get a {{ provider.label }} key</a></p>
        <p v-if="credits && settings.aiProvider === 'openrouter'" class="small-text" :class="credits.remaining < 1 ? 'error-text' : 'muted'">
          Balance: <strong>${{ credits.remaining.toFixed(2) }}</strong> left (used ${{ credits.used.toFixed(2) }} of ${{ credits.total.toFixed(2) }}) ·
          <a href="https://openrouter.ai/settings/credits" target="_blank" rel="noopener">Add credits</a>
        </p>
      </section>

      <section class="panel">
        <h2>Models</h2>
        <p v-if="modelsError" class="error-text small-text">Could not load the model list: {{ modelsError }}. You can still type a model id.</p>
        <label class="field">
          <span>Supervisor (runs the assistant, plans and checks every change; needs tool use and image input)</span>
          <ModelSelect v-model="settings.supervisorModel" :options="visionOptions" :loading="loadingModels" />
        </label>
        <div class="row" style="margin-bottom: 12px">
          <label class="check"><input v-model="settings.useSupervisor" type="checkbox" /> Send comments and AI-tab requests through the supervisor</label>
          <span class="spacer" />
          <label class="row small-text">Max steps <input v-model.number="settings.supervisorMaxSteps" type="number" min="4" max="60" style="width: 70px" /></label>
        </div>
        <label class="check">
          <input v-model="settings.supervisorAutoContinue" type="checkbox" />
          Keep going on its own when Max steps runs out
          <span class="muted small-text hint">Off: the assistant stops and asks you to continue. On: it continues by itself for up to 4 more rounds of Max steps, then asks.</span>
        </label>
        <label class="field">
          <span>Style analysis (needs image input)</span>
          <ModelSelect v-model="settings.styleModel" :options="visionOptions" :loading="loadingModels" />
        </label>
        <label class="field">
          <span>Writer (outline, slides; the supervisor delegates slide rewrites here)</span>
          <ModelSelect v-model="settings.textModel" :options="textOptions" :loading="loadingModels" />
        </label>
      </section>

      <section class="panel">
        <h2>Pictures and icons</h2>
        <label class="check">
          <input v-model="settings.visualMode" type="radio" value="image" :disabled="!provider?.supportsImages" />
          Image model (PNG pictures)<span v-if="!provider?.supportsImages" class="muted small-text"> · not available with {{ provider?.label }}</span>
        </label>
        <label v-if="settings.visualMode === 'image'" class="field indent">
          <span>Image model (the supervisor delegates pictures and icons here)</span>
          <ModelSelect v-model="settings.imageModel" :options="imageOptions" :loading="loadingModels" />
        </label>
        <label class="check">
          <input v-model="settings.visualMode" type="radio" value="svg" />
          SVG drawn by the writer model (one model for everything, stays vector in PowerPoint)
        </label>
        <label class="field">
          <span>Concurrent requests</span>
          <input v-model.number="settings.imageConcurrency" type="number" min="1" max="8" style="width: 100px" />
        </label>
        <label class="check">
          <input v-model="settings.useExemplarsAsImageReferences" type="checkbox" />
          Send exemplar slide pages as image references
        </label>
        <p class="muted small-text">Off by default: slide pages contain text the image model may copy. Image style references uploaded on a style are always preferred.</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.panel {
  margin-bottom: 20px;
}
.ok-notice {
  background: var(--ok-soft);
  color: var(--ok);
}
.notice {
  margin: 0 0 16px;
}
.key-row {
  display: flex;
  gap: 8px;
}
.key-row input {
  flex: 1;
}
.indent {
  margin-left: 26px;
}
.check {
  margin-bottom: 8px;
}
.hint {
  display: block;
  margin-top: 2px;
}
</style>
