import type { Deck, Slide } from "../deck/types.ts";
import { sampleSlide } from "../layout/samples.ts";
import type { LayoutId, StyleProfile } from "../types.ts";

export function sampleLayouts(profile: Pick<StyleProfile, "layouts">, max = 10): LayoutId[] {
  const styleLayouts = profile.layouts.map((l) => l.id).filter((id) => id !== "title" && id !== "closing");
  const unique = [...new Set(styleLayouts)].slice(0, Math.max(1, max - 2));
  return ["title", ...unique, "closing"];
}

export function buildSampleDeck(profile: StyleProfile, title: string): { deck: Deck; slides: Slide[] } {
  const aspect = profile.aspect === "4:3" ? "4:3" : "16:9";
  const slides = sampleLayouts(profile).map((layout) => sampleSlide(layout, aspect));
  const deck = { id: "eval-sample", title, aspect, slides } as unknown as Deck;
  return { deck, slides };
}

export const EVAL_BRIEF = [
  "Quarterly review for the leadership team of a regional health programme.",
  "Cover: results against targets, three highlights, a small table of province figures, a roadmap for the next four quarters, risks and the decisions needed.",
  "Keep it clear and factual. Use short bullets. English with Khmer titles where the style uses them.",
].join(" ");
