<script setup lang="ts">
import { computed } from "vue";
import type { FreeElement } from "@server/deck/types.ts";
import { resolveColor } from "@shared/colors.ts";
import { deckFileUrl } from "@/api.ts";
import TextBox from "./TextBox.vue";
import { useRender } from "./context.ts";

const props = defineProps<{ layer: "back" | "front" }>();
const ctx = useRender();
const all = computed(() => ctx.slide.value.elements ?? []);
const elements = computed(() => all.value.filter((e) => (props.layer === "back") === Boolean(e.behind)));
const palette = computed(() => ctx.profile.value.palette);

const color = (v: string, fallback: string | null = null) => resolveColor(palette.value, v) ?? fallback;

function boxOf(el: FreeElement) {
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}

function commitText(id: string, text: string) {
  ctx.update({ elements: all.value.map((e) => (e.id === id ? { ...e, text } : e)) });
}

function shapeStyle(el: FreeElement) {
  const fill = color(el.fill);
  const stroke = color(el.stroke);
  const base: Record<string, string> = {
    left: `${el.x}px`,
    top: `${el.y}px`,
    width: `${el.w}px`,
    height: `${el.h}px`,
    opacity: String(el.opacity),
  };
  if (el.shape === "line") {
    return { ...base, height: `${Math.max(2, el.strokeWidth || el.h)}px`, background: stroke ?? fill ?? palette.value.text };
  }
  return {
    ...base,
    background: fill ?? "transparent",
    border: stroke && el.strokeWidth ? `${el.strokeWidth}px solid ${stroke}` : "none",
    borderRadius: el.shape === "ellipse" ? "50%" : el.shape === "rounded" ? `${Math.min(24, Math.min(el.w, el.h) / 4)}px` : "0",
  };
}

function boxBackground(el: FreeElement) {
  const fill = color(el.fill);
  const stroke = color(el.stroke);
  return {
    left: `${el.x}px`,
    top: `${el.y}px`,
    width: `${el.w}px`,
    height: `${el.h}px`,
    background: fill ?? "transparent",
    border: stroke && el.strokeWidth ? `${el.strokeWidth}px solid ${stroke}` : "none",
    opacity: String(el.opacity),
  };
}
</script>

<template>
  <template v-for="el in elements" :key="el.id">
    <div v-if="el.kind === 'shape'" class="free-shape" :data-element="el.id" :style="shapeStyle(el)" />
    <img
      v-else-if="el.kind === 'image' && el.file && ctx.deckId.value"
      class="free-image"
      :data-element="el.id"
      :src="deckFileUrl(ctx.deckId.value, el.file)"
      alt=""
      draggable="false"
      :style="{ left: `${el.x}px`, top: `${el.y}px`, width: `${el.w}px`, height: `${el.h}px`, objectFit: el.fit, opacity: el.opacity }"
    />
    <template v-else-if="el.kind === 'text'">
      <div v-if="color(el.fill) || (color(el.stroke) && el.strokeWidth)" class="free-shape" :style="boxBackground(el)" />
      <TextBox
        :data-element-text="el.id"
        :box="boxOf(el)"
        :fit-key="`el:${el.id}`"
        :base-pt="el.fontSize"
        :text="el.text"
        :align="el.align"
        :valign="el.valign === 'middle' ? 'center' : el.valign"
        :color="color(el.color, palette.text) ?? undefined"
        :weight="el.bold ? 700 : 400"
        :italic="el.italic"
        placeholder="Text"
        @commit="(v) => commitText(el.id, v)"
      />
    </template>
  </template>
</template>

<style scoped>
.free-shape,
.free-image {
  position: absolute;
}
</style>
