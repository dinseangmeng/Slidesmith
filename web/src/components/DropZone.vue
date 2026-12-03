<script setup lang="ts">
import { ref } from "vue";
import Icon from "./Icon.vue";

const props = defineProps<{ modelValue: File[]; accept: string; title?: string; hint?: string }>();
const emit = defineEmits<{ "update:modelValue": [files: File[]] }>();

const dragging = ref(false);
const input = ref<HTMLInputElement | null>(null);

function add(files: File[]) {
  if (!files.length) return;
  const known = new Set(props.modelValue.map((f) => `${f.name}:${f.size}`));
  emit("update:modelValue", [...props.modelValue, ...files.filter((f) => !known.has(`${f.name}:${f.size}`))]);
}

function onPick(e: Event) {
  const target = e.target as HTMLInputElement;
  add(Array.from(target.files ?? []));
  target.value = "";
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  add(Array.from(e.dataTransfer?.files ?? []));
}

function remove(index: number) {
  emit("update:modelValue", props.modelValue.filter((_, i) => i !== index));
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
</script>

<template>
  <div>
    <div
      class="zone"
      :class="{ dragging }"
      role="button"
      tabindex="0"
      @click="input?.click()"
      @keydown.enter.prevent="input?.click()"
      @keydown.space.prevent="input?.click()"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <span class="zone-icon"><Icon name="upload" :size="20" /></span>
      <span class="zone-title">{{ title ?? "Drop files here or click to browse" }}</span>
      <span v-if="hint" class="zone-hint">{{ hint }}</span>
      <input ref="input" type="file" multiple :accept="accept" hidden @change="onPick" />
    </div>
    <ul v-if="modelValue.length" class="files">
      <li v-for="(file, i) in modelValue" :key="`${file.name}:${file.size}`">
        <span class="file-icon"><Icon name="file" :size="16" /></span>
        <span class="file-name" :title="file.name">{{ file.name }}</span>
        <span class="file-size">{{ size(file.size) }}</span>
        <button type="button" class="ghost icon small" :aria-label="`Remove ${file.name}`" @click="remove(i)"><Icon name="x" :size="15" /></button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 22px 16px;
  text-align: center;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--radius);
  background: #fafbfd;
  cursor: pointer;
  transition:
    border-color 0.12s,
    background 0.12s;
}
.zone:hover,
.zone.dragging {
  border-color: var(--brand);
  background: var(--brand-soft);
}
.zone-icon {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  background: var(--surface);
  color: var(--brand);
  box-shadow: var(--shadow-sm);
  margin-bottom: 4px;
}
.zone-title {
  font-weight: 600;
  color: var(--text-2);
}
.zone-hint {
  font-size: 12.5px;
  color: var(--muted);
}
.files {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.files li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 6px 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
}
.file-icon {
  color: var(--muted);
  display: grid;
}
.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.file-size {
  color: var(--muted);
  font-size: 12px;
}
</style>
