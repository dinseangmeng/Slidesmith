<script setup lang="ts">
import { computed, ref } from "vue";
import { deckFileUrl } from "@/api.ts";

const props = defineProps<{ deckId: string; file: string | null; history: string[]; notes?: Record<string, string>; status?: string; error?: string | null; busy?: boolean; label?: string }>();
const emit = defineEmits<{ revise: [text: string]; select: [file: string] }>();
const draft = ref("");

const versions = computed(() => [props.file, ...props.history].filter((f): f is string => Boolean(f)).filter((f, i, all) => all.indexOf(f) === i));

function submit() {
  const text = draft.value.trim();
  if (!text || props.busy) return;
  emit("revise", text);
  draft.value = "";
}
</script>

<template>
  <div class="image-versions">
    <div class="comment-row">
      <textarea
        v-model="draft"
        rows="2"
        :placeholder="`What should change in ${label ?? 'this image'}? e.g. use the official logo · brighter · add a doctor · remove the text`"
        :disabled="busy"
        @keydown.meta.enter.prevent="submit"
        @keydown.ctrl.enter.prevent="submit"
      />
      <button class="primary small" :disabled="busy || !draft.trim()" @click="submit">{{ status === "generating" || status === "pending" ? "Generating…" : "Regenerate" }}</button>
    </div>
    <p v-if="error" class="error-text small-text">{{ error }}</p>
    <div v-if="versions.length" class="versions">
      <button v-for="(v, i) in versions" :key="v" type="button" class="version" :class="{ on: v === file }" :title="notes?.[v] ?? (i === versions.length - 1 ? 'Original' : '')" @click="v !== file && emit('select', v)">
        <img :src="deckFileUrl(deckId, v)" alt="" />
        <span class="note">{{ v === file ? "In use" : notes?.[v] ? notes[v] : i === versions.length - 1 ? "Original" : "Earlier" }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.image-versions {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.comment-row {
  display: flex;
  gap: 6px;
  align-items: flex-end;
}
.comment-row textarea {
  min-height: 0;
  font-size: 12px;
}
.versions {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
}
.version {
  flex: none;
  width: 76px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 3px;
  background: white;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  overflow: hidden;
}
.version.on {
  border-color: var(--brand);
}
.version img {
  width: 100%;
  height: 52px;
  object-fit: contain;
  background: #f3f4f6;
}
.note {
  font-size: 10px;
  line-height: 1.2;
  padding: 2px 3px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.version.on .note {
  color: var(--brand);
  font-weight: 600;
}
</style>
