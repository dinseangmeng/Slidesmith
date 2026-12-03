import type { StyleProfile } from "../types.ts";
import { run } from "../util/exec.ts";

let cache: Set<string> | null | undefined;

export async function installedFontFamilies(): Promise<Set<string> | null> {
  if (cache !== undefined) return cache;
  if (!Bun.which("fc-list")) return (cache = null);
  const res = await run(["fc-list", ":", "family"]).catch(() => null);
  if (!res || res.code !== 0) return (cache = null);
  const families = new Set<string>();
  for (const line of res.stdout.split("\n")) for (const name of line.split(",")) if (name.trim()) families.add(name.trim().toLowerCase());
  return (cache = families);
}

export type FontAvailability = { name: string; installed: boolean };

export function profileFontNames(profile: Pick<StyleProfile, "fonts">): string[] {
  const names = [profile.fonts.heading, profile.fonts.body, profile.fonts.khmerHeading, profile.fonts.khmerBody].filter((n): n is string => Boolean(n));
  return [...new Set(names)];
}

export async function fontAvailability(profile: Pick<StyleProfile, "fonts">, families?: Set<string> | null): Promise<FontAvailability[] | null> {
  const installed = families === undefined ? await installedFontFamilies() : families;
  if (!installed) return null;
  return profileFontNames(profile).map((name) => ({ name, installed: installed.has(name.toLowerCase()) }));
}
