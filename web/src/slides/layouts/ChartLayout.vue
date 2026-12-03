<script setup lang="ts">
import { computed } from "vue";
import ChartSvg from "../ChartSvg.vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { useLayout } from "../context.ts";
import { seriesColors as paletteSeries } from "@shared/colors.ts";
import { ptToPx } from "@shared/geometry.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
const seriesColors = computed(() => paletteSeries(ctx.profile.value.palette));
</script>

<template>
  <SlideTitle />
  <ChartSvg v-if="s.chart && g.boxes.chart" :chart="s.chart" :box="g.boxes.chart" :colors="seriesColors" :text-color="c.text" :muted-color="c.muted" :font-px="ptToPx(g.basePt.chart)" />
  <TextBox :box="g.boxes.body" fit-key="body" :base-pt="g.basePt.body" :text="s.body ?? ''" valign="center" :color="c.text" placeholder="Takeaway" @commit="(v) => ctx.update({ body: v || null })" />
</template>
