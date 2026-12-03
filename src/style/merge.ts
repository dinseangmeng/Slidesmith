import type { IngestedFile, StyleProfile } from "../types.ts";
import type { AiStyle } from "./schema.ts";

const KHMER = /[ក-៿᧠-᧿]/;
const SNAP_DISTANCE = 48;

type Weighted = { name: string; count: number; bold?: boolean };

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function distance(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const rm = (r1 + r2) / 2;
  return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2);
}

function merge(lists: Weighted[][]): Weighted[] {
  const m = new Map<string, Weighted>();
  for (const list of lists) {
    for (const item of list) {
      const key = item.name.toLowerCase();
      const cur = m.get(key);
      if (cur) {
        cur.count += item.count;
        cur.bold = cur.bold || item.bold;
      }
      else m.set(key, { ...item });
    }
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function matchFont(guess: string | null, pool: Weighted[]): string | null {
  if (!guess) return null;
  const g = squash(guess);
  if (!g) return null;
  const hit = pool.find((f) => squash(f.name) === g) ?? pool.find((f) => squash(f.name).includes(g) || g.includes(squash(f.name)));
  return hit?.name ?? null;
}

export function renderedColorsOf(file: IngestedFile): { hex: string; count: number }[] {
  const facts = file.facts;
  if (!facts) return [];
  if (facts.renderedColors?.length) return facts.renderedColors;
  return facts.colorSource === "pixels" ? facts.usedColors : [];
}

const BACKGROUND_MIN_SHARE = 0.3;
const BACKGROUND_REPLACE_DISTANCE = 40;

export function renderedBackground(files: IngestedFile[]): string | null {
  const shares = new Map<string, number>();
  let measured = 0;
  for (const f of files) {
    const colors = renderedColorsOf(f);
    if (!colors.length) continue;
    measured++;
    for (const c of colors) shares.set(c.hex, (shares.get(c.hex) ?? 0) + c.count / 1000);
  }
  if (!measured) return null;
  const [hex, share] = [...shares.entries()].sort((a, b) => b[1] - a[1])[0]!;
  return share / measured >= BACKGROUND_MIN_SHARE ? hex : null;
}

export function exactColorPool(files: IngestedFile[]): string[] {
  const pool: string[] = [];
  for (const f of files) {
    for (const c of f.facts?.usedColors ?? []) if (!pool.includes(c.hex)) pool.push(c.hex);
  }
  for (const f of files) {
    for (const hex of Object.values(f.facts?.theme?.colors ?? {})) if (!pool.includes(hex)) pool.push(hex);
  }
  for (const f of files) for (const c of renderedColorsOf(f)) if (!pool.includes(c.hex)) pool.push(c.hex);
  return pool;
}

export function applyExactFacts(ai: AiStyle, files: IngestedFile[]) {
  const palette = { ...ai.palette };
  const colorsSnapped: string[] = [];
  const pool = exactColorPool(files);
  if (pool.length) {
    for (const key of Object.keys(palette) as (keyof typeof palette)[]) {
      const guess = palette[key];
      let best: string | null = null;
      let bestD = Infinity;
      for (const hex of pool) {
        const d = distance(guess, hex);
        if (d < bestD) {
          bestD = d;
          best = hex;
        }
      }
      const collides = (Object.keys(palette) as (keyof typeof palette)[]).some(
        (k) => k !== key && palette[k] === best && ai.palette[k] !== guess,
      );
      if (best && best !== guess && bestD <= SNAP_DISTANCE && !collides) {
        colorsSnapped.push(`${key}: ${guess} -> ${best}`);
        palette[key] = best;
      }
    }
  }

  const background = renderedBackground(files);
  if (background && distance(background, palette.background) > BACKGROUND_REPLACE_DISTANCE) {
    colorsSnapped.push(`background: ${palette.background} -> ${background} (measured on rendered pages)`);
    palette.background = background;
  }

  const latinPool = merge(files.map((f) => f.facts?.usedFonts ?? []));
  const khmerPool = merge(files.map((f) => f.facts?.khmerFonts ?? []));
  const theme = files.find((f) => f.facts?.theme)?.facts?.theme ?? null;

  let fromFacts = 0;
  let total = 0;
  const pick = (guess: string | null, pool: Weighted[], fallback: string | null): string | null => {
    if (!pool.length) return guess;
    total++;
    const matched = matchFont(guess, pool);
    if (matched) {
      fromFacts++;
      return matched;
    }
    if (pool.length && fallback) {
      fromFacts++;
      return fallback;
    }
    return guess;
  };

  const boldFirst = latinPool.find((f) => f.bold) ?? latinPool[0];
  const heading = pick(ai.fonts.heading, latinPool, boldFirst?.name ?? theme?.majorFont.latin ?? null) ?? ai.fonts.heading;
  const bodyFallback = latinPool.find((f) => f.name !== heading && !f.bold) ?? latinPool.find((f) => f.name !== heading) ?? latinPool[0];
  const body = pick(ai.fonts.body, latinPool, bodyFallback?.name ?? theme?.minorFont.latin ?? null) ?? ai.fonts.body;
  const khmerHeading = pick(ai.fonts.khmerHeading, khmerPool, khmerPool[0]?.name ?? null);
  const khmerBody = pick(ai.fonts.khmerBody, khmerPool, khmerPool[1]?.name ?? khmerPool[0]?.name ?? null);
  const used = new Set([heading, body, khmerHeading, khmerBody].filter(Boolean).map((x) => x!.toLowerCase()));
  const alsoUsed = [...latinPool, ...khmerPool].map((f) => f.name).filter((n) => !used.has(n.toLowerCase())).slice(0, 6);

  const allText = files.flatMap((f) => f.pages.map((p) => p.text)).join("\n");
  const languages = [...ai.tone.languages];
  if (KHMER.test(allText) && !languages.some((l) => /^(km|khmer)$/i.test(l))) languages.unshift("km");

  const size = files.find((f) => f.facts?.slideSize)?.facts?.slideSize;
  const aspect: StyleProfile["aspect"] = size ? (size.aspect === "16:9" || size.aspect === "4:3" ? size.aspect : "other") : ai.aspect;

  return {
    palette,
    fonts: { heading, body, khmerHeading, khmerBody, alsoUsed },
    languages,
    aspect,
    colorsSnapped,
    fontsFrom: (fromFacts === 0 ? "ai" : fromFacts === total ? "file" : "mixed") as StyleProfile["provenance"]["fontsFrom"],
  };
}
