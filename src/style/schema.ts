import { LAYOUT_IDS, type BulletGlyph, type DesignMetrics, type DesignRules, type StyleProfile } from "../types.ts";

const str = { type: "string" };
const nullableStr = { type: ["string", "null"] };
const strArr = { type: "array", items: str };
const enumOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const num = { type: "number" };
const int = { type: "integer" };

function obj(properties: Record<string, unknown>) {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

export const DEFAULT_RULES: DesignRules = {
  source: "default",
  metrics: null,
  titlePlacement: "",
  bulletStyle: "",
  numberStyle: "",
  imageStyle: "",
  spacing: "",
  typography: "",
  colorRoles: [],
  constraints: [],
};

export const AI_STYLE_SCHEMA = obj({
  summary: str,
  aspect: enumOf(["16:9", "4:3", "other"]),
  palette: obj({
    primary: str,
    secondary: str,
    accent: str,
    background: str,
    surface: str,
    text: str,
    mutedText: str,
  }),
  fonts: obj({ heading: str, body: str, khmerHeading: nullableStr, khmerBody: nullableStr }),
  typography: obj({
    titleSize: enumOf(["small", "medium", "large", "huge"]),
    titleCase: enumOf(["sentence", "title", "upper"]),
    alignment: enumOf(["left", "center", "mixed"]),
    weight: enumOf(["light", "regular", "bold"]),
  }),
  layouts: {
    type: "array",
    items: obj({ id: enumOf(LAYOUT_IDS), description: str, frequency: enumOf(["often", "sometimes", "rare"]) }),
  },
  density: obj({
    level: enumOf(["minimal", "low", "medium", "high"]),
    maxBullets: { type: "integer" },
    maxWordsPerBullet: { type: "integer" },
    usesFullSentences: { type: "boolean" },
  }),
  tone: obj({ voice: str, languages: strArr, bilingualTitles: { type: "boolean" }, notes: str }),
  imagery: obj({
    usage: enumOf(["none", "light", "moderate", "heavy"]),
    style: str,
    subjects: strArr,
    avoid: strArr,
    textOverlay: enumOf(["none", "dark-scrim", "light-scrim", "side-panel"]),
  }),
  decoration: obj({ background: str, shapes: str, accents: str }),
  logo: obj({
    present: { type: "boolean" },
    position: enumOf(["top-left", "top-right", "bottom-left", "bottom-right", "center", "none"]),
    candidate: nullableStr,
  }),
  rules: obj({
    titlePlacement: str,
    bulletStyle: str,
    numberStyle: str,
    imageStyle: str,
    spacing: str,
    typography: str,
    colorRoles: strArr,
    constraints: strArr,
  }),
  doNots: strArr,
  exemplars: strArr,
});

export type AiStyle = Omit<StyleProfile, "name" | "provenance" | "exemplarPages" | "fonts" | "logo"> & {
  fonts: Omit<StyleProfile["fonts"], "alsoUsed">;
  logo: { present: boolean; position: StyleProfile["logo"]["position"]; candidate: string | null };
  exemplars: string[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const s = (v: unknown, d: string) => (typeof v === "string" && v.trim() ? v.trim() : d);
const ns = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const b = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const sa = (v: unknown, max = 12) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => (x as string).trim()).slice(0, max) : []);
const e = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : d);
const n = (v: unknown, min: number, max: number, d: number) => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : d;
};

export function normalizeHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let h = v.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split("").map((c) => c + c).join("");
  return /^[0-9a-fA-F]{6}$/.test(h) ? `#${h.toUpperCase()}` : null;
}

export function normalizeAiStyle(raw: unknown, issues: string[]): AiStyle {
  const r = isObj(raw) ? raw : {};
  const sub = (k: string) => (isObj(r[k]) ? (r[k] as Record<string, unknown>) : {});
  const pal = sub("palette");
  const defaults: Record<string, string> = {
    primary: "#1F4E79",
    secondary: "#2E75B6",
    accent: "#F2A93B",
    background: "#FFFFFF",
    surface: "#F3F5F7",
    text: "#1F2933",
    mutedText: "#6B7785",
  };
  const palette = Object.fromEntries(
    Object.entries(defaults).map(([k, d]) => {
      const hex = normalizeHex(pal[k]);
      if (!hex) issues.push(`palette.${k} invalid (${JSON.stringify(pal[k])}), using ${d}`);
      return [k, hex ?? d];
    }),
  ) as AiStyle["palette"];

  const fonts = sub("fonts");
  const typo = sub("typography");
  const dens = sub("density");
  const tone = sub("tone");
  const img = sub("imagery");
  const deco = sub("decoration");
  const logo = sub("logo");

  const layouts = (Array.isArray(r.layouts) ? r.layouts : [])
    .filter(isObj)
    .filter((l) => {
      const ok = typeof l.id === "string" && (LAYOUT_IDS as readonly string[]).includes(l.id);
      if (!ok) issues.push(`unknown layout id ${JSON.stringify(l.id)} dropped`);
      return ok;
    })
    .map((l) => ({
      id: e(l.id, LAYOUT_IDS, "bullets"),
      description: s(l.description, ""),
      frequency: e(l.frequency, ["often", "sometimes", "rare"] as const, "sometimes"),
    }))
    .filter((l, i, all) => all.findIndex((x) => x.id === l.id) === i);
  if (!layouts.length) {
    issues.push("no layouts returned, using title + bullets");
    layouts.push({ id: "title", description: "Title slide", frequency: "rare" }, { id: "bullets", description: "Title with bullet list", frequency: "often" });
  }

  return {
    summary: s(r.summary, ""),
    aspect: e(r.aspect, ["16:9", "4:3", "other"] as const, "16:9"),
    palette,
    fonts: {
      heading: s(fonts.heading, "Inter"),
      body: s(fonts.body, "Inter"),
      khmerHeading: ns(fonts.khmerHeading),
      khmerBody: ns(fonts.khmerBody),
    },
    typography: {
      titleSize: e(typo.titleSize, ["small", "medium", "large", "huge"] as const, "large"),
      titleCase: e(typo.titleCase, ["sentence", "title", "upper"] as const, "sentence"),
      alignment: e(typo.alignment, ["left", "center", "mixed"] as const, "left"),
      weight: e(typo.weight, ["light", "regular", "bold"] as const, "bold"),
    },
    layouts,
    density: {
      level: e(dens.level, ["minimal", "low", "medium", "high"] as const, "low"),
      maxBullets: n(dens.maxBullets, 1, 12, 4),
      maxWordsPerBullet: n(dens.maxWordsPerBullet, 2, 40, 8),
      usesFullSentences: b(dens.usesFullSentences, false),
    },
    tone: {
      voice: s(tone.voice, "clear and professional"),
      languages: sa(tone.languages, 6),
      bilingualTitles: b(tone.bilingualTitles, false),
      notes: s(tone.notes, ""),
    },
    imagery: {
      usage: e(img.usage, ["none", "light", "moderate", "heavy"] as const, "light"),
      style: s(img.style, ""),
      subjects: sa(img.subjects),
      avoid: sa(img.avoid),
      textOverlay: e(img.textOverlay, ["none", "dark-scrim", "light-scrim", "side-panel"] as const, "none"),
    },
    decoration: { background: s(deco.background, ""), shapes: s(deco.shapes, ""), accents: s(deco.accents, "") },
    logo: {
      present: b(logo.present, false),
      position: e(logo.position, ["top-left", "top-right", "bottom-left", "bottom-right", "center", "none"] as const, "none"),
      candidate: ns(logo.candidate),
    },
    rules: normalizeRules(r.rules),
    doNots: sa(r.doNots),
    exemplars: sa(r.exemplars, 4),
  };
}

export function normalizeRules(raw: unknown): DesignRules {
  if (!isObj(raw)) return { ...DEFAULT_RULES, colorRoles: [], constraints: [] };
  const text = (v: unknown) => s(v, "");
  return {
    source: "ai",
    metrics: null,
    titlePlacement: text(raw.titlePlacement),
    bulletStyle: text(raw.bulletStyle),
    numberStyle: text(raw.numberStyle),
    imageStyle: text(raw.imageStyle),
    spacing: text(raw.spacing),
    typography: text(raw.typography),
    colorRoles: sa(raw.colorRoles, 8),
    constraints: sa(raw.constraints, 10),
  };
}

const glyphs = ["dot", "dash", "number", "none"] as const;
const corners = ["top-left", "top-right", "bottom-left", "bottom-right", "none"] as const;
const finite = (v: unknown, min: number, max: number): number | null => {
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x * 10) / 10)) : null;
};

export function normalizeMetrics(raw: unknown): DesignMetrics | null {
  if (!isObj(raw)) return null;
  const pick = (key: keyof DesignMetrics, min: number, max: number) => finite(raw[key], min, max);
  const width = pick("pageWidthPt", 100, 4000);
  const height = pick("pageHeightPt", 100, 4000);
  if (!width || !height) return null;
  const lineHeight = pick("lineHeight", 1, 2.4) ?? 1.3;
  const columns = finite(raw.columns, 1, 4) ?? 1;
  const glyph = typeof raw.bulletGlyph === "string" && (glyphs as readonly string[]).includes(raw.bulletGlyph) ? (raw.bulletGlyph as BulletGlyph) : "dot";
  const corner = typeof raw.pageNumberCorner === "string" && (corners as readonly string[]).includes(raw.pageNumberCorner) ? (raw.pageNumberCorner as DesignMetrics["pageNumberCorner"]) : "none";
  return {
    pageWidthPt: width,
    pageHeightPt: height,
    sampledPages: finite(raw.sampledPages, 0, 1000) ?? 1,
    marginTopPt: pick("marginTopPt", 0, 900) ?? 0,
    marginRightPt: pick("marginRightPt", 0, 900) ?? 0,
    marginBottomPt: pick("marginBottomPt", 0, 900) ?? 0,
    marginLeftPt: pick("marginLeftPt", 0, 900) ?? 0,
    columns: Math.round(columns),
    gutterPt: pick("gutterPt", 0, 400) ?? 0,
    titlePt: pick("titlePt", 6, 400) ?? 40,
    subtitlePt: pick("subtitlePt", 6, 400) ?? 22,
    bodyPt: pick("bodyPt", 6, 300) ?? 20,
    captionPt: pick("captionPt", 4, 200) ?? 14,
    numberPt: pick("numberPt", 0, 600) ?? 0,
    lineHeight,
    bulletGlyph: glyph,
    bulletIndentPt: pick("bulletIndentPt", 0, 200) ?? 0,
    bulletGapPt: pick("bulletGapPt", 0, 200) ?? 0,
    centeredTitles: typeof raw.centeredTitles === "boolean" ? raw.centeredTitles : false,
    pageNumberCorner: corner,
  };
}

export function normalizeDecorFlags(raw: unknown): StyleProfile["decorFlags"] {
  if (!isObj(raw)) return null;
  return { topBar: b(raw.topBar, false), sideBar: b(raw.sideBar, false), bottomBar: b(raw.bottomBar, false), cornerShape: b(raw.cornerShape, false), wash: b(raw.wash, false), waves: b(raw.waves, false) };
}

export function validateProfile(raw: unknown): { profile: StyleProfile | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { profile: null, errors: ["profile must be an object"] };
  const ai = normalizeAiStyle({ ...raw, exemplars: [], logo: { ...(isObj(raw.logo) ? raw.logo : {}), candidate: null } }, errors);
  const fonts = isObj(raw.fonts) ? raw.fonts : {};
  const logo = isObj(raw.logo) ? raw.logo : {};
  const prov = isObj(raw.provenance) ? raw.provenance : {};
  const { exemplars, ...rest } = ai;
  const rulesRaw = isObj(raw.rules) ? raw.rules : {};
  const stored = isObj(rulesRaw) ? normalizeRules(rulesRaw) : DEFAULT_RULES;
  const metrics = isObj(rulesRaw) ? normalizeMetrics(rulesRaw.metrics) : null;
  const sourceValue = typeof rulesRaw.source === "string" && (["measured", "ai", "mixed", "default"] as const).includes(rulesRaw.source as DesignRules["source"]) ? (rulesRaw.source as DesignRules["source"]) : "default";
  const profile: StyleProfile = {
    ...rest,
    name: s(raw.name, "Untitled style"),
    fonts: { ...ai.fonts, alsoUsed: sa(fonts.alsoUsed) },
    logo: { present: ai.logo.present, position: ai.logo.position, file: ns(logo.file) },
    decorFlags: normalizeDecorFlags(raw.decorFlags),
    rules: { ...stored, source: sourceValue, metrics },
    exemplarPages: sa(raw.exemplarPages, 6),
    provenance: {
      colorsSnapped: sa(prov.colorsSnapped),
      fontsFrom: e(prov.fontsFrom, ["file", "ai", "mixed"] as const, "ai"),
      model: s(prov.model, "manual"),
      analyzedAt: s(prov.analyzedAt, new Date().toISOString()),
    },
  };
  return { profile, errors };
}
