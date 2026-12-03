<script setup lang="ts">
import { computed, ref } from "vue";
import type { FreeElement } from "@server/deck/types.ts";
import type { Box, SlideGeometry } from "@shared/geometry.ts";

const props = defineProps<{ geometry: SlideGeometry; elements: FreeElement[]; scale: number; selected: string | null; editing: string | null; overridden: string[] }>();
const emit = defineEmits<{ select: [name: string | null]; change: [name: string, box: Box]; edit: [name: string, x: number, y: number] }>();

type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: Exclude<Handle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const SKIP = new Set(["scrim", "panel"]);

const items = computed(() => {
  const list: { name: string; box: Box; label: string }[] = [];
  for (const [name, box] of Object.entries(props.geometry.boxes)) if (box && !SKIP.has(name)) list.push({ name, box, label: name });
  props.geometry.cards.forEach((box, i) => list.push({ name: `card${i}`, box, label: `card ${i + 1}` }));
  props.elements.forEach((el) => list.push({ name: `el:${el.id}`, box: { x: el.x, y: el.y, w: el.w, h: el.h }, label: el.kind === "text" ? "text" : el.kind }));
  return list;
});

const drag = ref<{ name: string; handle: Handle; startX: number; startY: number; origin: Box; box: Box; moved: boolean } | null>(null);

function begin(e: PointerEvent, name: string, box: Box, handle: Handle) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  if (props.selected !== name) emit("select", name);
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag.value = { name, handle, startX: e.clientX, startY: e.clientY, origin: { ...box }, box: { ...box }, moved: false };
}

function onMove(e: PointerEvent) {
  const d = drag.value;
  if (!d) return;
  const dx = (e.clientX - d.startX) / props.scale;
  const dy = (e.clientY - d.startY) / props.scale;
  if (!d.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
  d.moved = true;
  const snap = (v: number) => (e.altKey ? Math.round(v) : Math.round(v / 4) * 4);
  const o = d.origin;
  let { x, y, w, h } = o;
  if (d.handle === "move") {
    x = snap(o.x + dx);
    y = snap(o.y + dy);
  } else {
    if (d.handle.includes("e")) w = snap(o.w + dx);
    if (d.handle.includes("s")) h = snap(o.h + dy);
    if (d.handle.includes("w")) {
      w = snap(o.w - dx);
      x = o.x + o.w - w;
    }
    if (d.handle.includes("n")) {
      h = snap(o.h - dy);
      y = o.y + o.h - h;
    }
    if (e.shiftKey && o.w && o.h) {
      const ratio = o.w / o.h;
      if (d.handle === "n" || d.handle === "s") w = h * ratio;
      else h = w / ratio;
    }
  }
  const { w: W, h: H } = props.geometry.canvas;
  w = Math.max(8, Math.min(W, w));
  h = Math.max(4, Math.min(H, h));
  x = Math.max(0, Math.min(W - w, x));
  y = Math.max(0, Math.min(H - h, y));
  d.box = { x, y, w, h };
}

function onUp() {
  const d = drag.value;
  drag.value = null;
  if (!d?.moved) return;
  emit("change", d.name, { x: Math.round(d.box.x), y: Math.round(d.box.y), w: Math.round(d.box.w), h: Math.round(d.box.h) });
}

const shown = (name: string, box: Box) => (drag.value?.name === name ? drag.value.box : box);

function handleStyle(h: string, b: Box) {
  const x = h.includes("w") ? 0 : h.includes("e") ? b.w : b.w / 2;
  const y = h.includes("n") ? 0 : h.includes("s") ? b.h : b.h / 2;
  return { left: `${x}px`, top: `${y}px` };
}
</script>

<template>
  <div class="select-layer" :class="{ 'editing-mode': editing }" @pointerdown.self="emit('select', null)" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp">
    <div
      v-for="item in items"
      :key="item.name"
      class="frame"
      :class="{ selected: selected === item.name, editing: editing === item.name, overridden: overridden.includes(item.name), free: item.name.startsWith('el:') }"
      :style="{ left: `${shown(item.name, item.box).x}px`, top: `${shown(item.name, item.box).y}px`, width: `${shown(item.name, item.box).w}px`, height: `${shown(item.name, item.box).h}px` }"
      @pointerdown="begin($event, item.name, item.box, 'move')"
      @dblclick.stop="emit('edit', item.name, $event.clientX, $event.clientY)"
    >
      <template v-if="selected === item.name && editing !== item.name">
        <span class="label">{{ item.label }}</span>
        <span v-if="drag?.name === item.name" class="size">{{ Math.round(shown(item.name, item.box).w) }}×{{ Math.round(shown(item.name, item.box).h) }} · {{ Math.round(shown(item.name, item.box).x) }},{{ Math.round(shown(item.name, item.box).y) }}</span>
        <span v-for="h in HANDLES" :key="h" class="handle" :class="h" :style="handleStyle(h, shown(item.name, item.box))" @pointerdown="begin($event, item.name, item.box, h)" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.select-layer {
  position: absolute;
  inset: 0;
  z-index: 20;
}
.select-layer.editing-mode,
.select-layer.editing-mode .frame {
  pointer-events: none;
}
.frame {
  position: absolute;
  cursor: move;
  touch-action: none;
  outline: 2px solid transparent;
}
.frame:hover {
  outline: 2px dashed rgba(45, 91, 215, 0.45);
}
.frame.selected {
  outline: 3px solid #2d5bd7;
}
.frame.editing {
  pointer-events: none;
  outline: 2px solid rgba(45, 91, 215, 0.5);
}
.label,
.size {
  position: absolute;
  font: 600 14px/1 Inter, system-ui, sans-serif;
  color: white;
  background: #2d5bd7;
  padding: 3px 6px;
  border-radius: 3px;
  pointer-events: none;
  white-space: nowrap;
}
.label {
  top: -24px;
  left: -2px;
}
.size {
  bottom: -24px;
  left: -2px;
  font-weight: 500;
}
.handle {
  position: absolute;
  width: 16px;
  height: 16px;
  margin: -8px 0 0 -8px;
  background: white;
  border: 3px solid #2d5bd7;
  border-radius: 3px;
}
.handle.n,
.handle.s {
  cursor: ns-resize;
}
.handle.e,
.handle.w {
  cursor: ew-resize;
}
.handle.nw,
.handle.se {
  cursor: nwse-resize;
}
.handle.ne,
.handle.sw {
  cursor: nesw-resize;
}
</style>
