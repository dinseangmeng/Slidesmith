import { SAMPLE_PROFILE } from "../layout/samples.ts";
import type { DecorFlags, StyleProfile } from "../types.ts";

export type StylePreset = { id: string; name: string; description: string; profile: StyleProfile };

const FONTS = { heading: "Kantumruy Pro", body: "Kantumruy Pro", khmerHeading: "Koulen", khmerBody: "Battambang", alsoUsed: [] };
const NO_DECOR: DecorFlags = { topBar: false, sideBar: false, bottomBar: false, cornerShape: false, wash: false, waves: false };

function preset(id: string, name: string, description: string, palette: StyleProfile["palette"], decorFlags: Partial<DecorFlags>, extra: Partial<StyleProfile> = {}): StylePreset {
  return {
    id,
    name,
    description,
    profile: {
      ...SAMPLE_PROFILE,
      name,
      summary: description,
      palette,
      fonts: FONTS,
      tone: { voice: "clear and professional", languages: ["en"], bilingualTitles: false, notes: "" },
      imagery: { ...SAMPLE_PROFILE.imagery, usage: "moderate", style: "clean flat illustration in the palette colours", textOverlay: "dark-scrim" },
      decoration: { background: "", shapes: "", accents: "" },
      decorFlags: { ...NO_DECOR, ...decorFlags },
      logo: { present: false, position: "none", file: null },
      provenance: { colorsSnapped: [], fontsFrom: "file", model: "preset", analyzedAt: "" },
      ...extra,
    },
  };
}

export const STYLE_PRESETS: StylePreset[] = [
  preset("clean-blue", "Clean Blue", "White pages, confident blue headings, nothing in the way. A safe default for any business deck.", { primary: "#1A56DB", secondary: "#0E3A9E", accent: "#0EA5E9", background: "#FFFFFF", surface: "#F1F5FB", text: "#111827", mutedText: "#64748B" }, {}),
  preset("ocean", "Ocean", "Light blue gradient with soft wave lines. Friendly for reviews and reports.", { primary: "#1F5FD1", secondary: "#0E3F94", accent: "#17A2B8", background: "#FBFDFF", surface: "#EAF2FD", text: "#10223F", mutedText: "#5B6E8C" }, { wash: true, waves: true }),
  preset("forest", "Forest", "Deep green with a clean side rule and warm yellow highlights.", { primary: "#0F6B4F", secondary: "#1C8C68", accent: "#E0A526", background: "#FFFFFF", surface: "#EEF6F2", text: "#17251F", mutedText: "#5E7268" }, { sideBar: true }),
  preset("sunset", "Sunset", "Warm orange with a bold top bar and corner wedge. Good for pitches.", { primary: "#C2410C", secondary: "#7C2D12", accent: "#F59E0B", background: "#FFFBF6", surface: "#FFF0E1", text: "#2A1B12", mutedText: "#7A6556" }, { topBar: true, cornerShape: true }),
  preset("midnight", "Midnight", "Dark navy pages with bright cyan accents. Works well on big screens.", { primary: "#38BDF8", secondary: "#818CF8", accent: "#F472B6", background: "#0F172A", surface: "#1E293B", text: "#F1F5F9", mutedText: "#94A3B8" }, { bottomBar: true }, { imagery: { ...SAMPLE_PROFILE.imagery, usage: "moderate", style: "glowing flat illustration on dark backgrounds", textOverlay: "dark-scrim" } }),
  preset("graphite", "Graphite", "Black and white with one red accent. Minimal and serious.", { primary: "#111827", secondary: "#374151", accent: "#DC2626", background: "#FFFFFF", surface: "#F3F4F6", text: "#111827", mutedText: "#6B7280" }, { bottomBar: true }),
];

export const DEFAULT_PRESET_ID = "clean-blue";

export function findPreset(id: string): StylePreset | null {
  return STYLE_PRESETS.find((p) => p.id === id) ?? null;
}
