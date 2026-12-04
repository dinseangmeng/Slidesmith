import { join } from "node:path";
import { config } from "../config.ts";
import { chatJson, imageDataUrl, type ContentPart } from "../ai/openrouter.ts";
import { isVisionImage } from "../ingest/pptx.ts";
import type { IngestedFile, StyleProfile } from "../types.ts";
import { LAYOUT_IDS } from "../types.ts";
import { AI_STYLE_SCHEMA, normalizeAiStyle, type AiStyle } from "./schema.ts";
import { applyExactFacts } from "./merge.ts";
import { measuredMetrics } from "./measure.ts";
import { describeMetrics } from "../ingest/layoutfacts.ts";
import type { DesignMetrics } from "../types.ts";

const MAX_LOGO_BYTES = 2_000_000;

const SYSTEM_PROMPT = `You are a senior presentation designer reverse-engineering a design system from reference slides. You produce a precise, reusable specification that another AI uses to write and render NEW slides on different topics so they look and read like these references.

Study each page the way a designer would, then describe the rules behind it. Two sources of truth, in this order:
1. Measured data (page size, margins, column grid, type scale, line height, bullet marker, alignment, page-number corner). These numbers came from the actual text geometry of the files, so copy them rather than guessing. If a measured value looks odd for this deck, say what you see instead and why.
2. The page images. Use them for everything measurement cannot see: which block sits where, how titles relate to body, colour roles per element, how cards and panels are built, how images are cropped, and the felt rhythm of the pages.

Rules:
- Describe what is actually there. Do not invent a brand, a font or a grid that is not present. If pages disagree, describe the dominant pattern and note the exception.
- Be concrete and specific. "Title sits 64pt from the left edge, baseline 52pt from the top, left-aligned, three times the body size" is useful. "Clean modern look" is not.
- Prefer exact hex values and font names from the measured data when they match what you see on the pages.
- Palette: primary = dominant brand colour used for titles, bars and key shapes; secondary = supporting colour; accent = highlight for numbers, marks and call-to-action; background = page background; surface = cards and panels; text = body text; mutedText = captions, notes and page numbers. All values as #RRGGBB.
- Layouts: only use these ids: ${LAYOUT_IDS.join(", ")}. List the patterns you actually see, most frequent first. Each description must say where the title, body, image and accents sit and how the space is divided.
- Density: count real bullets and words per bullet in the references.
- Tone: voice, language codes (km, en, fr, ...), whether titles are bilingual, and how text is phrased.
- Imagery.style must be a concrete prompt fragment for an image generator (medium, palette, lighting, composition). If references use photos, say so. Imagery.avoid lists what never appears.
- Logo: if a logo or emblem repeats on slides, set present and position. If logo candidate images are provided, set candidate to the label (e.g. "L1") of the one that is the logo, otherwise null.
- doNots: concrete rules a generator could break (e.g. "no gradients", "never more than 4 bullets", "no drop shadows").

rules is the design-system block. Fill every field with specific, checkable guidance:
- rules.typography: the type scale as numbers with their role, weight and casing (e.g. "Titles 36pt bold sentence case; section titles 28pt; body 18pt regular; captions 12pt muted"). State the title-to-body ratio and the body line height.
- rules.titlePlacement: where the title block sits on content slides and how it changes on title, section and closing slides (position, alignment, size, kicker above it, rule or accent under it).
- rules.spacing: margins, columns and gutters, the vertical rhythm between blocks, and how much air a page keeps at the edges. Use the measured numbers.
- rules.bulletStyle: marker shape, indent, spacing between items, how many levels are used, and whether the marker is coloured.
- rules.numberStyle: how big figures are set, where the label and caption sit relative to the figure, and what separates them.
- rules.imageStyle: how images are cropped and placed (full bleed, half page, framed, rounded), what is overlaid on them, and how text stays readable.
- rules.colorRoles: 3 to 6 short statements mapping each colour to the job it does (e.g. "primary #1F4E9C: slide titles and the top bar").
- rules.constraints: 3 to 6 hard rules the renderer must not break (e.g. "never centre body text on content slides", "cards always carry a 6pt accent bar on top").

- exemplars: 2 to 4 reference labels (e.g. "R2") that best represent the style, most typical first.
- summary: 2 sentences describing the overall look and feel.
Return only JSON matching the schema.`;

function factsBlock(files: IngestedFile[], measured: DesignMetrics | null): string {
  const parts: string[] = [];
  for (const f of files) {
    const lines = [`File: ${f.file} (${f.kind}, ${f.totalPages} page${f.totalPages === 1 ? "" : "s"})`];
    const x = f.facts;
    if (x) {
      if (x.slideSize) lines.push(`Slide size: ${x.slideSize.aspect}`);
      if (x.theme) {
        lines.push(`Theme "${x.theme.name ?? "unnamed"}" colors: ${Object.entries(x.theme.colors).map(([k, v]) => `${k}=${v}`).join(", ")}`);
        lines.push(`Theme fonts: heading=${x.theme.majorFont.latin ?? "-"}, body=${x.theme.minorFont.latin ?? "-"}, khmer heading=${x.theme.majorFont.khmer ?? "-"}, khmer body=${x.theme.minorFont.khmer ?? "-"}`);
      }
      if (x.usedColors.length) {
        lines.push(
          x.colorSource === "pixels"
            ? `Exact colors measured from rendered pages (share of page area, per mille): ${x.usedColors.map((c) => `${c.hex}(${c.count})`).join(", ")}`
            : `Colors actually used on slides (by frequency): ${x.usedColors.map((c) => `${c.hex}(${c.count})`).join(", ")}`,
        );
      }
      if (x.usedFonts.length) {
        lines.push(
          x.origin === "pdf"
            ? `Fonts embedded in the PDF (pages used${x.usedFonts.some((f) => f.bold) ? ", bold = has bold weight" : ""}): ${x.usedFonts.map((c) => `${c.name}(${c.count}${c.bold ? ", bold" : ""})`).join(", ")}`
            : `Fonts actually used for text (by characters): ${x.usedFonts.map((c) => `${c.name}(${c.count})`).join(", ")}`,
        );
      }
      if (x.khmerFonts.length) lines.push(`${x.origin === "pdf" ? "Khmer-capable fonts embedded" : "Fonts used for Khmer text"}: ${x.khmerFonts.map((c) => `${c.name}(${c.count})`).join(", ")}`);
      if (x.layoutUsage.length) lines.push(`PowerPoint layouts used: ${x.layoutUsage.map((l) => `${l.name}(${l.count})`).join(", ")}`);
    }
    parts.push(lines.join("\n"));
  }
  if (measured) parts.push(`Geometry measured from the text on the reference pages (reliable, copy these numbers):\n${describeMetrics(measured).join("\n")}`);
  return parts.join("\n\n");
}

export type AnalyzeResult = { profile: StyleProfile; issues: string[]; usage: Record<string, number> | null };

export async function analyzeStyle(styleDir: string, name: string, files: IngestedFile[], model = config.openrouter.styleModel): Promise<AnalyzeResult> {
  const content: ContentPart[] = [];
  const pageLabels = new Map<string, string>();
  const logoLabels = new Map<string, string>();
  const measured = measuredMetrics(files).metrics;

  content.push({ type: "text", text: `Style name: ${name}\n\nExact data extracted from the files:\n\n${factsBlock(files, measured)}` });

  let r = 0;
  for (const f of files) {
    for (const p of f.pages) {
      if (!isVisionImage(p.image)) continue;
      const label = `R${++r}`;
      pageLabels.set(label, p.image);
      const meta = [`${label}: ${p.sourceFile}, page ${p.pageNumber}`];
      if (p.layoutName) meta.push(`layout "${p.layoutName}"`);
      const text = p.text ? `\nText on this page:\n${p.text}` : "";
      content.push({ type: "text", text: `${meta.join(", ")}${text}` });
      content.push({ type: "image_url", image_url: { url: await imageDataUrl(join(styleDir, p.image)) } });
    }
  }
  if (!r) throw new Error("No reference pages could be prepared for analysis");

  let l = 0;
  for (const f of files) {
    for (const c of f.facts?.logoCandidates ?? []) {
      if (!isVisionImage(c.file) || c.bytes > MAX_LOGO_BYTES) continue;
      const label = `L${++l}`;
      logoLabels.set(label, c.file);
      content.push({ type: "text", text: `${label}: logo candidate from ${f.file} (${c.reason})` });
      content.push({ type: "image_url", image_url: { url: await imageDataUrl(join(styleDir, c.file)) } });
    }
  }

  content.push({ type: "text", text: "Write the style profile now." });

  const result = await chatJson({ model, system: SYSTEM_PROMPT, content, schema: { name: "style_profile", schema: AI_STYLE_SCHEMA }, maxTokens: 12000 });
  const issues: string[] = [];
  const ai = normalizeAiStyle(result.data, issues);
  return { profile: finalize(name, ai, files, pageLabels, logoLabels, result.model, issues, measured), issues, usage: result.usage };
}

export function finalize(
  name: string,
  ai: AiStyle,
  files: IngestedFile[],
  pageLabels: Map<string, string>,
  logoLabels: Map<string, string>,
  model: string,
  issues: string[],
  measured: DesignMetrics | null = null,
): StyleProfile {
  const exact = applyExactFacts(ai, files);
  const exemplarPages = ai.exemplars.map((x) => pageLabels.get(x.trim().toUpperCase())).filter((x): x is string => Boolean(x));
  if (!exemplarPages.length) exemplarPages.push(...[...pageLabels.values()].slice(0, 3));

  let logoFile: string | null = null;
  if (ai.logo.candidate) {
    logoFile = logoLabels.get(ai.logo.candidate.trim().toUpperCase()) ?? null;
    if (!logoFile) issues.push(`logo candidate "${ai.logo.candidate}" not recognised`);
  } else if (ai.logo.present && logoLabels.size >= 1) {
    logoFile = [...logoLabels.values()][0]!;
  }

  const { exemplars, logo, ...rest } = ai;
  return {
    ...rest,
    name,
    aspect: exact.aspect,
    palette: exact.palette,
    fonts: exact.fonts as StyleProfile["fonts"],
    tone: { ...ai.tone, languages: exact.languages },
    logo: { present: logo.present || Boolean(logoFile), position: logo.position, file: logoFile },
    rules: { ...ai.rules, source: measured ? (ai.rules.source === "ai" ? "mixed" : ai.rules.source) : ai.rules.source, metrics: measured },
    exemplarPages,
    provenance: {
      colorsSnapped: exact.colorsSnapped,
      fontsFrom: exact.fontsFrom,
      model,
      analyzedAt: new Date().toISOString(),
    },
  };
}

export function draftProfileFromFacts(name: string, files: IngestedFile[]): StyleProfile {
  const issues: string[] = [];
  const colors = files.flatMap((f) => f.facts?.usedColors ?? []).map((c) => c.hex);
  const nonNeutral = colors.filter((h) => {
    const n = parseInt(h.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return Math.max(r, g, b) - Math.min(r, g, b) > 40;
  });
  const light = colors.find((h) => {
    const n = parseInt(h.slice(1), 16);
    return Math.min((n >> 16) & 255, (n >> 8) & 255, n & 255) > 215;
  });
  const dark = colors.find((h) => parseInt(h.slice(1), 16) < 0x404040 && !nonNeutral.includes(h));
  const ai = normalizeAiStyle(
    {
      summary: "Draft profile built from file data only. Run analysis with an AI key for layouts, tone and imagery.",
      palette: {
        primary: nonNeutral[0],
        secondary: nonNeutral[2] ?? nonNeutral[0],
        accent: nonNeutral[1] ?? nonNeutral[0],
        text: dark,
        background: light,
      },
      fonts: { heading: null, body: null, khmerHeading: null, khmerBody: null },
      layouts: [],
      exemplars: [],
      logo: { present: false, position: "none", candidate: null },
    },
    issues,
  );
  const pageLabels = new Map<string, string>();
  let r = 0;
  for (const f of files) for (const p of f.pages) pageLabels.set(`R${++r}`, p.image);
  const logoLabels = new Map<string, string>();
  let l = 0;
  for (const f of files) for (const c of f.facts?.logoCandidates ?? []) logoLabels.set(`L${++l}`, c.file);
  const profile = finalize(name, ai, files, pageLabels, logoLabels, "none (draft from file data)", issues, measuredMetrics(files).metrics);
  if (logoLabels.size) profile.logo = { present: true, position: "top-right", file: [...logoLabels.values()][0]! };
  return profile;
}
