<script setup lang="ts">
import { ref, watch } from "vue";

const model = defineModel<string>({ required: true });
defineProps<{ label: string }>();
const text = ref(model.value);

watch(model, (v) => (text.value = v));

function commit() {
  let v = text.value.trim().replace(/^#?/, "#");
  if (/^#[0-9a-fA-F]{3}$/.test(v)) v = "#" + v.slice(1).split("").map((c) => c + c).join("");
  if (/^#[0-9a-fA-F]{6}$/.test(v)) model.value = v.toUpperCase();
  else text.value = model.value;
}
</script>

<template>
  <label class="field color-field">
    <span>{{ label }}</span>
    <div class="row">
      <input type="color" :value="model" @input="model = ($event.target as HTMLInputElement).value.toUpperCase()" />
      <input v-model="text" class="hex" maxlength="7" @change="commit" @blur="commit" />
    </div>
  </label>
</template>

<style scoped>
.row {
  gap: 6px;
}
.hex {
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
</style>
