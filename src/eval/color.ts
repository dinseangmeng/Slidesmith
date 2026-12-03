import type { Raster } from "../util/pnm.ts";

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb | null {
  const m = hex.trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function linear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function rgbToLab(rgb: Rgb): [number, number, number] {
  const r = linear(rgb[0]);
  const g = linear(rgb[1]);
  const b = linear(rgb[2]);
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

export function deltaE(a: Rgb, b: Rgb): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

export function chroma(rgb: Rgb): number {
  const lab = rgbToLab(rgb);
  return Math.hypot(lab[1], lab[2]);
}

export type DominantColor = { hex: string; share: number };

export function dominantColors(raster: Raster, opts: { step?: number; maxColors?: number; coverage?: number } = {}): DominantColor[] {
  const step = Math.max(1, opts.step ?? 2);
  const counts = new Map<number, number>();
  let total = 0;
  const channels = raster.channels;
  for (let y = 0; y < raster.height; y += step) {
    for (let x = 0; x < raster.width; x += step) {
      const i = (y * raster.width + x) * channels;
      const r = raster.data[i]!;
      const g = channels === 3 ? raster.data[i + 1]! : r;
      const b = channels === 3 ? raster.data[i + 2]! : r;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const out: DominantColor[] = [];
  let covered = 0;
  for (const [key, count] of sorted) {
    out.push({ hex: rgbToHex([((key >> 8) & 15) * 16 + 8, ((key >> 4) & 15) * 16 + 8, (key & 15) * 16 + 8]), share: count / total });
    covered += count / total;
    if (out.length >= (opts.maxColors ?? 14) || covered >= (opts.coverage ?? 0.95)) break;
  }
  return out;
}

export type AdherentColor = { hex: string; share: number; nearest: string | null; deltaE: number; neutral: boolean };

export type PaletteAdherence = { score: number; colors: AdherentColor[] };

export const NEUTRAL_CHROMA = 8;

export function paletteAdherence(rasters: Raster[], palette: string[], opts: { tolerance?: number; falloff?: number } = {}): PaletteAdherence {
  const tolerance = opts.tolerance ?? 14;
  const falloff = opts.falloff ?? 30;
  const anchors = palette.map((hex) => ({ hex, rgb: hexToRgb(hex) })).filter((a): a is { hex: string; rgb: Rgb } => a.rgb !== null);
  const merged = new Map<string, number>();
  for (const raster of rasters) {
    for (const d of dominantColors(raster)) merged.set(d.hex, (merged.get(d.hex) ?? 0) + d.share / rasters.length);
  }
  const colors: AdherentColor[] = [];
  let weight = 0;
  let credit = 0;
  for (const [hex, share] of [...merged.entries()].sort((a, b) => b[1] - a[1])) {
    const rgb = hexToRgb(hex)!;
    const neutral = chroma(rgb) < NEUTRAL_CHROMA;
    let nearest: string | null = null;
    let best = Infinity;
    for (const anchor of anchors) {
      const d = deltaE(rgb, anchor.rgb);
      if (d < best) {
        best = d;
        nearest = anchor.hex;
      }
    }
    const effective = neutral ? 0 : best;
    colors.push({ hex, share, nearest, deltaE: Number((neutral ? 0 : best).toFixed(1)), neutral });
    weight += share;
    credit += share * (effective <= tolerance ? 1 : Math.max(0, 1 - (effective - tolerance) / falloff));
  }
  return { score: weight ? Math.round((credit / weight) * 100) : 0, colors };
}

export function colorPresence(rasters: Raster[], hexes: string[], opts: { tolerance?: number; minShare?: number } = {}): { hex: string; share: number; score: number }[] {
  const tolerance = opts.tolerance ?? 14;
  const minShare = opts.minShare ?? 0.002;
  const targets = [...new Set(hexes)].map((hex) => ({ hex, rgb: hexToRgb(hex) })).filter((t): t is { hex: string; rgb: Rgb } => t.rgb !== null && chroma(t.rgb) >= NEUTRAL_CHROMA);
  const hits = new Map<string, number>(targets.map((t) => [t.hex, 0]));
  const cache = new Map<number, string[]>();
  let total = 0;
  for (const raster of rasters) {
    const channels = raster.channels;
    for (let y = 0; y < raster.height; y += 2) {
      for (let x = 0; x < raster.width; x += 2) {
        const i = (y * raster.width + x) * channels;
        const r = raster.data[i]!;
        const g = channels === 3 ? raster.data[i + 1]! : r;
        const b = channels === 3 ? raster.data[i + 2]! : r;
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let matched = cache.get(key);
        if (!matched) {
          const rgb: Rgb = [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4];
          matched = targets.filter((t) => deltaE(rgb, t.rgb) <= tolerance).map((t) => t.hex);
          cache.set(key, matched);
        }
        for (const hex of matched) hits.set(hex, hits.get(hex)! + 1);
        total++;
      }
    }
  }
  return targets.map((t) => {
    const share = total ? hits.get(t.hex)! / total : 0;
    return { hex: t.hex, share, score: Math.min(1, share / minShare) };
  });
}

export function presenceScore(presence: { score: number }[]): number {
  return presence.length ? Math.round((presence.reduce((n, p) => n + p.score, 0) / presence.length) * 100) : 100;
}

export type CoverageEntry = { hex: string; referenceShare: number; renderedShare: number; score: number };

export function referenceCoverage(rasters: Raster[], reference: { hex: string; count: number }[], opts: { tolerance?: number; minReferenceShare?: number; requiredFraction?: number } = {}): { score: number | null; entries: CoverageEntry[] } {
  const tolerance = opts.tolerance ?? 6;
  const minReferenceShare = opts.minReferenceShare ?? 0.03;
  const requiredFraction = opts.requiredFraction ?? 0.5;
  const total = reference.reduce((n, c) => n + c.count, 0);
  const targets = reference
    .map((c) => ({ hex: c.hex, rgb: hexToRgb(c.hex), share: total ? c.count / total : 0 }))
    .filter((c): c is { hex: string; rgb: Rgb; share: number } => c.rgb !== null && c.share >= minReferenceShare);
  if (!targets.length || !rasters.length) return { score: null, entries: [] };
  const hits = new Map<string, number>(targets.map((t) => [t.hex, 0]));
  const cache = new Map<number, string[]>();
  let pixels = 0;
  for (const raster of rasters) {
    const channels = raster.channels;
    for (let y = 0; y < raster.height; y += 2) {
      for (let x = 0; x < raster.width; x += 2) {
        const i = (y * raster.width + x) * channels;
        const r = raster.data[i]!;
        const g = channels === 3 ? raster.data[i + 1]! : r;
        const b = channels === 3 ? raster.data[i + 2]! : r;
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let matched = cache.get(key);
        if (!matched) {
          const rgb: Rgb = [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4];
          matched = targets.filter((t) => deltaE(rgb, t.rgb) <= tolerance).map((t) => t.hex);
          cache.set(key, matched);
        }
        for (const hex of matched) hits.set(hex, hits.get(hex)! + 1);
        pixels++;
      }
    }
  }
  const weight = targets.reduce((n, t) => n + t.share, 0);
  let credit = 0;
  const entries: CoverageEntry[] = targets.map((t) => {
    const renderedShare = pixels ? hits.get(t.hex)! / pixels : 0;
    const score = Math.min(1, renderedShare / (t.share * requiredFraction));
    credit += t.share * score;
    return { hex: t.hex, referenceShare: t.share, renderedShare, score };
  });
  return { score: Math.round((credit / weight) * 100), entries };
}
