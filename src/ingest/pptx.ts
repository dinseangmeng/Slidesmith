import { basename, join } from "node:path";
import { ZipArchive } from "../util/zip.ts";
import { attr, block, decodeEntities, parseRels, relsPathFor, resolvePartPath, tags } from "../util/xml.ts";
import type { FileFacts, PptxTheme, ThemeFonts } from "../types.ts";
import { config } from "../config.ts";

const IMAGE_REL = /\/image$/;
const VISION_EXT = /\.(png|jpe?g|gif|webp)$/i;
const KHMER = /[\u1780-\u17FF\u19E0-\u19FF]/;
const SCHEME_ALIAS: Record<string, string> = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };

function themeFonts(xml: string | null): ThemeFonts {
  if (!xml) return { latin: null, complex: null, khmer: null };
  const latin = tags(xml, "a:latin")[0];
  const cs = tags(xml, "a:cs")[0];
  const khmer = tags(xml, "a:font").find((t) => attr(t, "script") === "Khmr");
  const clean = (v: string | null) => (v && v.trim() ? v.trim() : null);
  return {
    latin: latin ? clean(attr(latin, "typeface")) : null,
    complex: cs ? clean(attr(cs, "typeface")) : null,
    khmer: khmer ? clean(attr(khmer, "typeface")) : null,
  };
}

function parseTheme(xml: string): PptxTheme {
  const themeTag = tags(xml, "a:theme")[0] ?? "";
  const scheme = block(xml, "a:clrScheme") ?? "";
  const colors: Record<string, string> = {};
  for (const key of ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]) {
    const inner = block(scheme, `a:${key}`);
    if (!inner) continue;
    const srgb = tags(inner, "a:srgbClr")[0];
    const sys = tags(inner, "a:sysClr")[0];
    const hex = srgb ? attr(srgb, "val") : sys ? attr(sys, "lastClr") : null;
    if (hex && /^[0-9a-fA-F]{6}$/.test(hex)) colors[key] = `#${hex.toUpperCase()}`;
  }
  return {
    name: attr(themeTag, "name"),
    colors,
    majorFont: themeFonts(block(xml, "a:majorFont")),
    minorFont: themeFonts(block(xml, "a:minorFont")),
  };
}

export function aspectLabel(w: number, h: number): string {
  const r = w / h;
  if (Math.abs(r - 16 / 9) < 0.03) return "16:9";
  if (Math.abs(r - 4 / 3) < 0.03) return "4:3";
  if (Math.abs(r - 16 / 10) < 0.03) return "16:10";
  return r.toFixed(2);
}

function bump(map: Map<string, number>, key: string, by = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function sorted(map: Map<string, number>, limit: number) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export async function extractPptxFacts(file: string, mediaOutDir: string): Promise<FileFacts> {
  const zip = await ZipArchive.open(file);
  const presPart = "ppt/presentation.xml";
  const pres = zip.text(presPart);
  if (!pres) throw new Error("Not a PowerPoint file (ppt/presentation.xml missing)");
  const presRels = parseRels(zip.text(relsPathFor(presPart)));

  const sldSz = tags(pres, "p:sldSz")[0];
  const cx = sldSz ? Number(attr(sldSz, "cx")) : 0;
  const cy = sldSz ? Number(attr(sldSz, "cy")) : 0;
  const slideSize = cx && cy ? { widthEmu: cx, heightEmu: cy, aspect: aspectLabel(cx, cy) } : null;

  const slideParts: string[] = [];
  for (const t of tags(pres, "p:sldId")) {
    const rid = attr(t, "r:id");
    const rel = rid ? presRels.get(rid) : undefined;
    if (rel) slideParts.push(resolvePartPath(presPart, rel.target));
  }

  const masterParts: string[] = [];
  for (const t of tags(pres, "p:sldMasterId")) {
    const rid = attr(t, "r:id");
    const rel = rid ? presRels.get(rid) : undefined;
    if (rel) masterParts.push(resolvePartPath(presPart, rel.target));
  }

  let theme: PptxTheme | null = null;
  const firstMaster = masterParts[0];
  if (firstMaster) {
    for (const rel of parseRels(zip.text(relsPathFor(firstMaster))).values()) {
      if (rel.type.endsWith("/theme")) {
        const xml = zip.text(resolvePartPath(firstMaster, rel.target));
        if (xml) theme = parseTheme(xml);
      }
    }
  }
  if (!theme) {
    const fallback = zip.names().find((n) => /^ppt\/theme\/theme\d+\.xml$/.test(n));
    const xml = fallback ? zip.text(fallback) : null;
    if (xml) theme = parseTheme(xml);
  }

  const fontCounts = new Map<string, number>();
  const khmerFontCounts = new Map<string, number>();
  const slideTexts: string[] = [];
  const colorCounts = new Map<string, number>();
  const layoutCounts = new Map<string, number>();
  const slideLayouts: (string | null)[] = [];
  const masterMedia = new Map<string, string>();
  const slideMedia = new Map<string, number>();
  const layoutNameCache = new Map<string, string | null>();

  const resolveFont = (name: string): string | null => {
    if (!name.startsWith("+")) return name;
    if (!theme) return null;
    const major = name.startsWith("+mj");
    const f = major ? theme.majorFont : theme.minorFont;
    return name.endsWith("-cs") ? f.complex : name.endsWith("-ea") ? null : f.latin;
  };

  const fontOf = (rPr: string, tagName: string): string | null => {
    const t = tags(rPr, tagName)[0];
    const tf = t ? attr(t, "typeface") : null;
    return tf ? resolveFont(tf) : null;
  };

  const scanRuns = (xml: string): string =>
    paragraphTexts(xml, (text, rPr) => {
      if (!text.trim()) return;
      const latin = fontOf(rPr, "a:latin") ?? theme?.minorFont.latin ?? null;
      if (latin) bump(fontCounts, latin, text.length);
      if (KHMER.test(text)) {
        const km = fontOf(rPr, "a:cs") ?? fontOf(rPr, "a:latin") ?? theme?.minorFont.khmer ?? null;
        if (km) bump(khmerFontCounts, km, text.length);
      }
    }).join("\n");

  const scan = (raw: string, weight: number) => {
    const xml = raw.replace(/<p:style>[\s\S]*?<\/p:style>/g, "");
    for (const t of tags(xml, "a:srgbClr")) {
      const v = attr(t, "val");
      if (v && /^[0-9a-fA-F]{6}$/.test(v)) bump(colorCounts, `#${v.toUpperCase()}`, weight);
    }
    if (theme) {
      for (const t of tags(xml, "a:schemeClr")) {
        const v = attr(t, "val");
        const key = v ? SCHEME_ALIAS[v] ?? v : null;
        const hex = key ? theme.colors[key] : undefined;
        if (hex) bump(colorCounts, hex, weight);
      }
    }
  };

  const collectImages = (part: string, into: (target: string) => void) => {
    for (const rel of parseRels(zip.text(relsPathFor(part))).values()) {
      if (IMAGE_REL.test(rel.type)) into(resolvePartPath(part, rel.target));
    }
  };

  const layoutParts = new Set<string>();
  for (const m of masterParts) {
    const xml = zip.text(m);
    if (xml) scan(block(xml, "p:cSld") ?? "", 1);
    collectImages(m, (p) => masterMedia.set(p, "on slide master"));
    for (const rel of parseRels(zip.text(relsPathFor(m))).values()) {
      if (rel.type.endsWith("/slideLayout")) layoutParts.add(resolvePartPath(m, rel.target));
    }
  }

  const layoutName = (part: string): string | null => {
    if (layoutNameCache.has(part)) return layoutNameCache.get(part)!;
    const xml = zip.text(part);
    let name: string | null = null;
    if (xml) {
      const cSld = tags(xml, "p:cSld")[0];
      const root = tags(xml, "p:sldLayout")[0];
      name = (cSld && attr(cSld, "name")) || (root && attr(root, "type")) || null;
    }
    layoutNameCache.set(part, name);
    return name;
  };

  const usedLayouts = new Set<string>();
  for (const s of slideParts) {
    const xml = zip.text(s);
    if (xml) scan(xml, 1);
    slideTexts.push(xml ? scanRuns(xml) : "");
    let lname: string | null = null;
    const seen = new Set<string>();
    for (const rel of parseRels(zip.text(relsPathFor(s))).values()) {
      const target = resolvePartPath(s, rel.target);
      if (rel.type.endsWith("/slideLayout")) {
        lname = layoutName(target);
        usedLayouts.add(target);
      } else if (IMAGE_REL.test(rel.type) && !seen.has(target)) {
        seen.add(target);
        bump(slideMedia, target);
      }
    }
    slideLayouts.push(lname);
    if (lname) bump(layoutCounts, lname);
  }

  for (const l of usedLayouts) {
    const xml = zip.text(l);
    if (xml) scan(block(xml, "p:cSld") ?? "", 1);
    collectImages(l, (p) => {
      if (!masterMedia.has(p)) masterMedia.set(p, "on slide layout");
    });
  }

  const candidates: { part: string; reason: string; bytes: number; rank: number; count: number }[] = [];
  for (const [part, reason] of masterMedia) {
    const b = zip.bytes(part);
    if (b) candidates.push({ part, reason, bytes: b.length, rank: 0, count: 0 });
  }
  const repeatThreshold = Math.max(2, Math.ceil(slideParts.length * 0.5));
  const byContent = new Map<string, { part: string; count: number; bytes: number }>();
  for (const [part, count] of slideMedia) {
    if (masterMedia.has(part)) continue;
    const b = zip.bytes(part);
    if (!b) continue;
    const key = new Bun.CryptoHasher("sha256").update(b).digest("hex");
    const group = byContent.get(key);
    if (group) group.count += count;
    else byContent.set(key, { part, count, bytes: b.length });
  }
  for (const group of byContent.values()) {
    if (group.count < repeatThreshold) continue;
    candidates.push({ part: group.part, reason: `repeated on ${group.count} of ${slideParts.length} slides`, bytes: group.bytes, rank: 1, count: group.count });
  }
  candidates.sort((a, b) => a.rank - b.rank || b.count - a.count || a.bytes - b.bytes);

  const logoCandidates: FileFacts["logoCandidates"] = [];
  for (const c of candidates) {
    if (logoCandidates.length >= config.ingest.maxLogoCandidates) break;
    const name = basename(c.part);
    const bytes = zip.bytes(c.part);
    if (!bytes) continue;
    await Bun.write(join(mediaOutDir, name), bytes);
    logoCandidates.push({ file: `media/${name}`, bytes: c.bytes, reason: c.reason });
  }

  return {
    origin: "pptx",
    colorSource: "file",
    slideSize,
    theme,
    usedFonts: sorted(fontCounts, 8).map(([name, count]) => ({ name, count })),
    khmerFonts: sorted(khmerFontCounts, 4).map(([name, count]) => ({ name, count })),
    usedColors: sorted(colorCounts, 12).map(([hex, count]) => ({ hex, count })),
    layoutUsage: sorted(layoutCounts, 20).map(([name, count]) => ({ name, count })),
    slideLayouts,
    slideTexts,
    logoCandidates,
  };
}

export function paragraphTexts(xml: string, onRun?: (text: string, rPr: string) => void): string[] {
  const paragraphs: string[] = [];
  for (const p of xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
    let line = "";
    for (const r of p[1]!.matchAll(/<a:r>([\s\S]*?)<\/a:r>/g)) {
      const inner = r[1]!;
      const text = decodeEntities((inner.match(/<a:t>([\s\S]*?)<\/a:t>/) ?? [])[1] ?? "");
      line += text;
      if (onRun) onRun(text, (inner.match(/<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/) ?? [""])[0]);
    }
    paragraphs.push(line);
  }
  return paragraphs.filter((l) => l.trim());
}

export async function pptxSlideTexts(file: string): Promise<string[]> {
  const zip = await ZipArchive.open(file);
  const presPart = "ppt/presentation.xml";
  const pres = zip.text(presPart);
  if (!pres) throw new Error("Not a PowerPoint file (ppt/presentation.xml missing)");
  const rels = parseRels(zip.text(relsPathFor(presPart)));
  const texts: string[] = [];
  for (const t of tags(pres, "p:sldId")) {
    const rid = attr(t, "r:id");
    const rel = rid ? rels.get(rid) : undefined;
    if (!rel) continue;
    const part = resolvePartPath(presPart, rel.target);
    const xml = zip.text(part);
    const slideText = xml ? paragraphTexts(xml).join("\n") : "";
    let notes = "";
    for (const r of parseRels(zip.text(relsPathFor(part))).values()) {
      if (!r.type.endsWith("/notesSlide")) continue;
      const nxml = zip.text(resolvePartPath(part, r.target));
      if (nxml) notes = paragraphTexts(nxml).filter((l) => !/^\d+$/.test(l.trim())).join("\n");
    }
    texts.push(notes ? `${slideText}\nNotes: ${notes}` : slideText);
  }
  return texts;
}

export function isVisionImage(path: string): boolean {
  return VISION_EXT.test(path);
}
