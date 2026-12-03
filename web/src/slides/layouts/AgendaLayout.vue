<script setup lang="ts">
import BulletBox from "../BulletBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
</script>

<template>
  <SlideTitle />
  <BulletBox :box="g.boxes.bullets" fit-key="bullets" :base-pt="g.basePt.bullets" :items="s.bullets" :color="c.text" :bullet-color="c.accent" numbered @commit="(v) => ctx.update({ bullets: v })" />
</template>
