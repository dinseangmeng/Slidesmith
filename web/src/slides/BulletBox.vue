<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import type { Box } from "@shared/geometry.ts";
import { hasKhmer, LINE_HEIGHT } from "@shared/text.ts";
import { boxStyle, useRender } from "./context.ts";
import { readPlain, vPlain } from "./plain.ts";
import { useFit } from "./useFit.ts";

const props = withDefaults(
  defineProps<{
    box: Box | undefined;
    fitKey: string;
    basePt: number;
    items: string[];
    color?: string;
    bulletColor?: string;
    align?: "left" | "center" | "right";
    numbered?: boolean;
    heading?: string | null;
    headingColor?: string;
  }>(),
  { align: "left", numbered: false, heading: null },
);

const emit = defineEmits<{ commit: [items: string[]]; commitHeading: [text: string] }>();
const ctx = useRender();
const outer = ref<HTMLElement | null>(null);
const inner = ref<HTMLElement | null>(null);
const list = ref<HTMLElement | null>(null);
const { size, overflow, fit } = useFit(
  () => props.fitKey,
  () => props.basePt,
  outer,
  inner,
  [() => props.items.join("\n"), () => props.heading, () => props.box?.w, () => props.box?.h],
);

const editable = computed(() => ctx.editable.value);
const glyph = computed(() => (props.numbered ? "number" : ctx.geometry.value.bulletGlyph));
const lineHeight = computed(() => {
  const measured = ctx.geometry.value.bodyLineHeight;
  if (props.items.length >= 2 && measured > 0) return measured;
  return props.items.some(hasKhmer) || hasKhmer(props.heading) ? LINE_HEIGHT.khmer : LINE_HEIGHT.latin;
});
const shown = computed(() => (props.items.length || !editable.value ? props.items : [""]));

function focusItem(i: number) {
  nextTick(() => {
    const el = list.value?.querySelectorAll<HTMLElement>("li .item-text")[i];
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
}

function current(): string[] {
  const nodes = list.value?.querySelectorAll<HTMLElement>("li .item-text") ?? [];
  return Array.from(nodes).map((n) => readPlain(n));
}

function commitAll() {
  const next = current().filter((t, i, all) => t || i < all.length - 1);
  const cleaned = next.filter((t) => t.trim());
  if (cleaned.join("\n") !== props.items.join("\n")) emit("commit", cleaned);
}

function onKey(e: KeyboardEvent, i: number) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    const items = current();
    items.splice(i + 1, 0, "");
    emit("commit", items);
    focusItem(i + 1);
  } else if (e.key === "Backspace" && !readPlain(e.target as HTMLElement) && shown.value.length > 1) {
    e.preventDefault();
    const items = current();
    items.splice(i, 1);
    emit("commit", items);
    focusItem(Math.max(0, i - 1));
  } else if (e.key === "Escape") (e.target as HTMLElement).blur();
}

function onBlur(e: FocusEvent) {
  const next = e.relatedTarget as HTMLElement | null;
  if (next && list.value?.contains(next)) return;
  commitAll();
}

function onHeadingBlur(e: FocusEvent) {
  const value = readPlain(e.target as HTMLElement);
  if (value !== (props.heading ?? "")) emit("commitHeading", value);
}
</script>

<template>
  <div v-if="box && (items.length || editable)" ref="outer" class="bullet-box" :class="{ editing: editable }" :style="boxStyle(box)">
    <div ref="inner" class="inner" :style="{ fontSize: `${size}pt`, lineHeight, color, textAlign: align }">
      <div
        v-if="heading !== null"
        v-plain="heading ?? ''"
        class="col-heading"
        :contenteditable="editable ? 'plaintext-only' : 'false'"
        data-placeholder="Heading"
        :style="{ color: headingColor }"
        @blur="onHeadingBlur"
        @keydown.enter.prevent="($event.target as HTMLElement).blur()"
      />
      <ul ref="list" :class="{ numbered }">
        <li v-for="(item, i) in shown" :key="i" :class="{ dash: glyph === 'dash', bare: glyph === 'none' }" :style="{ '--bullet': bulletColor }">
          <span class="marker">{{ numbered ? `${i + 1}.` : "" }}</span>
          <span
            v-plain="item"
            class="item-text"
            :contenteditable="editable ? 'plaintext-only' : 'false'"
            data-placeholder="Bullet"
            @keydown="onKey($event, i)"
            @blur="onBlur"
            @input="fit"
          />
        </li>
      </ul>
    </div>
    <span v-if="overflow && editable" class="overflow-badge" style="right: 0; top: -18px">overflow</span>
  </div>
</template>

<style scoped>
.bullet-box {
  position: absolute;
  font-family: var(--body-font);
}
.inner {
  width: 100%;
}
.col-heading {
  font-family: var(--heading-font);
  font-weight: 700;
  font-size: 1.15em;
  margin-bottom: 0.4em;
  outline: none;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  gap: 0.6em;
  margin-bottom: 0.45em;
}
.marker {
  flex: none;
  width: 0.5em;
  position: relative;
}
ul:not(.numbered) .marker::before {
  content: "";
  position: absolute;
  top: 0.55em;
  left: 0;
  width: 0.42em;
  height: 0.42em;
  border-radius: 50%;
  background: var(--bullet, currentColor);
}
ul li.dash .marker::before {
  content: "–";
  background: none;
  width: auto;
  height: auto;
  top: 0;
  font-weight: 700;
}
ul li.bare .marker {
  display: none;
}
ul.numbered .marker {
  width: 1.4em;
  color: var(--bullet);
  font-weight: 700;
}
.item-text {
  flex: 1;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  outline: none;
  min-width: 2em;
}
.editing .item-text:hover,
.editing .col-heading:hover {
  box-shadow: 0 0 0 2px rgba(45, 91, 215, 0.25);
}
.editing .item-text:focus,
.editing .col-heading:focus {
  box-shadow: 0 0 0 2px rgba(45, 91, 215, 0.7);
}
.item-text:empty::before,
.col-heading:empty::before {
  content: attr(data-placeholder);
  opacity: 0;
}
.editing:hover .item-text:empty::before,
.editing:hover .col-heading:empty::before,
.item-text:focus:empty::before,
.col-heading:focus:empty::before {
  opacity: 0.35;
}
</style>
