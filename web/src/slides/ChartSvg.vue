<script setup lang="ts">
import { computed } from "vue";
import type { SlideChart } from "@server/deck/types.ts";
import type { Box } from "@shared/geometry.ts";
import { boxStyle } from "./context.ts";

const props = defineProps<{ chart: SlideChart; box: Box; colors: string[]; textColor: string; mutedColor: string; fontPx: number }>();

const legendH = computed(() => (props.chart.series.length > 1 || props.chart.type === "pie" || props.chart.type === "doughnut" ? props.fontPx * 2 : 0));
const plot = computed(() => {
  const padL = props.fontPx * 3.2;
  const padB = props.fontPx * 2.2;
  return { x: padL, y: props.fontPx, w: props.box.w - padL - props.fontPx, h: props.box.h - padB - legendH.value - props.fontPx };
});

const maxValue = computed(() => {
  const all = props.chart.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const max = Math.max(0, ...all);
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * pow >= max / 4) ?? 10;
  return Math.ceil(max / (step * pow)) * step * pow;
});

const ticks = computed(() => Array.from({ length: 5 }, (_, i) => (maxValue.value / 4) * i));

const fmt = (v: number) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${+v.toFixed(1)}`);

const bars = computed(() => {
  const { x, y, w, h } = plot.value;
  const groups = props.chart.labels.length || 1;
  const seriesCount = props.chart.series.length || 1;
  const groupW = w / groups;
  const barW = (groupW * 0.7) / seriesCount;
  const out: { x: number; y: number; w: number; h: number; color: string; value: number }[] = [];
  props.chart.labels.forEach((_, gi) => {
    props.chart.series.forEach((s, si) => {
      const v = s.values[gi] ?? 0;
      const bh = (Math.max(0, v) / maxValue.value) * h;
      out.push({ x: x + gi * groupW + groupW * 0.15 + si * barW, y: y + h - bh, w: barW * 0.92, h: bh, color: props.colors[si % props.colors.length]!, value: v });
    });
  });
  return out;
});

const lines = computed(() => {
  const { x, y, w, h } = plot.value;
  const n = props.chart.labels.length;
  const stepX = n > 1 ? w / (n - 1) : 0;
  return props.chart.series.map((s, si) => {
    const pts = props.chart.labels.map((_, i) => ({ x: x + (n > 1 ? i * stepX : w / 2), y: y + h - (Math.max(0, s.values[i] ?? 0) / maxValue.value) * h }));
    return { color: props.colors[si % props.colors.length]!, points: pts, d: pts.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" ") };
  });
});

const labelX = (i: number) => {
  const { x, w } = plot.value;
  const n = props.chart.labels.length || 1;
  if (props.chart.type === "line") return n > 1 ? x + (i * w) / (n - 1) : x + w / 2;
  return x + (i + 0.5) * (w / n);
};

const slices = computed(() => {
  const values = props.chart.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
  const size = Math.min(plot.value.w + plot.value.x, props.box.h - legendH.value - props.fontPx);
  const r = size / 2;
  const cx = props.box.w / 2;
  const cy = props.fontPx / 2 + r;
  const inner = props.chart.type === "doughnut" ? r * 0.55 : 0;
  let angle = -Math.PI / 2;
  return values.map((v, i) => {
    const a = (Math.max(0, v) / total) * Math.PI * 2;
    const a0 = angle;
    const a1 = angle + a;
    angle = a1;
    const large = a > Math.PI ? 1 : 0;
    const p = (rad: number, ang: number) => `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
    const full = a >= Math.PI * 2 - 1e-6;
    const d = full
      ? `M${p(r, 0)} A${r},${r} 0 1 1 ${p(r, Math.PI)} A${r},${r} 0 1 1 ${p(r, 0)}` + (inner ? ` M${p(inner, 0)} A${inner},${inner} 0 1 0 ${p(inner, Math.PI)} A${inner},${inner} 0 1 0 ${p(inner, 0)}` : "")
      : inner
        ? `M${p(r, a0)} A${r},${r} 0 ${large} 1 ${p(r, a1)} L${p(inner, a1)} A${inner},${inner} 0 ${large} 0 ${p(inner, a0)} Z`
        : `M${cx},${cy} L${p(r, a0)} A${r},${r} 0 ${large} 1 ${p(r, a1)} Z`;
    const mid = (a0 + a1) / 2;
    const lr = inner ? (r + inner) / 2 : r * 0.62;
    return { d, color: props.colors[i % props.colors.length]!, label: `${Math.round((Math.max(0, v) / total) * 100)}%`, lx: cx + lr * Math.cos(mid), ly: cy + lr * Math.sin(mid), show: a > 0.25 };
  });
});

const legend = computed(() => {
  if (props.chart.type === "pie" || props.chart.type === "doughnut") return props.chart.labels.map((l, i) => ({ label: l, color: props.colors[i % props.colors.length]! }));
  return props.chart.series.map((s, i) => ({ label: s.name, color: props.colors[i % props.colors.length]! }));
});
</script>

<template>
  <svg class="chart" :style="boxStyle(box)" :viewBox="`0 0 ${box.w} ${box.h}`" :font-size="fontPx" font-family="var(--body-font)">
    <template v-if="chart.type === 'bar' || chart.type === 'line'">
      <g v-for="t in ticks" :key="t">
        <line :x1="plot.x" :x2="plot.x + plot.w" :y1="plot.y + plot.h - (t / maxValue) * plot.h" :y2="plot.y + plot.h - (t / maxValue) * plot.h" :stroke="mutedColor" stroke-opacity="0.25" />
        <text :x="plot.x - fontPx * 0.5" :y="plot.y + plot.h - (t / maxValue) * plot.h" text-anchor="end" dominant-baseline="middle" :fill="mutedColor">{{ fmt(t) }}</text>
      </g>
      <template v-if="chart.type === 'bar'">
        <rect v-for="(b, i) in bars" :key="i" :x="b.x" :y="b.y" :width="b.w" :height="b.h" :fill="b.color" rx="2" />
      </template>
      <template v-else>
        <g v-for="(l, i) in lines" :key="i">
          <path :d="l.d" fill="none" :stroke="l.color" :stroke-width="fontPx * 0.22" stroke-linejoin="round" stroke-linecap="round" />
          <circle v-for="(p, j) in l.points" :key="j" :cx="p.x" :cy="p.y" :r="fontPx * 0.3" :fill="l.color" />
        </g>
      </template>
      <text v-for="(label, i) in chart.labels" :key="'l' + i" :x="labelX(i)" :y="plot.y + plot.h + fontPx * 1.4" text-anchor="middle" :fill="textColor">{{ label }}</text>
    </template>
    <template v-else>
      <g v-for="(s, i) in slices" :key="i">
        <path :d="s.d" :fill="s.color" stroke="white" stroke-width="2" fill-rule="evenodd" />
        <text v-if="s.show" :x="s.lx" :y="s.ly" text-anchor="middle" dominant-baseline="middle" fill="white" font-weight="700">{{ s.label }}</text>
      </g>
    </template>
    <g v-if="legendH" :transform="`translate(0, ${box.h - legendH * 0.6})`">
      <g v-for="(item, i) in legend" :key="i" :transform="`translate(${(box.w / (legend.length + 1)) * (i + 0.5)}, 0)`">
        <rect :width="fontPx * 0.8" :height="fontPx * 0.8" :y="-fontPx * 0.4" :fill="item.color" rx="2" />
        <text :x="fontPx * 1.2" dominant-baseline="middle" :fill="textColor">{{ item.label }}</text>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.chart {
  position: absolute;
  overflow: visible;
}
</style>
