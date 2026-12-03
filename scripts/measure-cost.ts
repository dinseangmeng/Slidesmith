import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { config } from "../src/config.ts";
import { generateOutline, writeSlides } from "../src/deck/generate.ts";
import { generateDeckImages } from "../src/deck/images.ts";
import { createDeck, requireDeck, deleteDeck } from "../src/deck/store.ts";
import type { Deck, DeckUsage } from "../src/deck/types.ts";
import { fallbackImagePrice, fallbackTextPrice, imageModelPricePerImage, textModelPrices } from "./model-prices.ts";

type Args = { style: string; count: number; slides: number; language: string; promptsFile: string; out: string; live: boolean; cleanup: boolean; images: boolean };

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string>();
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
  const style = flags.get("style");
  if (!style) throw new Error("Usage: bun scripts/measure-cost.ts --style <style-id> [--count 50] [--slides 8] [--lang en] [--prompts file.txt] [--out costs.csv] [--no-images] [--cleanup] [--live]");
  return {
    style,
    count: Number(flags.get("count") ?? 50),
    slides: Number(flags.get("slides") ?? 8),
    language: flags.get("lang") ?? "en",
    promptsFile: resolve(flags.get("prompts") ?? "scripts/measure-cost.prompts.txt"),
    out: resolve(flags.get("out") ?? `measure-cost-${new Date().toISOString().slice(0, 10)}.csv`),
    live: flags.get("live") === "true",
    cleanup: flags.get("cleanup") === "true",
    images: flags.get("no-images") !== "true",
  };
}

function usageDelta(after: DeckUsage, before: DeckUsage): DeckUsage {
  return {
    promptTokens: after.promptTokens - before.promptTokens,
    completionTokens: after.completionTokens - before.completionTokens,
    cost: Math.max(0, after.cost - before.cost),
    calls: after.calls - before.calls,
  };
}

export function estimateTextCost(usage: DeckUsage, model: string): number {
  const price = textModelPrices[model] ?? fallbackTextPrice;
  return (usage.promptTokens * price.inputPerMillion + usage.completionTokens * price.outputPerMillion) / 1_000_000;
}

export function estimateImageCost(imageCount: number, model: string): number {
  return imageCount * (imageModelPricePerImage[model] ?? fallbackImagePrice);
}

export function reportedOrEstimated(reported: number, estimated: number): { value: number; source: "reported" | "estimated" } {
  return reported > 0 ? { value: reported, source: "reported" } : { value: estimated, source: "estimated" };
}

export function csvRow(values: (string | number)[]): string {
  return values.map((v) => (typeof v === "number" ? String(v) : `"${v.replace(/"/g, '""')}"`)).join(",");
}

const header = ["index", "deck_id", "status", "slides", "images_generated", "images_failed", "text_calls", "prompt_tokens", "completion_tokens", "text_cost_usd", "image_cost_usd", "total_cost_usd", "cost_source", "seconds_outline", "seconds_write", "seconds_images", "seconds_total", "issues", "error"];

async function loadPrompts(path: string, count: number): Promise<string[]> {
  const lines = (await Bun.file(path).text()).split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error(`No prompts in ${path}`);
  return Array.from({ length: count }, (_, i) => lines[i % lines.length]!);
}

async function measureOne(index: number, prompt: string, args: Args): Promise<{ row: string; total: number }> {
  const textModel = config.openrouter.textModel;
  const imageModel = config.openrouter.imageModel;
  const startedAt = performance.now();
  let deck: Deck | null = null;
  let outlineSeconds = 0;
  let writeSeconds = 0;
  let imageSeconds = 0;
  let imagesGenerated = 0;
  let imagesFailed = 0;
  let textUsage: DeckUsage = { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 };
  let imageReportedCost = 0;
  let errorMessage = "";
  try {
    deck = await createDeck({ title: `Cost sample ${index + 1}`, styleId: args.style, language: args.language, slideCount: args.slides, text: prompt, goal: prompt }, []);
    const zero: DeckUsage = { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 };

    let mark = performance.now();
    await generateOutline(deck.id, {});
    outlineSeconds = (performance.now() - mark) / 1000;

    mark = performance.now();
    await writeSlides(deck.id, {});
    writeSeconds = (performance.now() - mark) / 1000;
    const afterWrite = (await requireDeck(deck.id)).usage;
    textUsage = usageDelta(afterWrite, zero);

    if (args.images) {
      mark = performance.now();
      const result = await generateDeckImages(deck.id, {});
      imageSeconds = (performance.now() - mark) / 1000;
      imagesGenerated = result.generated;
      imagesFailed = result.failed;
      imageReportedCost = usageDelta((await requireDeck(deck.id)).usage, afterWrite).cost;
    }
  } catch (e) {
    errorMessage = (e as Error).message;
  }

  const final = deck ? await requireDeck(deck.id).catch(() => null) : null;
  const text = reportedOrEstimated(textUsage.cost, estimateTextCost(textUsage, textModel));
  const image = reportedOrEstimated(imageReportedCost, estimateImageCost(imagesGenerated, imageModel));
  const source = text.source === "reported" && (image.source === "reported" || imagesGenerated === 0) ? "reported" : "estimated";
  const row = csvRow([
    index + 1,
    deck?.id ?? "",
    final?.status ?? "failed",
    final?.slides.length ?? 0,
    imagesGenerated,
    imagesFailed,
    textUsage.calls,
    textUsage.promptTokens,
    textUsage.completionTokens,
    Number(text.value.toFixed(6)),
    Number(image.value.toFixed(6)),
    Number((text.value + image.value).toFixed(6)),
    source,
    Number(outlineSeconds.toFixed(1)),
    Number(writeSeconds.toFixed(1)),
    Number(imageSeconds.toFixed(1)),
    Number(((performance.now() - startedAt) / 1000).toFixed(1)),
    final?.issues.length ?? 0,
    errorMessage,
  ]);
  if (deck && args.cleanup) await deleteDeck(deck.id);
  return { row, total: text.value + image.value };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prompts = await loadPrompts(args.promptsFile, args.count);
  const callsPerDeck = 1 + Math.ceil(args.slides / 6) + (args.images ? Math.ceil(args.slides / 2) : 0);
  console.log(`Plan: ${args.count} decks x ${args.slides} slides, style ${args.style}, text model ${config.openrouter.textModel}, image model ${config.openrouter.imageModel}`);
  console.log(`Roughly ${callsPerDeck} AI calls per deck, ${callsPerDeck * args.count} in total. Output: ${args.out}`);
  if (!args.live) {
    console.log("Dry run. Nothing was called. Add --live to spend real OpenRouter credits.");
    return;
  }
  if (!config.openrouter.apiKey) throw new Error("No OpenRouter key set");
  await mkdir(dirname(args.out), { recursive: true });
  const rows = [csvRow(header)];
  const totals: number[] = [];
  for (let i = 0; i < prompts.length; i++) {
    const measured = await measureOne(i, prompts[i]!, args);
    rows.push(measured.row);
    totals.push(measured.total);
    await Bun.write(args.out, rows.join("\n") + "\n");
    console.log(`${i + 1}/${prompts.length} done`);
  }
  const average = totals.reduce((a, b) => a + b, 0) / Math.max(1, totals.length);
  console.log(`Average total cost per deck: $${average.toFixed(4)}  (${args.out})`);
}

if (import.meta.main) await main();
