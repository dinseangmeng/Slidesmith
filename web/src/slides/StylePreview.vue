<script setup lang="ts">
import { computed } from "vue";
import type { StyleProfile } from "@server/types.ts";
import { sampleSlide } from "@shared/samples.ts";
import SlideCanvas from "./SlideCanvas.vue";

const props = defineProps<{ profile: StyleProfile; styleId: string }>();
const aspect = computed(() => (props.profile.aspect === "4:3" ? "4:3" : "16:9"));
const slides = computed(() => (["title", "bullets", "big-number"] as const).map((l) => sampleSlide(l, aspect.value)));
</script>

<template>
  <div class="preview-strip">
    <div v-for="s in slides" :key="s.id" class="preview-item">
      <SlideCanvas :slide="s" :profile="profile" :aspect="aspect" :style-id="styleId" />
    </div>
  </div>
</template>

<style scoped>
.preview-strip {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.preview-item {
  border: 1px solid var(--border);
  border-radius: 3px;
  overflow: hidden;
}
</style>
