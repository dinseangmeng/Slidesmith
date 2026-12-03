<script setup lang="ts">
import { computed } from "vue";
import type { ChartType, Slide } from "@server/deck/types.ts";
import { allowedFields, CARD_LIMITS } from "@shared/contract.ts";
import type { SlidePatch } from "@/slides/context.ts";

const props = defineProps<{ slide: Slide; disabled?: boolean }>();
const emit = defineEmits<{ update: [patch: SlidePatch] }>();

const fields = computed(() => allowedFields(props.slide.layout));
const has = (f: string) => fields.value.has(f as never);

const lines = (v: string) => v.split("\n").map((l) => l.trim()).filter(Boolean);
const csv = (v: string) => v.split(",").map((l) => l.trim()).filter(Boolean);

function setText(key: "title" | "subtitle" | "kicker" | "body", value: string) {
  if (key === "title") emit("update", { title: value });
  else emit("update", { [key]: value.trim() ? value : null } as SlidePatch);
}

function setColumn(i: number, patch: Partial<{ heading: string; bullets: string[] }>) {
  const cols = [0, 1].map((n) => props.slide.columns[n] ?? { heading: "", bullets: [] });
  cols[i] = { ...cols[i]!, ...patch };
  emit("update", { columns: cols });
}

function setCard(i: number, patch: Partial<{ heading: string; text: string; icon: string | null }>) {
  const cards = props.slide.cards.map((c, n) => (n === i ? { ...c, ...patch } : c));
  emit("update", { cards });
}

function addCard() {
  if (props.slide.cards.length >= CARD_LIMITS.max) return;
  emit("update", { cards: [...props.slide.cards, { heading: "", text: "", icon: null }] });
}

function removeCard(i: number) {
  emit("update", { cards: props.slide.cards.filter((_, n) => n !== i) });
}

function setStep(i: number, patch: Partial<{ label: string; text: string }>) {
  emit("update", { timeline: props.slide.timeline.map((t, n) => (n === i ? { ...t, ...patch } : t)) });
}

const number = computed(() => props.slide.number ?? { value: "", label: "", caption: null });
const quote = computed(() => props.slide.quote ?? { text: "", author: null });
const chart = computed(() => props.slide.chart ?? { type: "bar" as ChartType, labels: [], series: [] });
const table = computed(() => props.slide.table ?? { headers: [], rows: [] });

function setChart(patch: Partial<NonNullable<Slide["chart"]>>) {
  emit("update", { chart: { ...chart.value, ...patch } });
}

function setSeries(i: number, name: string, values: string) {
  const series = chart.value.series.map((s, n) => (n === i ? { name, values: csv(values).map((v) => Number(v.replace(/[^\d.-]/g, "")) || 0) } : s));
  setChart({ series });
}

function addSeries() {
  setChart({ series: [...chart.value.series, { name: `Series ${chart.value.series.length + 1}`, values: chart.value.labels.map(() => 0) }] });
}

function removeSeries(i: number) {
  setChart({ series: chart.value.series.filter((_, n) => n !== i) });
}

function tableText() {
  return table.value.rows.map((r) => r.join(" | ")).join("\n");
}

function setTable(headers: string, rows: string) {
  const h = headers.split("|").map((x) => x.trim()).filter((x, i, all) => x || i < all.length - 1);
  const r = lines(rows).map((line) => line.split("|").map((x) => x.trim()));
  emit("update", { table: { headers: h, rows: r } });
}
</script>

<template>
  <fieldset class="content-panel" :disabled="disabled">
    <label v-if="has('kicker')" class="field"><span>Kicker</span><input :value="slide.kicker ?? ''" @change="setText('kicker', ($event.target as HTMLInputElement).value)" /></label>
    <label v-if="has('title')" class="field"><span>Title</span><textarea :value="slide.title" rows="2" @change="setText('title', ($event.target as HTMLTextAreaElement).value)" /></label>
    <label v-if="has('subtitle')" class="field"><span>Subtitle</span><textarea :value="slide.subtitle ?? ''" rows="2" @change="setText('subtitle', ($event.target as HTMLTextAreaElement).value)" /></label>
    <label v-if="has('body')" class="field"><span>Body</span><textarea :value="slide.body ?? ''" rows="3" @change="setText('body', ($event.target as HTMLTextAreaElement).value)" /></label>
    <label v-if="has('bullets')" class="field">
      <span>Bullets (one per line)</span>
      <textarea :value="slide.bullets.join('\n')" rows="6" @change="emit('update', { bullets: lines(($event.target as HTMLTextAreaElement).value) })" />
    </label>

    <template v-if="has('columns')">
      <div v-for="i in [0, 1]" :key="i" class="group">
        <label class="field"><span>Column {{ i + 1 }} heading</span><input :value="slide.columns[i]?.heading ?? ''" @change="setColumn(i, { heading: ($event.target as HTMLInputElement).value })" /></label>
        <label class="field"><span>Column {{ i + 1 }} bullets</span><textarea :value="(slide.columns[i]?.bullets ?? []).join('\n')" rows="4" @change="setColumn(i, { bullets: lines(($event.target as HTMLTextAreaElement).value) })" /></label>
      </div>
    </template>

    <template v-if="has('cards')">
      <div v-for="(card, i) in slide.cards" :key="i" class="group">
        <div class="row">
          <strong class="small-text">Card {{ i + 1 }}</strong>
          <span class="spacer" />
          <button class="ghost small" :disabled="slide.cards.length <= 2" @click="removeCard(i)">Remove</button>
        </div>
        <input :value="card.heading" placeholder="Heading" @change="setCard(i, { heading: ($event.target as HTMLInputElement).value })" />
        <textarea :value="card.text" rows="2" placeholder="Text" @change="setCard(i, { text: ($event.target as HTMLTextAreaElement).value })" />
        <input :value="card.icon ?? ''" placeholder="Icon (e.g. globe with network lines), empty for none" @change="setCard(i, { icon: ($event.target as HTMLInputElement).value.trim() || null })" />
      </div>
      <button v-if="slide.cards.length < CARD_LIMITS.max" class="small" @click="addCard">Add card</button>
    </template>

    <template v-if="has('number')">
      <div class="grid2">
        <label class="field"><span>Number</span><input :value="number.value" @change="emit('update', { number: { ...number, value: ($event.target as HTMLInputElement).value } })" /></label>
        <label class="field"><span>Label</span><input :value="number.label" @change="emit('update', { number: { ...number, label: ($event.target as HTMLInputElement).value } })" /></label>
      </div>
      <label class="field"><span>Caption</span><input :value="number.caption ?? ''" @change="emit('update', { number: { ...number, caption: ($event.target as HTMLInputElement).value || null } })" /></label>
    </template>

    <template v-if="has('quote')">
      <label class="field"><span>Quote</span><textarea :value="quote.text" rows="3" @change="emit('update', { quote: { ...quote, text: ($event.target as HTMLTextAreaElement).value } })" /></label>
      <label class="field"><span>Author</span><input :value="quote.author ?? ''" @change="emit('update', { quote: { ...quote, author: ($event.target as HTMLInputElement).value || null } })" /></label>
    </template>

    <template v-if="has('chart')">
      <div class="grid2">
        <label class="field">
          <span>Chart type</span>
          <select :value="chart.type" @change="setChart({ type: ($event.target as HTMLSelectElement).value as ChartType })">
            <option v-for="t in ['bar', 'line', 'pie', 'doughnut']" :key="t">{{ t }}</option>
          </select>
        </label>
        <label class="field"><span>Labels (comma separated)</span><input :value="chart.labels.join(', ')" @change="setChart({ labels: csv(($event.target as HTMLInputElement).value) })" /></label>
      </div>
      <div v-for="(s, i) in chart.series" :key="i" class="series">
        <input :value="s.name" placeholder="Series name" @change="setSeries(i, ($event.target as HTMLInputElement).value, s.values.join(', '))" />
        <input :value="s.values.join(', ')" placeholder="Values" @change="setSeries(i, s.name, ($event.target as HTMLInputElement).value)" />
        <button class="ghost small" @click="removeSeries(i)">✕</button>
      </div>
      <button v-if="chart.type === 'bar' || chart.type === 'line' || !chart.series.length" class="small" @click="addSeries">Add series</button>
    </template>

    <template v-if="has('table')">
      <label class="field"><span>Headers (separated by |)</span><input :value="table.headers.join(' | ')" @change="setTable(($event.target as HTMLInputElement).value, tableText())" /></label>
      <label class="field"><span>Rows (one per line, cells separated by |)</span><textarea :value="tableText()" rows="6" class="mono" @change="setTable(table.headers.join('|'), ($event.target as HTMLTextAreaElement).value)" /></label>
    </template>

    <template v-if="has('timeline')">
      <div v-for="(step, i) in slide.timeline" :key="i" class="series">
        <input :value="step.label" placeholder="Label" style="width: 90px" @change="setStep(i, { label: ($event.target as HTMLInputElement).value })" />
        <input :value="step.text" placeholder="Text" @change="setStep(i, { text: ($event.target as HTMLInputElement).value })" />
        <button class="ghost small" :disabled="slide.timeline.length <= 3" @click="emit('update', { timeline: slide.timeline.filter((_, n) => n !== i) })">✕</button>
      </div>
      <button v-if="slide.timeline.length < 6" class="small" @click="emit('update', { timeline: [...slide.timeline, { label: '', text: '' }] })">Add step</button>
    </template>
  </fieldset>
</template>

<style scoped>
.content-panel {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.group {
  border-top: 1px solid var(--border);
  padding-top: 10px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.series {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}
.mono {
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
</style>
