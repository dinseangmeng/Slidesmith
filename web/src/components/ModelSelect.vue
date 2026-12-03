<script setup lang="ts">
import { computed, ref } from "vue";

type Option = { id: string; name: string; hint?: string };

const model = defineModel<string>({ required: true });
const props = defineProps<{ options: Option[]; loading?: boolean; placeholder?: string }>();
const open = ref(false);
const query = ref("");

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = q ? props.options.filter((o) => o.id.toLowerCase().includes(q) || o.name.toLowerCase().includes(q)) : props.options;
  return list.slice(0, 80);
});

const current = computed(() => props.options.find((o) => o.id === model.value));

function pick(id: string) {
  model.value = id;
  open.value = false;
  query.value = "";
}

function useTyped() {
  const v = query.value.trim();
  if (v) pick(v);
}
</script>

<template>
  <div class="model-select" @focusout="(e) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && (open = false)">
    <button type="button" class="trigger" @click="open = !open">
      <span class="value">{{ model || placeholder || "Choose a model" }}</span>
      <span v-if="current && current.name !== current.id" class="muted small-text">{{ current.name }}</span>
      <span class="spacer" />
      <span class="muted">▾</span>
    </button>
    <div v-if="open" class="dropdown" tabindex="-1">
      <input v-model="query" autofocus placeholder="Search or type a model id" @keydown.enter.prevent="filtered[0] ? pick(filtered[0].id) : useTyped()" />
      <div v-if="loading" class="muted small-text pad">Loading models…</div>
      <div class="list">
        <button v-for="o in filtered" :key="o.id" type="button" class="option" :class="{ on: o.id === model }" @click="pick(o.id)">
          <span>{{ o.id }}</span>
          <span v-if="o.hint" class="muted small-text">{{ o.hint }}</span>
        </button>
        <button v-if="query.trim() && !filtered.some((o) => o.id === query.trim())" type="button" class="option" @click="useTyped">
          Use “{{ query.trim() }}”
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.model-select {
  position: relative;
}
.trigger {
  width: 100%;
  justify-content: flex-start;
  gap: 8px;
}
.value {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dropdown {
  position: absolute;
  z-index: 50;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  background: white;
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  padding: 8px;
}
.list {
  max-height: 300px;
  overflow: auto;
  margin-top: 6px;
}
.option {
  width: 100%;
  border: 0;
  justify-content: space-between;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  font-weight: 400;
  padding: 6px 8px;
}
.option:hover,
.option.on {
  background: var(--brand-soft);
}
.pad {
  padding: 6px;
}
</style>
