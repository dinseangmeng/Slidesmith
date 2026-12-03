import type { StyleProfile } from "../types.ts";
import { chroma, deltaE, hexToRgb, NEUTRAL_CHROMA, type Rgb } from "./color.ts";

export type WeightedColor = { hex: string; count: number };
export type WeightedFont = { name: string; count: number };

const BRAND_KEYS = ["primary", "secondary", "accent"] as const;

export function colorExtractionScore(palette: StyleProfile["palette"], used: WeightedColor[], opts: { tolerance?: number; falloff?: number; top?: number } = {}): number | null {
  const tolerance = opts.tolerance ?? 12;
  const falloff = opts.falloff ?? 25;
  const top = used
    .map((c) => ({ rgb: hexToRgb(c.hex), count: c.count }))
    .filter((c): c is { rgb: Rgb; count: number } => c.rgb !== null)
    .sort((a, b) => b.count - a.count)
    .slice(0, opts.top ?? 12);
  if (!top.length) return null;
  let credit = 0;
  let counted = 0;
  for (const key of BRAND_KEYS) {
    const rgb = hexToRgb(palette[key]);
    if (!rgb) continue;
    const best = Math.min(...top.map((c) => deltaE(rgb, c.rgb)));
    credit += best <= tolerance ? 1 : Math.max(0, 1 - (best - tolerance) / falloff);
    counted++;
  }
  const strong = top.filter((c) => chroma(c.rgb) >= NEUTRAL_CHROMA).slice(0, 3);
  for (const color of strong) {
    const best = Math.min(...BRAND_KEYS.map((k) => hexToRgb(palette[k])).filter((v): v is Rgb => v !== null).map((v) => deltaE(color.rgb, v)));
    credit += best <= tolerance ? 1 : Math.max(0, 1 - (best - tolerance) / falloff);
    counted++;
  }
  return counted ? Math.round((credit / counted) * 100) : null;
}

export function fontExtractionScore(fonts: StyleProfile["fonts"], used: WeightedFont[]): number | null {
  const total = used.reduce((n, f) => n + f.count, 0);
  if (!total) return null;
  const known = new Set([fonts.heading, fonts.body, fonts.khmerHeading, fonts.khmerBody, ...fonts.alsoUsed].filter((n): n is string => Boolean(n)).map((n) => n.toLowerCase()));
  const covered = used.filter((f) => known.has(f.name.toLowerCase())).reduce((n, f) => n + f.count, 0);
  return Math.round((covered / total) * 100);
}
