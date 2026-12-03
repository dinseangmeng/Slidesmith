import type { AdherentColor } from "./color.ts";
import type { JudgeResult } from "./judge.ts";
import { PASS_SCORE, type EvalMetrics } from "./score.ts";

export type ProfileSummary = {
  analyzed: boolean;
  palette: Record<string, string>;
  fonts: { heading: string; body: string; khmerHeading: string | null; khmerBody: string | null };
  layouts: string[];
  logo: { present: boolean; position: string };
};

export type ReferenceResult = {
  name: string;
  sources: string[];
  mode: string;
  status: "ok" | "failed";
  error: string | null;
  styleId: string | null;
  profile: ProfileSummary | null;
  fontsInstalled: { name: string; installed: boolean }[] | null;
  metrics: EvalMetrics | null;
  score: number;
  pass: boolean;
  issues: string[];
  colors: AdherentColor[];
  slides: string[];
  referencePages: string[];
  aiCost: number;
  judge: JudgeResult | null;
  seconds: number;
};

export type RunInfo = { startedAt: string; flags: Record<string, boolean>; refsDir: string; estimatedCost: number; models?: { style: string; text: string; image: string } };

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function csvCell(value: string | number | boolean | null): string {
  const text = value === null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(results: ReferenceResult[]): string {
  const header = ["reference", "status", "score", "pass", "colors_learned", "render_colors", "fonts_learned", "palette_in_slides", "fonts_in_file", "layouts", "logo", "export", "fonts_installed", "judge_overall", "ai_cost_usd", "issues", "error"];
  const rows = results.map((r) => {
    const installed = r.fontsInstalled ? `${r.fontsInstalled.filter((f) => f.installed).length}/${r.fontsInstalled.length}` : "";
    return [r.name, r.status, r.score, r.pass, r.metrics?.refColors ?? "", r.metrics?.renderColors ?? "", r.metrics?.refFonts ?? "", r.metrics?.palette ?? "", r.metrics?.fonts ?? "", r.metrics?.layouts ?? "", r.metrics?.logo ?? "", r.metrics?.export ?? "", installed, r.judge?.overall ?? "", Number(r.aiCost.toFixed(4)), r.issues.length, r.error ?? ""];
  });
  return [header, ...rows].map((row) => row.map((v) => csvCell(v as string | number | boolean | null)).join(",")).join("\n") + "\n";
}

export function summarize(results: ReferenceResult[]): { total: number; passed: number; failed: number; averageScore: number; cost: number } {
  const ok = results.filter((r) => r.status === "ok");
  return {
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => r.status === "failed").length,
    averageScore: ok.length ? Math.round(ok.reduce((n, r) => n + r.score, 0) / ok.length) : 0,
    cost: results.reduce((n, r) => n + r.aiCost, 0),
  };
}

export function toMarkdown(results: ReferenceResult[], info: RunInfo): string {
  const sum = summarize(results);
  const lines: string[] = [];
  lines.push(`# Style evaluation`, "", `Run: ${info.startedAt}`, `Flags: ${Object.entries(info.flags).filter(([, on]) => on).map(([k]) => k).join(", ") || "none (free sample mode, no AI)"}`);
  if (info.models) lines.push(`Models: style and judge ${info.models.style}, text ${info.models.text}, image ${info.models.image}`);
  lines.push("");
  lines.push(`**${sum.passed} of ${sum.total}** references reach the automatic pass score of ${PASS_SCORE}. Average score ${sum.averageScore}. AI cost $${sum.cost.toFixed(4)}.`, "");
  lines.push("The automatic score checks colors, fonts, logo, layouts and file validity. It does not replace looking at the contact sheet (`index.html`).", "");
  lines.push("| Reference | Score | Colors learned | Render colors | Fonts learned | Palette in slides | Fonts in file | Layouts | Logo | Export | Judge | Status |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    const m = r.metrics;
    lines.push(`| ${r.name} | ${r.status === "ok" ? r.score : "-"} | ${m?.refColors ?? "n/a"} | ${m?.renderColors ?? "n/a"} | ${m?.refFonts ?? "n/a"} | ${m?.palette ?? "-"} | ${m?.fonts ?? "-"} | ${m?.layouts ?? "-"} | ${m?.logo ?? "n/a"} | ${m?.export ?? "-"} | ${r.judge ? `${r.judge.overall}/5` : "-"} | ${r.status === "failed" ? `failed: ${r.error}` : r.pass ? "pass" : "below target"} |`);
  }
  for (const r of results) {
    lines.push("", `## ${r.name}`, "", `Sources: ${r.sources.join(", ")}`);
    if (r.status === "failed") {
      lines.push("", `Failed: ${r.error}`);
      continue;
    }
    const p = r.profile;
    if (p) {
      lines.push("", `Profile (${p.analyzed ? "AI analyzed" : "draft from file facts"}): fonts ${p.fonts.heading} / ${p.fonts.body}${p.fonts.khmerHeading ? ` / Khmer ${p.fonts.khmerHeading}` : ""}; layouts ${p.layouts.join(", ") || "none"}; logo ${p.logo.present ? p.logo.position : "none"}.`);
      lines.push(`Palette: ${Object.entries(p.palette).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
    }
    if (r.fontsInstalled?.some((f) => !f.installed)) lines.push("", `Fonts not installed on this machine (the picture uses a fallback): ${r.fontsInstalled.filter((f) => !f.installed).map((f) => f.name).join(", ")}.`);
    if (r.colors.length) {
      lines.push("", "Dominant colors in the exported slides:", "", "| Color | Share | Nearest palette color | Distance |", "|---|---|---|---|");
      for (const c of r.colors.slice(0, 8)) lines.push(`| ${c.hex} | ${(c.share * 100).toFixed(1)}% | ${c.neutral ? "neutral" : (c.nearest ?? "-")} | ${c.neutral ? "-" : c.deltaE} |`);
    }
    if (r.judge) lines.push("", `AI judge: overall ${r.judge.overall}/5 (color ${r.judge.color}, font ${r.judge.font}, layout ${r.judge.layout}, spacing ${r.judge.spacing}, logo ${r.judge.logo}). ${r.judge.notes}`);
    if (r.issues.length) lines.push("", "Issues:", ...r.issues.slice(0, 15).map((i) => `- ${i}`));
  }
  return lines.join("\n") + "\n";
}

export function toContactSheet(results: ReferenceResult[]): string {
  const sections = results
    .map((r) => {
      const refs = r.referencePages.map((src) => `<img src="${escapeHtml(src)}" alt="reference page" loading="lazy">`).join("");
      const slides = r.slides.map((src) => `<img src="${escapeHtml(src)}" alt="generated slide" loading="lazy">`).join("");
      const badge = r.status === "failed" ? `<span class="badge bad">failed</span>` : `<span class="badge ${r.pass ? "good" : "warn"}">${r.score}</span>`;
      return `<section><h2>${escapeHtml(r.name)} ${badge}</h2>${r.status === "failed" ? `<p class="err">${escapeHtml(r.error ?? "")}</p>` : `<h3>Reference</h3><div class="row">${refs}</div><h3>Generated (exported PowerPoint)</h3><div class="row">${slides}</div>`}</section>`;
    })
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Style evaluation</title><style>
body{font:14px/1.5 system-ui,sans-serif;margin:24px;background:#f5f6fa;color:#151a28}h1{margin:0 0 16px}section{background:#fff;border:1px solid #e6e8ef;border-radius:12px;padding:16px 20px;margin-bottom:20px}h2{margin:0 0 8px;font-size:18px}h3{margin:12px 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#6a7388}
.row{display:flex;gap:10px;overflow-x:auto;padding-bottom:6px}.row img{height:150px;border:1px solid #d3d8e3;border-radius:6px;background:#fff}
.badge{display:inline-block;padding:1px 10px;border-radius:999px;font-size:13px;vertical-align:middle}.good{background:#e5f6ec;color:#1d8a4e}.warn{background:#fff3da;color:#a66a05}.bad{background:#fdecec;color:#d23f3a}.err{color:#d23f3a}
</style></head><body><h1>Style evaluation</h1><p>Top row: pages from your reference. Bottom row: slides generated in the learned style and exported to PowerPoint. Judge by eye: colors, fonts, layout, spacing, logo.</p>${sections}</body></html>\n`;
}

export function isPass(score: number, status: "ok" | "failed"): boolean {
  return status === "ok" && score >= PASS_SCORE;
}
