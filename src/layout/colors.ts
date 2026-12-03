import type { DesignColor, SlideDesign } from "../deck/types.ts";
import type { StyleProfile } from "../types.ts";
import type { TextTone } from "./geometry.ts";

export type SlideColors = { title: string; text: string; muted: string; accent: string; primary: string; surface: string };

export function designColor(palette: StyleProfile["palette"], c: DesignColor): string {
  if (c === "white") return "#FFFFFF";
  if (c === "black") return "#111111";
  return palette[c];
}

export function slideColors(palette: StyleProfile["palette"], tone: TextTone, design?: SlideDesign | null): SlideColors {
  const base: SlideColors =
    tone === "on-dark"
      ? { title: "#FFFFFF", text: "#FFFFFF", muted: "#E2E6EB", accent: palette.accent, primary: palette.primary, surface: palette.surface }
      : { title: palette.primary, text: palette.text, muted: palette.mutedText, accent: palette.accent, primary: palette.primary, surface: palette.surface };
  if (design?.titleColor) base.title = designColor(palette, design.titleColor);
  if (design?.textColor) {
    base.text = designColor(palette, design.textColor);
    base.muted = base.text;
  }
  return base;
}

export const SERIES_KEYS: (keyof StyleProfile["palette"])[] = ["primary", "accent", "secondary", "mutedText"];

export function seriesColors(palette: StyleProfile["palette"]): string[] {
  return SERIES_KEYS.map((k) => palette[k]);
}

export function weightValue(weight: StyleProfile["typography"]["weight"]): number {
  return weight === "light" ? 300 : weight === "regular" ? 400 : 700;
}

export function slideBackground(palette: StyleProfile["palette"], design?: SlideDesign | null): string {
  return design?.background ? designColor(palette, design.background) : palette.background;
}

export function decorFill(palette: StyleProfile["palette"], key: keyof StyleProfile["palette"], design?: SlideDesign | null): string {
  return design?.decorColor ? designColor(palette, design.decorColor) : palette[key];
}

export function resolveColor(palette: StyleProfile["palette"], value: string): string | null {
  if (!value || value === "none") return null;
  if (value.startsWith("#")) return value;
  if (value === "white") return "#FFFFFF";
  if (value === "black") return "#111111";
  return (palette as Record<string, string>)[value] ?? null;
}
