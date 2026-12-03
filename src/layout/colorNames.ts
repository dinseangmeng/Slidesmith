const HUES: [number, string][] = [
  [15, "red"],
  [40, "orange"],
  [55, "amber"],
  [70, "yellow"],
  [95, "lime green"],
  [150, "green"],
  [180, "teal"],
  [200, "cyan blue"],
  [240, "blue"],
  [275, "indigo"],
  [300, "purple"],
  [335, "magenta"],
  [360, "red"],
];

export function colorName(hex: string): string {
  const n = parseInt(hex.replace(/^#/, ""), 16);
  if (!Number.isFinite(n)) return "neutral";
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.12 || d < 0.06) {
    if (l > 0.94) return "white";
    if (l > 0.8) return "light grey";
    if (l > 0.45) return "grey";
    if (l > 0.18) return "charcoal";
    return "near black";
  }
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  const hue = HUES.find(([limit]) => h < limit)?.[1] ?? "red";
  const tone = l > 0.85 ? "pale" : l > 0.65 ? "light" : l < 0.25 ? "very dark" : l < 0.4 ? "deep" : s < 0.35 ? "muted" : s > 0.75 && l > 0.45 ? "bright" : "";
  if (hue === "orange" && l < 0.4) return `${tone} brown`.trim();
  return `${tone} ${hue}`.trim();
}
