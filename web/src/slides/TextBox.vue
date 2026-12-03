<script setup lang="ts">
import { computed, ref } from "vue";
import type { Box } from "@shared/geometry.ts";
import { lineHeightFor } from "@shared/text.ts";
import { boxStyle, useRender } from "./context.ts";
import { readPlain, vPlain } from "./plain.ts";
import { useFit } from "./useFit.ts";

const props = withDefaults(
  defineProps<{
    box: Box | undefined;
    fitKey: string;
    basePt: number;
    text: string;
    role?: "heading" | "body";
    align?: "left" | "center" | "right";
    valign?: "top" | "center" | "bottom";
    color?: string;
    weight?: number;
    uppercase?: boolean;
    italic?: boolean;
    multiline?: boolean;
    placeholder?: string;
  }>(),
  { role: "body", align: "left", valign: "top", multiline: true, placeholder: "" },
);

const emit = defineEmits<{ commit: [text: string] }>();
const ctx = useRender();
const outer = ref<HTMLElement | null>(null);
const inner = ref<HTMLElement | null>(null);
const { size, overflow, fit } = useFit(
  () => props.fitKey,
  () => props.basePt,
  outer,
  inner,
  [() => props.text, () => props.box?.w, () => props.box?.h],
);

const family = computed(() => (props.role === "heading" ? "var(--heading-font)" : "var(--body-font)"));
const editable = computed(() => ctx.editable.value);

function onBlur(e: FocusEvent) {
  const value = readPlain(e.target as HTMLElement);
  if (value !== props.text) emit("commit", value);
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Enter" && !props.multiline) {
    e.preventDefault();
    (e.target as HTMLElement).blur();
  }
  if (e.key === "Escape") (e.target as HTMLElement).blur();
}
</script>

<template>
  <div
    v-if="box && (text || editable)"
    ref="outer"
    class="text-box"
    :class="[`v-${valign}`, { editing: editable }]"
    :style="{ ...boxStyle(box) }"
  >
    <div
      ref="inner"
      v-plain="text"
      class="text-inner"
      :contenteditable="editable ? 'plaintext-only' : 'false'"
      :data-placeholder="placeholder"
      :style="{
        fontSize: `${size}pt`,
        fontFamily: family,
        textAlign: align,
        color,
        fontWeight: weight,
        lineHeight: lineHeightFor(text),
        textTransform: uppercase ? 'uppercase' : 'none',
        fontStyle: italic ? 'italic' : 'normal',
      }"
      @blur="onBlur"
      @keydown="onKey"
      @input="fit"
    />
    <span v-if="overflow && editable" class="overflow-badge" style="right: 0; top: -18px">overflow</span>
  </div>
</template>

<style scoped>
.text-box {
  position: absolute;
  display: flex;
  flex-direction: column;
}
.text-box.v-center {
  justify-content: center;
}
.text-box.v-bottom {
  justify-content: flex-end;
}
.text-inner {
  white-space: pre-wrap;
  overflow-wrap: break-word;
  outline: none;
  min-height: 1em;
}
.editing .text-inner:hover {
  box-shadow: 0 0 0 2px rgba(45, 91, 215, 0.25);
}
.editing .text-inner:focus {
  box-shadow: 0 0 0 2px rgba(45, 91, 215, 0.7);
}
.text-inner:empty::before {
  content: attr(data-placeholder);
  opacity: 0;
}
.editing:hover .text-inner:empty::before,
.text-inner:focus:empty::before {
  opacity: 0.35;
}
</style>
