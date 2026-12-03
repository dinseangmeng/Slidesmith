<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { api } from "@/api.ts";
import Icon from "@/components/Icon.vue";
import type { JobInfo } from "@/jobs.ts";

const jobs = ref<JobInfo[]>([]);
const error = ref("");
const loaded = ref(false);
let timer: number | undefined;

const typeLabels: Record<string, string> = {
  outline: "Outline",
  write: "Write slides",
  images: "Images",
  comments: "Apply comments",
  "deck-comments": "Deck comment",
  agent: "Assistant",
  export: "Export",
  regenerate: "Rewrite slide",
  "slide-comments": "Slide comments",
  layout: "Change layout",
  plan: "Plan deck",
};

async function load() {
  try {
    jobs.value = await api.get<JobInfo[]>("/jobs?limit=100");
    error.value = "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loaded.value = true;
  }
}

function duration(job: JobInfo): string {
  if (!job.startedAt) return "";
  const end = job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now();
  return `${Math.max(0, Math.round((end - new Date(job.startedAt).getTime()) / 1000))}s`;
}

function progressText(job: JobInfo): string {
  const p = job.progress;
  return p && job.status === "running" && p.total > 1 ? `${p.stage} ${p.done}/${p.total}` : "";
}

const badgeClass = (job: JobInfo) => (job.status === "running" || job.status === "queued" ? "processing" : job.status === "succeeded" ? "ready" : "failed");

onMounted(() => {
  load();
  timer = window.setInterval(load, 2000);
});
onBeforeUnmount(() => window.clearInterval(timer));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Jobs</h1>
        <p class="page-sub">Writing, images, comments and exports run in the background. Progress shows here.</p>
      </div>
    </div>
    <p v-if="error" class="notice error">{{ error }}</p>
    <div v-else-if="loaded && !jobs.length" class="empty">
      <span class="empty-icon"><Icon name="jobs" :size="26" /></span>
      <h2>No jobs yet</h2>
      <p>When you ask the assistant to build or change a deck, or export a file, the work appears here with its status and cost.</p>
    </div>
    <table v-else-if="jobs.length" class="table">
      <thead>
        <tr><th>Job</th><th>Deck</th><th>Status</th><th>Progress</th><th>Time</th><th>AI cost</th><th>Started</th></tr>
      </thead>
      <tbody>
        <tr v-for="job in jobs" :key="job.id">
          <td class="strong">{{ typeLabels[job.type] ?? job.type }}</td>
          <td><RouterLink v-if="job.deckId" :to="`/decks/${job.deckId}`" class="deck-link">{{ job.deckId }}</RouterLink></td>
          <td>
            <span class="badge" :class="badgeClass(job)">{{ job.status }}</span>
            <div v-if="job.error" class="error-text small-text job-error">{{ job.error }}</div>
          </td>
          <td class="muted">{{ progressText(job) }}</td>
          <td class="muted">{{ duration(job) }}</td>
          <td class="muted">{{ job.aiCost ? `$${job.aiCost.toFixed(4)}` : "" }}</td>
          <td class="muted">{{ new Date(job.createdAt).toLocaleString() }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.strong {
  font-weight: 600;
}
.deck-link {
  display: inline-block;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.job-error {
  margin-top: 4px;
  max-width: 320px;
}
</style>
