<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, type Component } from "vue";
import type { Slide } from "@server/deck/types.ts";
import type { LayoutId, StyleProfile } from "@server/types.ts";
import { decorFill, slideBackground, slideColors } from "@shared/colors.ts";
import { boxes, wavePaths, type Aspect } from "@shared/geometry.ts";
import { deckFileUrl, styleFileUrl } from "@/api.ts";
import { fontStack, loadFonts } from "@/fonts.ts";
import { boxStyle, RENDER_CONTEXT, type RenderContext, type SlidePatch } from "./context.ts";
import SelectLayer from "./SelectLayer.vue";
import FreeElements from "./FreeElements.vue";
import AgendaLayout from "./layouts/AgendaLayout.vue";
import BigNumberLayout from "./layouts/BigNumberLayout.vue";
import BulletsLayout from "./layouts/BulletsLayout.vue";
import CardsLayout from "./layouts/CardsLayout.vue";
import ChartLayout from "./layouts/ChartLayout.vue";
import ClosingLayout from "./layouts/ClosingLayout.vue";
import ComparisonLayout from "./layouts/ComparisonLayout.vue";
import FullImageLayout from "./layouts/FullImageLayout.vue";
import ImageLeftLayout from "./layouts/ImageLeftLayout.vue";
import ImageRightLayout from "./layouts/ImageRightLayout.vue";
import QuoteLayout from "./layouts/QuoteLayout.vue";
import SectionLayout from "./layouts/SectionLayout.vue";
import TableLayout from "./layouts/TableLayout.vue";
import TimelineLayout from "./layouts/TimelineLayout.vue";
import TitleLayout from "./layouts/TitleLayout.vue";
import TwoColumnLayout from "./layouts/TwoColumnLayout.vue";

const LAYOUTS: Record<LayoutId, Component> = {
  title: TitleLayout,
  section: SectionLayout,
  agenda: AgendaLayout,
  bullets: BulletsLayout,
  "two-column": TwoColumnLayout,
  "image-left": ImageLeftLayout,
  "image-right": ImageRightLayout,
  "full-image": FullImageLayout,
  "big-number": BigNumberLayout,
  cards: CardsLayout,
  quote: QuoteLayout,
  chart: ChartLayout,
  table: TableLayout,
  timeline: TimelineLayout,
  comparison: ComparisonLayout,
  closing: ClosingLayout,
};

const props = withDefaults(
  defineProps<{
    slide: Slide;
    profile: StyleProfile;
    aspect: Aspect;
    styleId?: string | null;
    deckId?: string | null;
    imageUrl?: string | null;
    editable?: boolean;
    measure?: boolean;
    width?: number | null;
    showImagePlaceholderText?: boolean;
    selectable?: boolean;
    selected?: string | null;
    editingName?: string | null;
    pageNumber?: number | null;
  }>(),
  { styleId: null, deckId: null, imageUrl: null, editable: false, measure: true, width: null, showImagePlaceholderText: true, selectable: false, selected: null, editingName: null, pageNumber: null },
);

const emit = defineEmits<{ update: [patch: SlidePatch]; fit: [fit: Record<string, number>, overflow: string[]]; box: [name: string, box: { x: number; y: number; w: number; h: number }]; select: [name: string | null]; edit: [name: string, x: number, y: number] }>();

const frame = ref<HTMLElement | null>(null);
const measuredWidth = ref(0);
let observer: ResizeObserver | null = null;

const geometry = computed(() => boxes(props.slide.layout, props.aspect, props.profile, props.slide));
const scale = computed(() => (props.width ?? measuredWidth.value) / geometry.value.canvas.w);

const resolvedImage = computed(() => {
  if (props.imageUrl) return props.imageUrl;
  const file = props.slide.image?.file;
  return file && props.deckId ? deckFileUrl(props.deckId, file) : null;
});

const logoUrl = computed(() => (props.profile.logo.file && props.styleId ? styleFileUrl(props.styleId, props.profile.logo.file) : null));

const colors = computed(() => slideColors(props.profile.palette, geometry.value.tone, props.slide.design));
const extraLogoUrl = computed(() => (props.slide.design?.logo && props.deckId ? deckFileUrl(props.deckId, props.slide.design.logo.file) : null));

const fitState = new Map<string, { pt: number; overflow: boolean }>();
let fitTimer: number | undefined;

function flushFit() {
  const fit: Record<string, number> = {};
  const overflow: string[] = [];
  for (const [k, v] of fitState) {
    fit[k] = v.pt;
    if (v.overflow) overflow.push(k);
  }
  emit("fit", fit, overflow);
}

const ctx: RenderContext = {
  slide: computed(() => props.slide),
  profile: computed(() => props.profile),
  geometry,
  editable: computed(() => props.editable),
  measure: computed(() => props.measure),
  imageUrl: resolvedImage,
  deckId: computed(() => props.deckId),
  colors,
  update: (patch) => emit("update", patch),
  reportFit: (key, pt, overflow) => {
    const prev = fitState.get(key);
    if (prev && prev.pt === pt && prev.overflow === overflow) return;
    fitState.set(key, { pt, overflow });
    window.clearTimeout(fitTimer);
    fitTimer = window.setTimeout(flushFit, 120);
  },
  storedFit: (key) => props.slide.fit?.[key],
};
provide(RENDER_CONTEXT, ctx);

watch(
  () => [props.slide.id, props.slide.layout],
  () => fitState.clear(),
);

watch(
  () => props.profile.fonts,
  (f) => loadFonts([f.heading, f.body, f.khmerHeading, f.khmerBody]),
  { immediate: true, deep: true },
);

const cssVars = computed(() => ({
  "--heading-font": fontStack(props.profile.fonts.heading, props.profile.fonts.khmerHeading),
  "--body-font": fontStack(props.profile.fonts.body, props.profile.fonts.khmerBody),
  width: `${geometry.value.canvas.w}px`,
  height: `${geometry.value.canvas.h}px`,
  transform: `scale(${scale.value})`,
  background: slideBackground(props.profile.palette, props.slide.design),
  color: props.profile.palette.text,
}));

const logoPosition = computed(() => {
  const pos = props.profile.logo.position;
  return pos.endsWith("right") ? "right center" : pos === "center" ? "center" : "left center";
});

onMounted(() => {
  if (props.width || !frame.value) return;
  measuredWidth.value = frame.value.clientWidth;
  observer = new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect.width;
    if (w) measuredWidth.value = w;
  });
  observer.observe(frame.value);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.clearTimeout(fitTimer);
});
</script>

<template>
  <div ref="frame" class="slide-frame" :style="{ width: width ? `${width}px` : '100%', height: `${geometry.canvas.h * scale}px` }">
    <div class="slide" :style="cssVars">
      <template v-if="geometry.boxes.image">
        <img v-if="resolvedImage" class="slide-image" :src="resolvedImage" alt="" :style="boxStyle(geometry.boxes.image)" draggable="false" />
        <div v-else class="image-placeholder" :style="{ ...boxStyle(geometry.boxes.image), background: profile.palette.surface, color: profile.palette.mutedText }">
          <div class="ph-inner">
            <div class="ph-icon">▧</div>
            <div v-if="showImagePlaceholderText" class="ph-text">
              {{ slide.image?.status === "generating" ? "Generating image…" : slide.image?.status === "failed" ? `Image failed: ${slide.image.error ?? ""}` : slide.image?.prompt || "Image" }}
            </div>
          </div>
        </div>
      </template>
      <div v-if="geometry.boxes.scrim" class="layer" :style="{ ...boxStyle(geometry.boxes.scrim), background: geometry.tone === 'on-light' ? '#FFFFFF' : '#000000', opacity: geometry.scrimOpacity }" />
      <div v-if="geometry.boxes.panel" class="layer" :style="{ ...boxStyle(geometry.boxes.panel), background: profile.palette.surface, opacity: 0.94 }" />
      <template v-for="(d, i) in geometry.decor" :key="i">
        <svg v-if="d.kind === 'waves'" class="layer" :style="{ ...boxStyle(d.box), opacity: d.opacity }" :viewBox="`0 0 ${d.box.w} ${d.box.h}`" preserveAspectRatio="none" aria-hidden="true">
          <polyline v-for="(path, p) in wavePaths({ x: 0, y: 0, w: d.box.w, h: d.box.h })" :key="p" :points="path.map((pt) => `${pt.x},${pt.y}`).join(' ')" fill="none" :stroke="decorFill(profile.palette, d.color, slide.design)" stroke-width="1.5" />
        </svg>
        <div
          v-else
          class="layer"
          :style="{
            ...boxStyle(d.box),
            background: d.kind === 'wash' ? `linear-gradient(135deg, transparent 0%, ${decorFill(profile.palette, d.color, slide.design)} 100%)` : decorFill(profile.palette, d.color, slide.design),
            opacity: d.opacity,
            clipPath: d.kind === 'triangle' ? 'polygon(100% 0, 100% 100%, 0 100%)' : 'none',
          }"
        />
      </template>
      <FreeElements layer="back" />
      <component :is="LAYOUTS[slide.layout]" :key="slide.layout" />
      <FreeElements layer="front" />
      <img v-if="geometry.boxes.logo && logoUrl" class="logo" :src="logoUrl" alt="" :style="{ ...boxStyle(geometry.boxes.logo), objectPosition: logoPosition }" draggable="false" />
      <img
        v-if="geometry.boxes.logo2 && extraLogoUrl"
        class="logo"
        :src="extraLogoUrl"
        alt=""
        :style="{ ...boxStyle(geometry.boxes.logo2), objectPosition: slide.design!.logo!.position.endsWith('right') ? 'right center' : 'left center' }"
        draggable="false"
      />
      <div
        v-if="geometry.boxes.pageNumber && pageNumber"
        class="page-number"
        :style="{
          ...boxStyle(geometry.boxes.pageNumber),
          color: geometry.pageNumberOnDecor || geometry.tone === 'on-dark' ? '#FFFFFF' : profile.palette.mutedText,
          justifyContent: slide.design?.pageNumber?.endsWith('left') ? 'flex-start' : 'flex-end',
        }"
      >
        {{ pageNumber }}
      </div>
      <SelectLayer
        v-if="selectable"
        :geometry="geometry"
        :elements="slide.elements ?? []"
        :scale="scale"
        :selected="selected"
        :editing="editingName"
        :overridden="Object.keys(slide.design?.boxes ?? {})"
        @select="(n) => emit('select', n)"
        @change="(name, box) => emit('box', name, box)"
        @edit="(n, x, y) => emit('edit', n, x, y)"
      />
    </div>
  </div>
</template>

<style scoped>
.slide-frame {
  position: relative;
  overflow: hidden;
}
.slide {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  overflow: hidden;
  font-family: var(--body-font);
}
.layer,
.slide-image,
.logo,
.image-placeholder {
  position: absolute;
}
.slide-image {
  object-fit: cover;
}
.page-number {
  position: absolute;
  display: flex;
  align-items: center;
  font: 700 19px/1 var(--body-font);
  font-variant-numeric: tabular-nums;
}
.logo {
  object-fit: contain;
}
.image-placeholder {
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  background-image: repeating-linear-gradient(45deg, rgba(0, 0, 0, 0.03) 0 12px, transparent 12px 24px);
}
.ph-inner {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  text-align: right;
  padding: 18px 22px;
  max-width: 46%;
}
.ph-icon {
  font-size: 32px;
  line-height: 1;
  opacity: 0.5;
}
.ph-text {
  font: 14px/1.35 var(--ui-font);
  opacity: 0.85;
  order: -1;
}
</style>
