<script setup lang="ts">
import { computed } from "vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";
import { timelineBoxes } from "@shared/geometry.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
const layout = computed(() => (g.value.boxes.timeline ? timelineBoxes(g.value.boxes.timeline, Math.max(1, s.value.timeline.length), g.value.basePt) : null));

function setItem(i: number, patch: Partial<{ label: string; text: string }>) {
  const items = s.value.timeline.map((t, idx) => (idx === i ? { ...t, ...patch } : t));
  ctx.update({ timeline: items });
}
</script>

<template>
  <SlideTitle />
  <template v-if="layout">
    <div class="line" :style="{ left: `${layout.line.x}px`, top: `${layout.line.y}px`, width: `${layout.line.w}px`, height: `${layout.line.h}px`, background: c.muted }" />
    <template v-for="(item, i) in s.timeline" :key="i">
      <div v-if="layout.items[i]" class="dot" :style="{ left: `${layout.items[i]!.dot.x}px`, top: `${layout.items[i]!.dot.y}px`, width: `${layout.items[i]!.dot.w}px`, height: `${layout.items[i]!.dot.h}px`, background: c.accent }" />
      <TextBox :box="layout.items[i]?.label" :fit-key="`timelineLabel${i}`" :base-pt="g.basePt.subtitle" :text="item.label" role="heading" align="center" valign="bottom" :color="c.title" :weight="700" :multiline="false" @commit="(v) => setItem(i, { label: v })" />
      <TextBox :box="layout.items[i]?.text" :fit-key="`timeline${i}`" :base-pt="g.basePt.timeline" :text="item.text" align="center" :color="c.text" @commit="(v) => setItem(i, { text: v })" />
    </template>
  </template>
</template>

<style scoped>
.line,
.dot {
  position: absolute;
}
.dot {
  border-radius: 50%;
}
</style>
