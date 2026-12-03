<script setup lang="ts">
import { computed } from "vue";
import TextBox from "../TextBox.vue";
import { useLayout } from "../context.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;
const quote = computed(() => s.value.quote ?? { text: "", author: null });
const mark = computed(() => {
  const q = g.value.boxes.quote;
  return q ? { left: `${q.x - 56}px`, top: `${q.y - 40}px` } : { display: "none" };
});
</script>

<template>
  <div class="mark" :style="{ ...mark, color: c.accent }">“</div>
  <TextBox :box="g.boxes.title" fit-key="title" :base-pt="g.basePt.title" :text="s.title" role="heading" :align="g.align.title" :color="c.muted" :weight="600" uppercase :multiline="false" placeholder="Title" @commit="(v) => ctx.update({ title: v })" />
  <TextBox :box="g.boxes.quote" fit-key="quote" :base-pt="g.basePt.quote" :text="quote.text" role="heading" :align="g.align.title" valign="center" :color="c.title" italic placeholder="Quote" @commit="(v) => ctx.update({ quote: { ...quote, text: v } })" />
  <TextBox :box="g.boxes.quoteAuthor" fit-key="quoteAuthor" :base-pt="g.basePt.quoteAuthor" :text="quote.author ? `— ${quote.author}` : ''" :align="g.align.title" :color="c.muted" placeholder="Author" @commit="(v) => ctx.update({ quote: { ...quote, author: v.replace(/^—\s*/, '') || null } })" />
</template>

<style scoped>
.mark {
  position: absolute;
  font: 700 140px/1 Georgia, serif;
  opacity: 0.5;
}
</style>
