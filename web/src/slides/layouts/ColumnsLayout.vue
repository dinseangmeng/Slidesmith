<script setup lang="ts">
import { computed } from "vue";
import BulletBox from "../BulletBox.vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";

const props = defineProps<{ comparison?: boolean }>();
const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;

const columns = computed(() => {
  const cols = [...s.value.columns];
  while (cols.length < 2) cols.push({ heading: "", bullets: [] });
  return cols.slice(0, 2);
});

function setColumn(i: number, patch: Partial<{ heading: string; bullets: string[] }>) {
  const cols = columns.value.map((col, idx) => (idx === i ? { ...col, ...patch } : col));
  ctx.update({ columns: cols });
}

const boxesFor = computed(() => [g.value.boxes.colA, g.value.boxes.colB]);
</script>

<template>
  <SlideTitle />
  <template v-for="(col, i) in columns" :key="i">
    <div v-if="props.comparison && boxesFor[i]" class="compare-panel" :style="{ left: `${boxesFor[i]!.x - 20}px`, top: `${boxesFor[i]!.y - 16}px`, width: `${boxesFor[i]!.w + 40}px`, height: `${boxesFor[i]!.h + 32}px`, background: c.surface, borderTop: `6px solid ${i === 0 ? c.muted : c.primary}` }" />
    <BulletBox :box="boxesFor[i]" :fit-key="i === 0 ? 'colA' : 'colB'" :base-pt="g.basePt.colA" :items="col.bullets" :heading="col.heading" :heading-color="i === 0 && props.comparison ? c.muted : c.title" :color="c.text" :bullet-color="c.accent" @commit="(v) => setColumn(i, { bullets: v })" @commit-heading="(v) => setColumn(i, { heading: v })" />
  </template>
  <TextBox :box="g.boxes.body" fit-key="body" :base-pt="g.basePt.body" :text="s.body ?? ''" :color="c.muted" placeholder="Summary" @commit="(v) => ctx.update({ body: v || null })" />
</template>

<style scoped>
.compare-panel {
  position: absolute;
  border-radius: 3px;
}
</style>
