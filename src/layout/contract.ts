import type { ImageSlot } from "../deck/types.ts";
import type { LayoutId } from "../types.ts";

export type ContentField = "title" | "subtitle" | "kicker" | "bullets" | "body" | "columns" | "cards" | "number" | "quote" | "chart" | "table" | "timeline";

export type LayoutContract = {
  required: ContentField[];
  optional: ContentField[];
  imageSlot: ImageSlot | null;
  imageRequired: boolean;
  minItems?: number;
  maxItems?: number;
  oneOf?: ContentField[];
};

export const LAYOUT_CONTRACT: Record<LayoutId, LayoutContract> = {
  title: { required: ["title"], optional: ["subtitle", "kicker"], imageSlot: "full-bg", imageRequired: false },
  section: { required: ["title"], optional: ["subtitle", "kicker"], imageSlot: "full-bg", imageRequired: false },
  agenda: { required: ["title", "bullets"], optional: [], imageSlot: null, imageRequired: false, minItems: 3, maxItems: 7 },
  bullets: { required: ["title", "bullets"], optional: ["body"], imageSlot: null, imageRequired: false },
  "two-column": { required: ["title", "columns"], optional: [], imageSlot: null, imageRequired: false, minItems: 2, maxItems: 2 },
  "image-left": { required: ["title"], optional: ["bullets", "body"], oneOf: ["bullets", "body"], imageSlot: "left-half", imageRequired: true },
  "image-right": { required: ["title"], optional: ["bullets", "body"], oneOf: ["bullets", "body"], imageSlot: "right-half", imageRequired: true },
  "full-image": { required: ["title"], optional: ["subtitle"], imageSlot: "full-bg", imageRequired: true },
  "big-number": { required: ["title", "number"], optional: ["body"], imageSlot: null, imageRequired: false },
  cards: { required: ["title", "cards"], optional: [], imageSlot: null, imageRequired: false, minItems: 2, maxItems: 12 },
  quote: { required: ["quote"], optional: ["title"], imageSlot: null, imageRequired: false },
  chart: { required: ["title", "chart"], optional: ["body"], imageSlot: null, imageRequired: false },
  table: { required: ["title", "table"], optional: [], imageSlot: null, imageRequired: false },
  timeline: { required: ["title", "timeline"], optional: [], imageSlot: null, imageRequired: false, minItems: 3, maxItems: 6 },
  comparison: { required: ["title", "columns"], optional: ["body"], imageSlot: null, imageRequired: false, minItems: 2, maxItems: 2 },
  closing: { required: ["title"], optional: ["subtitle"], imageSlot: "full-bg", imageRequired: false },
};

export const CARD_LIMITS = { min: 2, max: 12 };

export function cardColumns(count: number): number {
  const n = Math.max(1, count);
  if (n <= 4) return n;
  if (n <= 6 || n === 9) return 3;
  return 4;
}

export const TABLE_LIMITS = { maxCols: 6, maxRows: 8 };

export function allowedFields(layout: LayoutId): Set<ContentField> {
  const c = LAYOUT_CONTRACT[layout];
  return new Set([...c.required, ...c.optional]);
}

export function imageSlotFor(layout: LayoutId): ImageSlot | null {
  return LAYOUT_CONTRACT[layout].imageSlot;
}

export function imageAspectForSlot(slot: ImageSlot, deckAspect: "16:9" | "4:3"): "16:9" | "4:3" | "1:1" | "3:4" | "9:16" {
  if (slot === "full-bg") return deckAspect;
  if (slot === "left-half" || slot === "right-half") return deckAspect === "16:9" ? "1:1" : "3:4";
  if (slot === "card") return "1:1";
  return "4:3";
}
