<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { api } from "@/api.ts";
import { emailConfirmationRequired, refreshSession, sessionUser } from "@/auth.ts";
import Icon from "./Icon.vue";
import Modal from "./Modal.vue";

type Progress = { emailConfirmed: boolean; hasStyle: boolean; hasDeck: boolean; hasExport: boolean; firstDeckId: string | null; dismissed: boolean };

const router = useRouter();
const progress = ref<Progress | null>(null);
const showWelcome = ref(false);

const welcomeKey = computed(() => `ss_welcome_seen_${sessionUser.value?.id ?? ""}`);

type Step = { key: string; title: string; text: string; done: boolean; action: string; go: () => void };

const steps = computed<Step[]>(() => {
  const p = progress.value;
  if (!p) return [];
  const list: Step[] = [];
  if (emailConfirmationRequired.value && !p.emailConfirmed) {
    list.push({ key: "email", title: "Confirm your email", text: "We sent you a link. Confirming keeps your account safe and unlocks editing.", done: false, action: "Open account", go: () => router.push("/account") });
  }
  list.push(
    { key: "style", title: "Choose your style", text: "Upload a PowerPoint or PDF you already use, or pick a ready-made style from the library.", done: p.hasStyle, action: "Choose a style", go: () => router.push("/styles?new=1") },
    { key: "deck", title: "Create your first deck", text: "Name it, describe what you need and add your documents. The assistant writes the slides.", done: p.hasDeck, action: "New deck", go: () => router.push("/decks?new=1") },
    { key: "export", title: "Refine it and export", text: "Ask the assistant for changes or edit on the slide, then export PowerPoint or PDF from the toolbar.", done: p.hasExport, action: "Open my deck", go: () => router.push(p.firstDeckId ? `/decks/${p.firstDeckId}` : "/decks") },
  );
  return list;
});

const nextStep = computed(() => steps.value.find((s) => !s.done) ?? null);
const finished = computed(() => steps.value.length > 0 && !nextStep.value);
const visible = computed(() => Boolean(progress.value) && !progress.value!.dismissed);
const doneCount = computed(() => steps.value.filter((s) => s.done).length);

async function load() {
  try {
    progress.value = await api.get<Progress>("/onboarding");
    const seen = (() => {
      try {
        return localStorage.getItem(welcomeKey.value) === "1";
      } catch {
        return true;
      }
    })();
    if (visible.value && !seen && !progress.value.hasStyle && !progress.value.hasDeck) showWelcome.value = true;
  } catch {
    progress.value = null;
  }
}

function closeWelcome() {
  showWelcome.value = false;
  try {
    localStorage.setItem(welcomeKey.value, "1");
  } catch {}
}

async function startFromWelcome() {
  closeWelcome();
  await router.push("/styles?new=1");
}

async function dismiss() {
  await api.post("/onboarding").catch(() => {});
  if (progress.value) progress.value.dismissed = true;
  await refreshSession();
}

onMounted(load);
defineExpose({ reload: load });
</script>

<template>
  <section v-if="visible && steps.length" class="guide" aria-label="Getting started">
    <header class="guide-head">
      <div>
        <h2>{{ finished ? "You are all set" : "Get started in 3 steps" }}</h2>
        <p>{{ finished ? "You have made and exported your first deck. The assistant can do much more: translate, restyle, add charts and images." : `${doneCount} of ${steps.length} done` }}</p>
      </div>
      <button class="ghost small" @click="dismiss">{{ finished ? "Close guide" : "Hide guide" }}</button>
    </header>
    <ol class="guide-steps">
      <li v-for="(step, index) in steps" :key="step.key" :class="{ done: step.done, next: nextStep?.key === step.key }">
        <span class="guide-mark">
          <Icon v-if="step.done" name="check" :size="16" />
          <template v-else>{{ index + 1 }}</template>
        </span>
        <div class="guide-body">
          <strong>{{ step.title }}</strong>
          <span>{{ step.text }}</span>
        </div>
        <button v-if="nextStep?.key === step.key" class="primary small" @click="step.go">{{ step.action }}</button>
        <button v-else-if="!step.done && (step.key !== 'export' || progress?.firstDeckId)" class="small" @click="step.go">{{ step.action }}</button>
      </li>
    </ol>
  </section>

  <Modal v-if="showWelcome" title="Welcome to Slidesmith" subtitle="Here is how it works. It takes about five minutes." @close="closeWelcome">
    <ol class="welcome-list">
      <li><span class="guide-mark">1</span><div><strong>Teach it your style</strong><span>Upload a deck or PDF you like. It learns your colors, fonts and layouts.</span></div></li>
      <li><span class="guide-mark">2</span><div><strong>Describe your deck</strong><span>Say what it is for and add your documents. The assistant writes every slide.</span></div></li>
      <li><span class="guide-mark">3</span><div><strong>Refine and export</strong><span>Ask for changes in plain words, then download PowerPoint or PDF.</span></div></li>
    </ol>
    <template #footer>
      <button @click="closeWelcome">Look around first</button>
      <button class="primary" @click="startFromWelcome">Create my first style</button>
    </template>
  </Modal>
</template>

<style scoped>
.guide {
  margin-bottom: 24px;
  padding: 20px 22px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-left: 4px solid var(--brand);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
}
.guide-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}
.guide-head h2 {
  margin: 0;
  font-size: 17px;
}
.guide-head p {
  margin: 2px 0 0;
  color: var(--muted);
}
.guide-steps {
  list-style: none;
  margin: 14px 0 6px;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.guide-steps li {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
}
.guide-steps li.done .guide-body strong {
  color: var(--muted);
  text-decoration: line-through;
}
.guide-mark {
  flex: none;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-ink);
  font-weight: 700;
  font-size: 13px;
}
.done .guide-mark {
  background: var(--ok-soft);
  color: var(--ok);
}
.guide-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.guide-body span {
  color: var(--muted);
  font-size: 13px;
}
.welcome-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.welcome-list li {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
.welcome-list div {
  display: flex;
  flex-direction: column;
}
.welcome-list span:not(.guide-mark) {
  color: var(--muted);
}
@media (max-width: 640px) {
  .guide-steps li {
    flex-wrap: wrap;
  }
  .guide-body {
    flex-basis: calc(100% - 50px);
  }
}
</style>
