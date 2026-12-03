<script setup lang="ts">
import { computed, ref } from "vue";
import SlideTitle from "./SlideTitle.vue";
import { boxStyle, useLayout } from "../context.ts";
import { readPlain, vPlain } from "../plain.ts";
import { useFit } from "../useFit.ts";
import { LINE_HEIGHT } from "@shared/text.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
const outer = ref<HTMLElement | null>(null);
const inner = ref<HTMLElement | null>(null);
const table = computed(() => s.value.table ?? { headers: [], rows: [] });
const { size, overflow } = useFit(
  () => "table",
  () => g.value.basePt.table!,
  outer,
  inner,
  [() => JSON.stringify(table.value), () => g.value.boxes.table?.h],
);
const lineHeight = computed(() => (JSON.stringify(table.value).match(/[ក-៿]/) ? LINE_HEIGHT.khmer : 1.3));

function setCell(row: number, col: number, e: FocusEvent) {
  const value = readPlain(e.target as HTMLElement);
  const t = { headers: [...table.value.headers], rows: table.value.rows.map((r) => [...r]) };
  if (row < 0) {
    if (t.headers[col] === value) return;
    t.headers[col] = value;
  } else {
    if (t.rows[row]![col] === value) return;
    t.rows[row]![col] = value;
  }
  ctx.update({ table: t });
}
</script>

<template>
  <SlideTitle />
  <div v-if="g.boxes.table" ref="outer" class="table-box" :style="boxStyle(g.boxes.table)">
    <table ref="inner" :style="{ fontSize: `${size}pt`, lineHeight, color: c.text }">
      <thead>
        <tr :style="{ background: c.primary }">
          <th v-for="(h, i) in table.headers" :key="i" v-plain="h" :contenteditable="ctx.editable.value ? 'plaintext-only' : 'false'" @blur="setCell(-1, i, $event)" />
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, r) in table.rows" :key="r" :style="{ background: r % 2 ? c.surface : 'transparent' }">
          <td v-for="(cell, i) in table.headers.map((_, idx) => row[idx] ?? '')" :key="i" v-plain="cell" :contenteditable="ctx.editable.value ? 'plaintext-only' : 'false'" @blur="setCell(r, i, $event)" />
        </tr>
      </tbody>
    </table>
    <span v-if="overflow && ctx.editable.value" class="overflow-badge" style="right: 0; top: -18px">overflow</span>
  </div>
</template>

<style scoped>
.table-box {
  position: absolute;
  font-family: var(--body-font);
}
table {
  width: 100%;
  border-collapse: collapse;
}
th {
  color: white;
  text-align: left;
  font-weight: 700;
  padding: 0.45em 0.7em;
  outline: none;
}
td {
  padding: 0.45em 0.7em;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  outline: none;
}
th:focus,
td:focus {
  box-shadow: inset 0 0 0 2px rgba(45, 91, 215, 0.7);
}
</style>
