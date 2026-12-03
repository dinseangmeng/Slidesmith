export const KHMER_CHAR = /[ក-៿᧠-᧿]/;

export type ScriptRun = { text: string; khmer: boolean };

export function hasKhmer(text: string | null | undefined): boolean {
  return Boolean(text && KHMER_CHAR.test(text));
}

export function splitScriptRuns(text: string): ScriptRun[] {
  const runs: ScriptRun[] = [];
  let current: ScriptRun | null = null;
  for (const ch of text) {
    const isKhmer = KHMER_CHAR.test(ch);
    const neutral = /[\s\d.,;:!?()\[\]"'\-–—·•/%+]/.test(ch);
    const khmer: boolean = neutral && current !== null ? current.khmer : isKhmer;
    if (current && current.khmer === khmer) current.text += ch;
    else {
      current = { text: ch, khmer };
      runs.push(current);
    }
  }
  return runs;
}

export const LINE_HEIGHT = { khmer: 1.6, latin: 1.25 };

export function lineHeightFor(text: string | null | undefined): number {
  return hasKhmer(text) ? LINE_HEIGHT.khmer : LINE_HEIGHT.latin;
}

export function applyTitleCase(text: string, mode: "sentence" | "title" | "upper"): string {
  if (mode === "upper") return text.toLocaleUpperCase();
  return text;
}

export function wordCount(text: string): number {
  if (hasKhmer(text)) {
    const latinWords = text.replace(/[ក-៿᧠-᧿]+/g, " ").split(/\s+/).filter(Boolean).length;
    const khmerChars = (text.match(/[ក-៿᧠-᧿]/g) ?? []).length;
    return latinWords + Math.ceil(khmerChars / 6);
  }
  return text.split(/\s+/).filter(Boolean).length;
}
