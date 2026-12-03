<script setup lang="ts">
import { computed } from "vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
const number = computed(() => s.value.number ?? { value: "", label: "", caption: null });

function setNumber(patch: Partial<{ value: string; label: string; caption: string | null }>) {
  ctx.update({ number: { ...number.value, ...patch } });
}
</script>

<template>
  <SlideTitle />
  <TextBox :box="g.boxes.number" fit-key="number" :base-pt="g.basePt.number" :text="number.value" role="heading" valign="bottom" :color="c.accent" :weight="700" :multiline="false" placeholder="42%" @commit="(v) => setNumber({ value: v })" />
  <TextBox :box="g.boxes.numberLabel" fit-key="numberLabel" :base-pt="g.basePt.numberLabel" :text="number.label" :color="c.title" :weight="600" placeholder="Label" @commit="(v) => setNumber({ label: v })" />
  <TextBox :box="g.boxes.numberCaption" fit-key="numberCaption" :base-pt="g.basePt.numberCaption" :text="number.caption ?? ''" :color="c.muted" placeholder="Caption" @commit="(v) => setNumber({ caption: v || null })" />
  <TextBox :box="g.boxes.body" fit-key="body" :base-pt="g.basePt.body" :text="s.body ?? ''" valign="center" :color="c.text" placeholder="Explanation" @commit="(v) => ctx.update({ body: v || null })" />
</template>
