<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "@/api.ts";

type Overview = {
  active_jobs: number;
  failed_jobs_1d: number;
  ai_cost_30d: number;
  errors_1d: number;
  system: { ai: boolean; libreoffice: boolean; mail: boolean; worker: boolean };
  backup: { lastAt: string | null; ok: boolean | null; sizeBytes: number | null; offsite: string | null; error: string | null; restoreTestAt: string | null; restoreTestOk: boolean | null };
};
type AdminJob = { id: string; type: string; status: string; error: string | null; aiCost: number; createdAt: string };
type AdminError = { id: number; createdAt: string; source: string; message: string; stack: string; path: string; requestId: string };

const tab = ref<"overview" | "jobs" | "errors">("overview");
const overview = ref<Overview | null>(null);
const jobs = ref<AdminJob[]>([]);
const errors = ref<AdminError[]>([]);
const jobFilter = ref("failed");
const message = ref("");
const error = ref("");

async function guard(fn: () => Promise<void>) {
  error.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

const loadOverview = () => guard(async () => {
  overview.value = await api.get<Overview>("/admin/overview");
});
const loadJobs = () => guard(async () => {
  jobs.value = await api.get<AdminJob[]>(`/admin/jobs?status=${jobFilter.value}`);
});
const loadErrors = () => guard(async () => {
  errors.value = await api.get<AdminError[]>("/admin/errors");
});

function show(next: typeof tab.value) {
  tab.value = next;
  message.value = "";
  if (next === "overview") loadOverview();
  if (next === "jobs") loadJobs();
  if (next === "errors") loadErrors();
}

onMounted(loadOverview);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>System</h1>
        <p class="page-sub">Jobs, errors, backups and the health of this installation.</p>
      </div>
    </div>
    <div class="tabs">
      <button v-for="t in ['overview', 'jobs', 'errors'] as const" :key="t" :class="{ active: tab === t }" @click="show(t)">{{ t[0]!.toUpperCase() + t.slice(1) }}</button>
    </div>
    <p v-if="error" class="notice error">{{ error }}</p>
    <p v-if="message" class="notice info">{{ message }}</p>

    <template v-if="tab === 'overview' && overview">
      <div class="tiles">
        <div class="tile"><span class="tile-value">{{ overview.active_jobs }}</span><span class="tile-label">Jobs running or queued</span></div>
        <div class="tile"><span class="tile-value">{{ overview.failed_jobs_1d }}</span><span class="tile-label">Failed jobs, 24 hours</span></div>
        <div class="tile"><span class="tile-value">{{ overview.errors_1d }}</span><span class="tile-label">Server errors, 24 hours</span></div>
        <div class="tile"><span class="tile-value">${{ overview.ai_cost_30d.toFixed(2) }}</span><span class="tile-label">AI cost, 30 days</span></div>
      </div>
      <section class="panel">
        <h2>Backups</h2>
        <p class="line">
          <span class="badge" :class="overview.backup.ok ? 'ready' : 'failed'">{{ overview.backup.ok === null ? "none yet" : overview.backup.ok ? "ok" : "failed" }}</span>
          Last backup {{ overview.backup.lastAt ? new Date(overview.backup.lastAt).toLocaleString() : "never" }}
          <span v-if="overview.backup.sizeBytes" class="muted">· {{ (overview.backup.sizeBytes / 1024 / 1024).toFixed(1) }} MB · off-site {{ overview.backup.offsite }}</span>
        </p>
        <p v-if="overview.backup.error" class="line muted err">{{ overview.backup.error }}</p>
        <p class="line">
          <span class="badge" :class="overview.backup.restoreTestOk ? 'ready' : 'failed'">{{ overview.backup.restoreTestOk === null ? "none yet" : overview.backup.restoreTestOk ? "ok" : "failed" }}</span>
          Last restore test {{ overview.backup.restoreTestAt ? new Date(overview.backup.restoreTestAt).toLocaleString() : "never" }}
        </p>
      </section>
      <section class="panel">
        <h2>System</h2>
        <p class="line"><span class="badge" :class="overview.system.worker ? 'ready' : 'failed'">{{ overview.system.worker ? "on" : "off" }}</span> Job worker</p>
        <p v-if="!overview.system.worker" class="line muted">Without a worker, outlines, slides, images, exports and the assistant stay queued. Start one with <code>bun run worker</code>, or let the server run it in-process.</p>
        <p class="line"><span class="badge" :class="overview.system.ai ? 'ready' : 'failed'">{{ overview.system.ai ? "on" : "off" }}</span> AI key</p>
        <p class="line"><span class="badge" :class="overview.system.mail ? 'ready' : 'failed'">{{ overview.system.mail ? "on" : "off" }}</span> Email sending</p>
        <p class="line"><span class="badge" :class="overview.system.libreoffice ? 'ready' : 'failed'">{{ overview.system.libreoffice ? "on" : "off" }}</span> LibreOffice</p>
      </section>
    </template>

    <template v-if="tab === 'jobs'">
      <div class="search">
        <select v-model="jobFilter" @change="loadJobs"><option value="failed">Failed</option><option value="running">Running</option><option value="queued">Queued</option><option value="succeeded">Succeeded</option><option value="">All</option></select>
      </div>
      <table class="table">
        <thead><tr><th>Type</th><th>Status</th><th>AI cost</th><th>When</th></tr></thead>
        <tbody>
          <tr v-for="j in jobs" :key="j.id">
            <td>{{ j.type }}<div v-if="j.error" class="muted err">{{ j.error }}</div></td>
            <td><span class="badge" :class="j.status === 'succeeded' ? 'ready' : j.status === 'failed' ? 'failed' : 'processing'">{{ j.status }}</span></td>
            <td>${{ j.aiCost.toFixed(4) }}</td>
            <td class="muted">{{ new Date(j.createdAt).toLocaleString() }}</td>
          </tr>
        </tbody>
      </table>
    </template>

    <template v-if="tab === 'errors'">
      <p v-if="!errors.length" class="muted">No server errors recorded.</p>
      <section v-for="e in errors" :key="e.id" class="panel">
        <strong>{{ e.message }}</strong>
        <div class="muted">{{ new Date(e.createdAt).toLocaleString() }} · {{ e.source }} · {{ e.path }} · {{ e.requestId }}</div>
        <pre class="stack-trace">{{ e.stack }}</pre>
      </section>
    </template>
  </div>
</template>

<style scoped>
.tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 18px;
}
.tabs button.active {
  background: var(--brand-soft);
  color: var(--brand-ink);
  border-color: transparent;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 14px;
  margin-bottom: 20px;
}
.tile {
  display: flex;
  flex-direction: column;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.tile-value {
  font-size: 26px;
  font-weight: 750;
}
.tile-label {
  color: var(--muted);
  font-size: 12.5px;
}
.panel {
  margin-bottom: 16px;
}
.panel h2 {
  margin: 0 0 10px;
  font-size: 16px;
}
.line {
  margin: 4px 0;
  display: flex;
  gap: 10px;
  align-items: center;
}
.search {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}
.search input {
  flex: 1;
  max-width: 340px;
}
.muted {
  color: var(--muted);
  font-size: 12.5px;
}
.err {
  color: var(--danger);
  max-width: 420px;
}
.actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}
.stack-trace {
  margin: 8px 0 0;
  white-space: pre-wrap;
  font-size: 11.5px;
  color: var(--text-2);
}
</style>
