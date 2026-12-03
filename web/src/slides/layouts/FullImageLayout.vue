<script setup lang="ts">
import TextBox from "../TextBox.vue";
import { useLayout } from "../context.ts";

const { ctx, titleWeight, upper } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
</script>

<template>
  <TextBox :box="g.boxes.title" fit-key="title" :base-pt="g.basePt.title" :text="s.title" role="heading" :align="g.align.title" valign="bottom" :color="c.title" :weight="titleWeight()" :uppercase="upper()" placeholder="Title" @commit="(v) => ctx.update({ title: v })" />
  <TextBox :box="g.boxes.subtitle" fit-key="subtitle" :base-pt="g.basePt.subtitle" :text="s.subtitle ?? ''" :align="g.align.title" :color="c.text" placeholder="Subtitle" @commit="(v) => ctx.update({ subtitle: v || null })" />
</template>
