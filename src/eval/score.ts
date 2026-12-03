import type { LayoutId } from "../types.ts";

export type EvalMetrics = {
  palette: number;
  fonts: number;
  layouts: number;
  logo: number | null;
  export: number;
  refColors: number | null;
  refFonts: number | null;
  renderColors?: number | null;
};

export const WEIGHTS = { palette: 15, refColors: 10, renderColors: 10, fonts: 10, refFonts: 10, export: 25, layouts: 10, logo: 10 } as const;

export const PASS_SCORE = 80;

export function totalScore(metrics: EvalMetrics): number {
  let weight = 0;
  let sum = 0;
  for (const key of Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]) {
    const value = metrics[key];
    if (value === null || value === undefined) continue;
    weight += WEIGHTS[key];
    sum += WEIGHTS[key] * value;
  }
  return weight ? Math.round(sum / weight) : 0;
}

export function fontScore(counts: Record<string, number>, expected: string[]): number {
  const wanted = new Set(expected.map((n) => n.toLowerCase()));
  let used = 0;
  let total = 0;
  for (const [name, n] of Object.entries(counts)) {
    total += n;
    if (wanted.has(name.toLowerCase())) used += n;
  }
  return total ? Math.round((used / total) * 100) : 0;
}

export function layoutScore(deckLayouts: LayoutId[], styleLayouts: LayoutId[]): number {
  const wanted = new Set(styleLayouts.filter((l) => l !== "title" && l !== "closing"));
  if (!wanted.size) return 100;
  const used = new Set(deckLayouts);
  let hit = 0;
  for (const layout of wanted) if (used.has(layout)) hit++;
  return Math.round((hit / wanted.size) * 100);
}

export function logoScore(slidesWithLogo: number, eligibleSlides: number): number {
  return eligibleSlides ? Math.round((slidesWithLogo / eligibleSlides) * 100) : 0;
}

export function exportScore(input: { converted: boolean; pagesMatch: boolean; structureIssues: number }): number {
  if (!input.converted) return 0;
  const structure = Math.max(0, 30 - 10 * input.structureIssues);
  return 40 + (input.pagesMatch ? 30 : 0) + structure;
}
