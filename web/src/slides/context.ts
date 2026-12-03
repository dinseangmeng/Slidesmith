import { inject, type ComputedRef, type InjectionKey } from "vue";
import type { Slide } from "@server/deck/types.ts";
import type { StyleProfile } from "@server/types.ts";
import { weightValue } from "@shared/colors.ts";
import type { SlideGeometry } from "@shared/geometry.ts";

export type SlidePatch = Partial<Omit<Slide, "id">>;

export type RenderContext = {
  slide: ComputedRef<Slide>;
  profile: ComputedRef<StyleProfile>;
  geometry: ComputedRef<SlideGeometry>;
  editable: ComputedRef<boolean>;
  measure: ComputedRef<boolean>;
  imageUrl: ComputedRef<string | null>;
  deckId: ComputedRef<string | null>;
  colors: ComputedRef<{ title: string; text: string; muted: string; accent: string; primary: string; surface: string }>;
  update: (patch: SlidePatch) => void;
  reportFit: (key: string, pt: number, overflow: boolean) => void;
  storedFit: (key: string) => number | undefined;
};

export const RENDER_CONTEXT: InjectionKey<RenderContext> = Symbol("slide-render-context");

export function useRender(): RenderContext {
  const ctx = inject(RENDER_CONTEXT);
  if (!ctx) throw new Error("Slide layout used outside SlideCanvas");
  return ctx;
}


export function boxStyle(box: { x: number; y: number; w: number; h: number } | undefined) {
  if (!box) return { display: "none" };
  return { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` };
}

export function useLayout() {
  const ctx = useRender();
  const titleWeight = () => weightValue(ctx.profile.value.typography.weight);
  const upper = () => ctx.profile.value.typography.titleCase === "upper";
  return { ctx, titleWeight, upper };
}
