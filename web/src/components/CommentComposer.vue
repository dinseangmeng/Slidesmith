<script setup lang="ts">
import { ref } from "vue";

const props = defineProps<{ placeholder: string; disabled?: boolean; applyDisabled?: boolean; busy?: boolean; applyLabel?: string }>();
const emit = defineEmits<{ submit: [payload: { text: string; files: File[]; apply: boolean }] }>();

const text = ref("");
const files = ref<{ file: File; url: string }[]>([]);

function addFiles(list: File[]) {
  const images = list.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name));
  files.value = [
    ...files.value,
    ...images.map((f, i) => {
      const file = f.name && f.name !== "image.png" ? f : new File([f], `pasted-${Date.now()}-${i}.png`, { type: f.type });
      return { file, url: URL.createObjectURL(file) };
    }),
  ].slice(0, 6);
}

function onPick(e: Event) {
  addFiles(Array.from((e.target as HTMLInputElement).files ?? []));
  (e.target as HTMLInputElement).value = "";
}

function onPaste(e: ClipboardEvent) {
  const pasted = Array.from(e.clipboardData?.files ?? []);
  if (!pasted.length) return;
  e.preventDefault();
  addFiles(pasted);
}

function remove(i: number) {
  URL.revokeObjectURL(files.value[i]!.url);
  files.value = files.value.filter((_, n) => n !== i);
}

function submit(apply: boolean) {
  if ((!text.value.trim() && !files.value.length) || props.disabled) return;
  emit("submit", { text: text.value.trim(), files: files.value.map((f) => f.file), apply });
  for (const f of files.value) URL.revokeObjectURL(f.url);
  text.value = "";
  files.value = [];
}
</script>

<template>
  <div class="composer">
    <textarea v-model="text" rows="4" :placeholder="placeholder" :disabled="disabled" @paste="onPaste" @keydown.meta.enter.prevent="submit(false)" @keydown.ctrl.enter.prevent="submit(false)" />
    <div v-if="files.length" class="attach-row">
      <div v-for="(f, i) in files" :key="f.url" class="attach">
        <img :src="f.url" alt="" />
        <button class="ghost small" @click="remove(i)">✕</button>
      </div>
    </div>
    <div class="row wrap">
      <label class="btn" :class="{ disabled }">
        📎 Image
        <input type="file" accept=".png,.jpg,.jpeg,.webp" multiple hidden :disabled="disabled" @change="onPick" />
      </label>
      <button :disabled="(!text.trim() && !files.length) || disabled || busy" @click="submit(false)">Add comment</button>
      <button class="primary" :disabled="(!text.trim() && !files.length) || disabled || busy || applyDisabled" @click="submit(true)">{{ applyLabel ?? "Add and apply with AI" }}</button>
    </div>
  </div>
</template>

<style scoped>
.composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row.wrap {
  flex-wrap: wrap;
  gap: 6px;
}
.attach-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.attach {
  position: relative;
  width: 64px;
  height: 48px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border);
}
.attach img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.attach button {
  position: absolute;
  top: 0;
  right: 0;
  background: white;
  padding: 0 4px;
  font-size: 10px;
}
.btn.disabled {
  opacity: 0.5;
  pointer-events: none;
}
</style>
