import { mkdir, readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

type Flags = Map<string, string>;

function parse(argv: string[]): Flags {
  const flags: Flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) flags.set(token.slice(2), "true");
    else {
      flags.set(token.slice(2), next);
      i++;
    }
  }
  return flags;
}

const flags = parse(process.argv.slice(2));
const on = (name: string) => flags.get(name) === "true";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = resolve(flags.get("out") ?? join("eval", "out", stamp));
const refsDir = resolve(flags.get("refs") ?? join("eval", "refs"));
process.env.DATA_DIR = join(outDir, "data");

const realSettings = await Bun.file(resolve("data", "settings.json")).json().catch(() => null);
if (realSettings && typeof realSettings === "object") {
  const models: [string, string][] = [["styleModel", "STYLE_MODEL"], ["textModel", "TEXT_MODEL"], ["imageModel", "IMAGE_MODEL"], ["supervisorModel", "SUPERVISOR_MODEL"]];
  for (const [key, env] of models) {
    const value = (realSettings as Record<string, unknown>)[key];
    if (typeof value === "string" && value) process.env[env] = value;
  }
}
const overrides: [string, string][] = [["style-model", "STYLE_MODEL"], ["text-model", "TEXT_MODEL"], ["image-model", "IMAGE_MODEL"]];
for (const [flag, env] of overrides) {
  const value = flags.get(flag);
  if (value && value !== "true") process.env[env] = value;
}

const { SUPPORTED_EXTENSIONS } = await import("../src/ingest/index.ts");
const { config } = await import("../src/config.ts");
const { estimateCost } = await import("../src/eval/estimate.ts");
const { evaluateReference } = await import("../src/eval/run.ts");
const { summarize, toContactSheet, toCsv, toMarkdown } = await import("../src/eval/report.ts");

const supported = new Set<string>(SUPPORTED_EXTENSIONS);

async function discover(): Promise<{ name: string; files: string[] }[]> {
  let entries: string[] = [];
  try {
    entries = (await readdir(refsDir)).filter((e) => !e.startsWith(".")).sort();
  } catch {
    return [];
  }
  const refs: { name: string; files: string[] }[] = [];
  for (const entry of entries) {
    const path = join(refsDir, entry);
    const info = await stat(path);
    if (info.isDirectory()) {
      const files = (await readdir(path)).filter((f) => supported.has(extname(f).toLowerCase())).sort().map((f) => join(path, f));
      if (files.length) refs.push({ name: entry, files });
    } else if (supported.has(extname(entry).toLowerCase())) {
      refs.push({ name: basename(entry, extname(entry)), files: [path] });
    }
  }
  return refs;
}

let refs = await discover();
const only = flags.get("only")?.toLowerCase();
if (only) {
  const wanted = only.split(",").map((w) => w.trim()).filter(Boolean);
  refs = refs.filter((r) => wanted.some((w) => r.name.toLowerCase().includes(w)));
}
const limit = Number(flags.get("limit") ?? 0);
if (limit > 0) refs = refs.slice(0, limit);

if (!refs.length) {
  console.error(`No references found in ${refsDir}. Put decks or PDFs there (${[...supported].join(", ")}).`);
  process.exit(1);
}

const aiFlags = { analyze: on("analyze"), write: on("write"), judge: on("judge"), images: on("images") && on("write") };
const usesAi = aiFlags.analyze || aiFlags.write || aiFlags.judge;
const estimate = estimateCost(refs.length, aiFlags);

console.log(`Models: style/judge ${config.openrouter.styleModel}, text ${config.openrouter.textModel}, image ${config.openrouter.imageModel} (from data/settings.json unless overridden with --style-model, --text-model, --image-model)`);
console.log(`${refs.length} reference(s) in ${refsDir}:`);
for (const r of refs) console.log(`  ${r.name}  (${r.files.map((f) => basename(f)).join(", ")})`);

if (usesAi) {
  console.log("\nEstimated AI cost:");
  for (const line of estimate.lines) console.log(`  ${line}`);
  console.log(`  Total: about $${estimate.total.toFixed(2)}`);
  if (!config.openrouter.apiKey) {
    console.error("\nNo OpenRouter key is set (OPENROUTER_API_KEY), so the AI steps cannot run.");
    process.exit(1);
  }
  if (!on("yes")) {
    console.log("\nNothing was spent. Run again with --yes to go ahead.");
    process.exit(2);
  }
} else {
  console.log("\nFree mode: draft styles from file facts and sample slides. No AI calls.");
}

await mkdir(outDir, { recursive: true });
const results = [];
for (const [index, ref] of refs.entries()) {
  process.stdout.write(`[${index + 1}/${refs.length}] ${ref.name} ... `);
  const result = await evaluateReference(ref, { outDir, analyze: aiFlags.analyze, write: aiFlags.write, judge: aiFlags.judge, images: aiFlags.images });
  results.push(result);
  console.log(result.status === "ok" ? `score ${result.score}${result.pass ? " (pass)" : ""} in ${result.seconds}s` : `FAILED: ${result.error}`);
}

const info = { startedAt: new Date().toISOString(), models: { style: config.openrouter.styleModel, text: config.openrouter.textModel, image: config.openrouter.imageModel }, flags: { analyze: aiFlags.analyze, write: aiFlags.write, judge: aiFlags.judge, images: aiFlags.images }, refsDir, estimatedCost: estimate.total };
await Bun.write(join(outDir, "scores.csv"), toCsv(results));
await Bun.write(join(outDir, "report.md"), toMarkdown(results, info));
await Bun.write(join(outDir, "index.html"), toContactSheet(results));
await Bun.write(join(outDir, "results.json"), JSON.stringify({ info, results }, null, 2));

const sum = summarize(results);
console.log(`\n${sum.passed} of ${sum.total} reach the automatic pass score. Average ${sum.averageScore}. AI cost $${sum.cost.toFixed(4)}.`);
console.log(`Report: ${join(outDir, "report.md")}\nContact sheet: ${join(outDir, "index.html")}`);
