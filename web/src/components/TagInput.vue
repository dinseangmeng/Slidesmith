<script setup lang="ts">
import { ref } from "vue";

const model = defineModel<string[]>({ required: true });
defineProps<{ placeholder?: string }>();
const draft = ref("");

function add() {
  const values = draft.value
    .split(/\n/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (!values.length) return;
  model.value = [...model.value, ...values.filter((v) => !model.value.includes(v))];
  draft.value = "";
}

function remove(i: number) {
  model.value = model.value.filter((_, idx) => idx !== i);
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Enter") {
    e.preventDefault();
    add();
  } else if (e.key === "Backspace" && !draft.value && model.value.length) {
    remove(model.value.length - 1);
  }
}
</script>

<template>
  <div class="tag-input">
    <span v-for="(tag, i) in model" :key="tag + i" class="tag">
      {{ tag }}
      <button type="button" class="x" @click="remove(i)">✕</button>
    </span>
    <input v-model="draft" :placeholder="placeholder ?? 'Type and press Enter'" @keydown="onKey" @blur="add" />
  </div>
</template>

<style scoped>
.tag-input {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: white;
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: #eef0f3;
  border-radius: 4px;
  padding: 2px 4px 2px 8px;
  font-size: 12px;
}
.x {
  border: 0;
  background: none;
  padding: 0 4px;
  font-size: 10px;
  color: var(--muted);
}
input {
  flex: 1;
  min-width: 140px;
  border: 0;
  padding: 3px;
}
input:focus {
  outline: none;
}
</style>
