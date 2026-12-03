export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const str = (v: unknown, d = ""): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : d);

export const nullableStr = (v: unknown): string | null => {
  const s = str(v);
  return s ? s : null;
};

export const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : d);

export const strList = (v: unknown, max = 50): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" && v.trim() ? v.split(/\n+/) : [])
    .map((x) => (typeof x === "string" ? x.replace(/^\s*(?:[-•*▪●◦]|\d+[.)])\s+/, "").trim() : typeof x === "number" ? String(x) : ""))
    .filter(Boolean)
    .slice(0, max);

export const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === "string" && (list as readonly string[]).includes(v.trim()) ? (v.trim() as T) : d);

export const int = (v: unknown, min: number, max: number, d: number): number => {
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : d;
};

export const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const cleaned = v.replace(/[,\s%$€£៛]/g, "");
    const x = Number(cleaned);
    return cleaned && Number.isFinite(x) ? x : null;
  }
  return null;
};

export function shortId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}
