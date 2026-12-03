<script setup lang="ts">
import { computed } from "vue";
import TextBox from "../TextBox.vue";
import SlideTitle from "./SlideTitle.vue";
import { boxStyle, useLayout } from "../context.ts";
import { cardInnerBoxes } from "@shared/geometry.ts";
import type { SlideCard } from "@server/deck/types.ts";
import { deckFileUrl } from "@/api.ts";

const { ctx } = useLayout();
const g = ctx.geometry;
const s = ctx.slide;
const c = ctx.colors;

const items = computed(() =>
  g.value.cards.map((box, i) => {
    const card: SlideCard = s.value.cards[i] ?? { heading: "", text: "", icon: null };
    const withImage = Boolean(card.icon || card.image?.file);
    return { box, card, inner: cardInnerBoxes(box, g.value.basePt, withImage, g.value.align.body) };
  }),
);

function imageUrl(card: SlideCard): string | null {
  const deckId = ctx.deckId.value;
  return card.image?.file && deckId ? deckFileUrl(deckId, card.image.file) : null;
}

function setCard(i: number, patch: Partial<SlideCard>) {
  const cards = g.value.cards.map((_, idx) => s.value.cards[idx] ?? { heading: "", text: "", icon: null });
  cards[i] = { ...cards[i]!, ...patch };
  ctx.update({ cards: cards.filter((cd, idx) => idx < s.value.cards.length || cd.heading || cd.text) });
}
</script>

<template>
  <SlideTitle />
  <template v-for="(item, i) in items" :key="i">
    <div class="card-bg" :style="{ ...boxStyle(item.box), background: c.surface, borderTop: `6px solid ${c.accent}` }" />
    <template v-if="item.inner.image">
      <img v-if="imageUrl(item.card)" class="card-image" :src="imageUrl(item.card)!" alt="" :style="boxStyle(item.inner.image)" draggable="false" />
      <div v-else class="card-image placeholder" :style="{ ...boxStyle(item.inner.image), borderColor: c.muted, color: c.muted }">
        <span>{{ item.card.image?.status === "generating" || item.card.image?.status === "pending" ? "…" : item.card.icon }}</span>
      </div>
    </template>
    <TextBox :box="item.inner.heading" :fit-key="`cardHeading${i}`" :base-pt="g.basePt.cardHeading" :text="item.card.heading" role="heading" :align="g.align.body" :color="c.title" :weight="700" placeholder="Heading" @commit="(v) => setCard(i, { heading: v })" />
    <TextBox :box="item.inner.text" :fit-key="`card${i}`" :base-pt="g.basePt.card" :text="item.card.text" :align="g.align.body" :color="c.text" placeholder="Text" @commit="(v) => setCard(i, { text: v })" />
  </template>
</template>

<style scoped>
.card-bg {
  position: absolute;
  border-radius: 4px;
}
.card-image {
  position: absolute;
  object-fit: contain;
  border-radius: 3px;
}
.card-image.placeholder {
  border: 2px dashed;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 13px/1.2 var(--ui-font);
  text-align: center;
  padding: 6px;
  opacity: 0.6;
}
</style>
