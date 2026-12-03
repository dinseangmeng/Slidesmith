<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import type { Deck } from "@server/deck/types.ts";
import { canvasSize } from "@shared/geometry.ts";
import { api, type StyleRecord } from "@/api.ts";
import SlideCanvas from "@/slides/SlideCanvas.vue";

declare global {
  interface Window {
    __PRINT_READY__?: boolean;
    __PRINT_ERROR__?: string;
  }
}

const props = defineProps<{ id: string }>();
const deck = ref<Deck | null>(null);
const style = ref<StyleRecord | null>(null);
const size = computed(() => canvasSize(deck.value?.aspect ?? "16:9"));
const only = Number(new URLSearchParams(location.search).get("slide") ?? "0");
const shown = computed(() => (deck.value ? deck.value.slides.map((s, i) => ({ s, i })).filter(({ i }) => !only || i + 1 === only) : []));

async function imagesLoaded() {
  const imgs = Array.from(document.images);
  await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => ((img.onload = r), (img.onerror = r))))));
}

onMounted(async () => {
  try {
    deck.value = await api.get<Deck>(`/decks/${props.id}`);
    style.value = await api.get<StyleRecord>(`/styles/${deck.value.styleId}`);
    if (!style.value.profile) throw new Error("Style has no profile");
    const pageStyle = document.createElement("style");
    pageStyle.textContent = `@page { size: ${size.value.w}px ${size.value.h}px; margin: 0 } html, body { background: white !important; overflow: visible !important; height: auto !important; }`;
    document.head.appendChild(pageStyle);
    await nextTick();
    await document.fonts.ready;
    await imagesLoaded();
    await new Promise((r) => setTimeout(r, 600));
    await document.fonts.ready;
    window.__PRINT_READY__ = true;
  } catch (e) {
    window.__PRINT_ERROR__ = (e as Error).message;
  }
});
</script>

<template>
  <div v-if="deck && style?.profile" class="print">
    <div v-for="{ s, i } in shown" :key="s.id" class="print-page" :style="{ width: `${size.w}px`, height: `${size.h}px` }">
      <SlideCanvas :slide="s" :profile="style.profile" :aspect="deck.aspect" :style-id="deck.styleId" :deck-id="deck.id" :width="size.w" :show-image-placeholder-text="false" :page-number="i + 1" />
    </div>
  </div>
</template>

<style scoped>
.print {
  background: white;
}
.print-page {
  overflow: hidden;
  break-after: page;
  page-break-after: always;
}
.print-page:last-child {
  break-after: auto;
  page-break-after: auto;
}
</style>
