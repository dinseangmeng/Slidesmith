<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { KeyCheck, ProviderId, ProviderInfo, VisualMode } from "@/api.ts";
import { finishSetup } from "@/auth.ts";
import ModelSelect from "@/components/ModelSelect.vue";
import { loadSetupStatus, setupStatus } from "@/setup.ts";

const router = useRouter();

const step = ref(1);
const displayName = ref("");
const email = ref("");
const password = ref("");
const setupToken = ref("");

const providerId = ref<ProviderId>("openrouter");
const apiKey = ref("");
const checking = ref(false);
const keyCheck = ref<KeyCheck | null>(null);
const keyError = ref("");

const textModel = ref("");
const styleModel = ref("");
const supervisorModel = ref("");
const imageModel = ref("");
const visualMode = ref<VisualMode>("image");

const submitting = ref(false);
const error = ref("");

const providers = computed<ProviderInfo[]>(() => setupStatus.value?.providers ?? []);
const provider = computed(() => providers.value.find((p) => p.id === providerId.value) ?? null);
const tokenRequired = computed(() => Boolean(setupStatus.value?.tokenRequired));

const textOptions = computed(() => (keyCheck.value?.textModels ?? []).map((m) => ({ id: m.id, name: m.name, hint: m.acceptsImages ? "vision" : "" })));
const imageOptions = computed(() => (keyCheck.value?.imageModels ?? []).map((m) => ({ id: m.id, name: m.name })));

const accountReady = computed(() => email.value.includes("@") && password.value.length >= 8 && (!tokenRequired.value || setupToken.value.trim()));

const providerNotes: Record<ProviderId, string> = {
  openrouter: "One key for hundreds of models from many labs, including image models.",
  google: "Gemini models with your Google AI Studio key. Includes Imagen image models.",
  anthropic: "Claude models with your Claude API key. Visuals are drawn as SVG by Claude.",
  rayu: "Rayu gateway (OpenAI-compatible). Visuals are drawn as SVG by default.",
};

function applyDefaults() {
  const d = provider.value?.defaults;
  if (!d) return;
  textModel.value = d.textModel;
  styleModel.value = d.styleModel;
  supervisorModel.value = d.supervisorModel;
  imageModel.value = d.imageModel ?? "";
  visualMode.value = provider.value?.supportsImages && d.imageModel ? "image" : "svg";
}

watch(providerId, () => {
  keyCheck.value = null;
  keyError.value = "";
  apiKey.value = "";
  applyDefaults();
});

async function checkKey() {
  checking.value = true;
  keyError.value = "";
  keyCheck.value = null;
  try {
    const res = await fetch("/api/setup/check-key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: providerId.value, apiKey: apiKey.value, setupToken: setupToken.value }) });
    const body = (await res.json()) as KeyCheck & { error?: string };
    if (!res.ok || !body.ok) throw new Error(body.error ?? `Check failed (${res.status})`);
    keyCheck.value = body;
  } catch (e) {
    keyError.value = (e as Error).message;
  } finally {
    checking.value = false;
  }
}

async function submit() {
  submitting.value = true;
  error.value = "";
  try {
    await finishSetup({
      setupToken: setupToken.value,
      admin: { displayName: displayName.value, email: email.value, password: password.value },
      provider: providerId.value,
      apiKey: apiKey.value,
      textModel: textModel.value,
      styleModel: styleModel.value,
      supervisorModel: supervisorModel.value,
      imageModel: visualMode.value === "image" ? imageModel.value : "",
      visualMode: visualMode.value,
    });
    await loadSetupStatus(true);
    await router.replace("/styles");
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  await loadSetupStatus();
  applyDefaults();
});
</script>

<template>
  <div class="setup-screen">
    <div class="setup-box">
      <div class="setup-brand"><img class="setup-mark" src="/brand/icon.svg" alt="" /><span>Slidesmith</span></div>
      <h1 class="setup-title">Set up your Slidesmith server</h1>
      <p class="setup-sub">This runs once. You create the administrator account and connect an AI provider. You can change everything later in Settings.</p>

      <ol class="setup-steps">
        <li :class="{ active: step === 1, done: step > 1 }">Administrator</li>
        <li :class="{ active: step === 2, done: step > 2 }">AI provider</li>
        <li :class="{ active: step === 3 }">Visuals</li>
      </ol>

      <form v-if="step === 1" class="setup-form" @submit.prevent="step = 2">
        <label class="field"><span>Your name</span><input v-model="displayName" autocomplete="name" /></label>
        <label class="field"><span>Email</span><input v-model="email" type="email" autocomplete="email" required /></label>
        <label class="field"><span>Password (at least 8 characters)</span><input v-model="password" type="password" autocomplete="new-password" minlength="8" required /></label>
        <label v-if="tokenRequired" class="field">
          <span>Setup token</span>
          <input v-model="setupToken" autocomplete="off" required />
          <small class="muted">The SETUP_TOKEN value from the server's .env file.</small>
        </label>
        <div class="setup-actions"><span class="spacer" /><button class="primary" type="submit" :disabled="!accountReady">Next</button></div>
      </form>

      <form v-else-if="step === 2" class="setup-form" @submit.prevent="step = 3">
        <div class="provider-grid" role="radiogroup" aria-label="AI provider">
          <label v-for="p in providers" :key="p.id" class="provider-option" :class="{ selected: p.id === providerId }">
            <input v-model="providerId" type="radio" name="provider" :value="p.id" />
            <span class="provider-name">{{ p.label }}</span>
            <span class="provider-note">{{ providerNotes[p.id] }}</span>
          </label>
        </div>

        <label class="field">
          <span>{{ provider?.label }} API key</span>
          <div class="key-row">
            <input v-model="apiKey" type="password" autocomplete="off" :placeholder="provider?.keyPrefixHint" />
            <button type="button" :disabled="!apiKey.trim() || checking" @click="checkKey">{{ checking ? "Checking…" : "Check key" }}</button>
          </div>
          <small class="muted">Get a key at <a :href="provider?.keyUrl" target="_blank" rel="noopener">{{ provider?.keyUrl }}</a>. It is stored only on this server.</small>
        </label>
        <p v-if="keyError" class="notice error">{{ keyError }}</p>
        <p v-if="keyCheck" class="notice ok-notice">Key works. {{ keyCheck.textModels.length }} models available.</p>

        <label class="field"><span>Writer model (outlines and slides)</span><ModelSelect v-model="textModel" :options="textOptions" /></label>
        <label class="field"><span>Assistant model (chat and tool use)</span><ModelSelect v-model="supervisorModel" :options="textOptions" /></label>
        <label class="field"><span>Style analysis model (needs image input)</span><ModelSelect v-model="styleModel" :options="textOptions" /></label>

        <div class="setup-actions">
          <button type="button" class="ghost" @click="step = 1">Back</button>
          <span class="spacer" />
          <button class="primary" type="submit" :disabled="!textModel || !supervisorModel || !styleModel">Next</button>
        </div>
      </form>

      <form v-else class="setup-form" @submit.prevent="submit">
        <p class="muted small-text">How should Slidesmith make pictures and icons for your slides?</p>
        <label class="provider-option" :class="{ selected: visualMode === 'image', disabled: !provider?.supportsImages }">
          <input v-model="visualMode" type="radio" name="visual" value="image" :disabled="!provider?.supportsImages" />
          <span class="provider-name">Image model</span>
          <span class="provider-note">{{ provider?.supportsImages ? "A separate image model paints each picture (PNG). Best for photos and rich illustrations." : `${provider?.label} has no image model here. Use SVG.` }}</span>
        </label>
        <label v-if="visualMode === 'image' && provider?.supportsImages" class="field"><span>Image model</span><ModelSelect v-model="imageModel" :options="imageOptions" /></label>
        <label class="provider-option" :class="{ selected: visualMode === 'svg' }">
          <input v-model="visualMode" type="radio" name="visual" value="svg" />
          <span class="provider-name">SVG from the writer model</span>
          <span class="provider-note">One model does everything: the writer draws each visual as SVG code. Sharp at any size, editable, and stays vector in PowerPoint.</span>
        </label>
        <p v-if="error" class="notice error">{{ error }}</p>
        <div class="setup-actions">
          <button type="button" class="ghost" @click="step = 2">Back</button>
          <span class="spacer" />
          <button class="primary" type="submit" :disabled="submitting || (visualMode === 'image' && !imageModel)">{{ submitting ? "Setting up…" : "Finish setup" }}</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.setup-screen {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 32px 20px;
  background: radial-gradient(900px 500px at 50% -10%, rgba(75, 102, 234, 0.12), transparent 60%), var(--bg);
}
.setup-box {
  width: 100%;
  max-width: 620px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 32px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
}
.setup-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
}
.setup-mark {
  width: 28px;
  height: 28px;
}
.setup-title {
  margin: 12px 0 0;
  font-size: 22px;
}
.setup-sub {
  margin: 0;
  color: var(--muted);
}
.setup-steps {
  display: flex;
  gap: 8px;
  list-style: none;
  padding: 0;
  margin: 14px 0 6px;
  counter-reset: step;
}
.setup-steps li {
  flex: 1;
  counter-increment: step;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg);
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}
.setup-steps li::before {
  content: counter(step) ". ";
}
.setup-steps li.active {
  background: var(--brand-soft);
  color: var(--brand-ink);
}
.setup-steps li.done {
  color: var(--text);
}
.setup-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.provider-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.provider-option {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
}
.provider-option input {
  grid-row: span 2;
  margin-top: 3px;
}
.provider-option.selected {
  border-color: var(--brand);
  background: var(--brand-soft);
}
.provider-option.disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.provider-name {
  font-weight: 650;
}
.provider-note {
  color: var(--muted);
  font-size: 13px;
}
.key-row {
  display: flex;
  gap: 8px;
}
.key-row input {
  flex: 1;
}
.setup-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.ok-notice {
  background: var(--ok-soft);
  color: var(--ok);
}
@media (max-width: 560px) {
  .provider-grid {
    grid-template-columns: 1fr;
  }
}
</style>
