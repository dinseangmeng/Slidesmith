<script setup lang="ts">
import BulletBox from "../BulletBox.vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
</script>

<template>
  <SlideTitle />
  <TextBox :box="g.boxes.body" fit-key="body" :base-pt="g.basePt.body" :text="s.body ?? ''" :align="g.align.body" :color="c.muted" placeholder="Intro text" @commit="(v) => ctx.update({ body: v || null })" />
  <BulletBox :box="g.boxes.bullets" fit-key="bullets" :base-pt="g.basePt.bullets" :items="s.bullets" :color="c.text" :bullet-color="c.accent" :align="g.align.body" @commit="(v) => ctx.update({ bullets: v })" />
</template>
