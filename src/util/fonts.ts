import { resolve } from "node:path";
import { run } from "./exec.ts";

export const BUNDLED_FONT_DIR = resolve(import.meta.dir, "../../web/public/fonts");

export const BUNDLED_FAMILIES = ["Battambang", "Koulen", "Bayon", "Kantumruy Pro", "Noto Sans Khmer"];

let installed: Map<string, string> | null = null;

export const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export async function installedFamilies(): Promise<Map<string, string>> {
  if (installed) return installed;
  installed = new Map(BUNDLED_FAMILIES.map((f) => [squash(f), f] as [string, string]));
  if (!Bun.which("fc-list")) return installed;
  const res = await run(["fc-list", ":", "family"]);
  for (const line of res.stdout.split("\n")) {
    for (const fam of line.split(",")) {
      const f = fam.trim();
      if (f && !installed.has(squash(f))) installed.set(squash(f), f);
    }
  }
  return installed;
}

export async function missingFonts(names: string[]): Promise<string[]> {
  if (!Bun.which("fc-list")) return [];
  const fams = await installedFamilies();
  return [...new Set(names)].filter((n) => !fams.has(squash(n)));
}

const STYLE_WORDS =
  /(BoldItalic|BoldOblique|SemiBold|Semibold|DemiBold|ExtraBold|UltraBold|ExtraLight|UltraLight|Regular|Italic|Oblique|Bold|Light|Medium|Black|Heavy|Thin|Book|Roman|Condensed|Narrow|PSMT|MT|PS)+$/;

const BOLD = /(Bold|Black|Heavy|SemiBold|Semibold|DemiBold)/;

const GENERIC = /^(\[none\]|CIDFont.*|F\d+|T\d+|TT\d+|Font\d*|Type3)$/i;

export function parsePdfFontName(raw: string): { family: string; bold: boolean } | null {
  let name = raw.replace(/^[A-Z]{6}\+/, "").trim();
  if (!name || GENERIC.test(name)) return null;
  const bold = BOLD.test(name);
  const [base, ...rest] = name.split(/[-,]/);
  name = rest.length ? base! : name;
  const stripped = name.replace(STYLE_WORDS, "");
  if (stripped.length >= 3) name = stripped;
  return { family: name, bold };
}

export async function canonicalFamily(family: string): Promise<string> {
  const fams = await installedFamilies();
  const hit = fams.get(squash(family));
  if (hit) return hit;
  if (/\s/.test(family)) return family;
  return family.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

const KHMER_FAMILY =
  /khmer|kantumruy|battambang|bayon|moul|siemreap|koulen|hanuman|dangrek|kdam|nokora|suwannaphum|preahvihear|angkor|bokor|chenla|fasthand|freehand|odor ?mean|taprom|daunpenh|moolboran|limon|kh ?os|leelawadee/i;

export function isKhmerFamily(name: string): boolean {
  return KHMER_FAMILY.test(name) || /^(content|metal)$/i.test(name.trim());
}
