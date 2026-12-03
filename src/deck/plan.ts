import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chatJson } from "../ai/openrouter.ts";
import { config } from "../config.ts";
import { extractSource, SOURCE_EXTENSIONS, sourceKind, type SourceText } from "../sources/index.ts";
import { getStyle } from "../store.ts";
import type { StyleProfile } from "../types.ts";
import { int, isObj, oneOf, str, strList } from "../util/coerce.ts";
import { styleBrief } from "./prompts.ts";
import { DECK_LANGUAGES, type DeckLanguage, type DeckPlan, type DeckPlanResult } from "./types.ts";

export type DeckPlanInput = {
  styleId: string;
  prompt: string;
  title?: string;
  text?: string;
  sourcePath?: string;
  uploads?: { name: string; data: Blob }[];
  model?: string;
};

export const PLAN_SOURCE_CHARS_EACH = 12_000;
export const PLAN_SOURCE_CHARS_TOTAL = 30_000;
const SLIDE_COUNT_MIN = 3;
const SLIDE_COUNT_MAX = 40;

const planSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "language", "aspect", "slideCount", "audience", "goal", "instructions", "outlinePreview"],
  properties: {
    title: { type: "string" },
    language: { type: "string", enum: [...DECK_LANGUAGES] },
    aspect: { type: "string", enum: ["16:9", "4:3"] },
    slideCount: { type: "integer" },
    audience: { type: "string" },
    goal: { type: "string" },
    instructions: { type: "string" },
    outlinePreview: { type: "array", items: { type: "string" } },
  },
};

export function defaultLanguageFor(languages: string[]): DeckLanguage {
  const l = languages.map((x) => x.toLowerCase());
  const km = l.some((x) => x.startsWith("km") || x.startsWith("khmer"));
  const en = l.some((x) => x.startsWith("en"));
  const fr = l.some((x) => x.startsWith("fr"));
  if (km && en) return "km+en";
  if (km) return "km";
  if (fr && en) return "fr+en";
  if (fr) return "fr";
  return "en";
}

export function fallbackPlan(profile: StyleProfile, input: { title?: string; prompt?: string }): DeckPlan {
  return {
    title: (input.title ?? "").trim() || (input.prompt ?? "").trim().split(/\n/)[0]!.slice(0, 80),
    language: defaultLanguageFor(profile.tone.languages),
    aspect: profile.aspect === "4:3" ? "4:3" : "16:9",
    slideCount: 10,
    audience: "",
    goal: "",
    instructions: "",
    outlinePreview: [],
  };
}

export function normalizeDeckPlan(raw: unknown, fallback: DeckPlan, issues: string[], authorTitle?: string): DeckPlan {
  if (!isObj(raw)) {
    issues.push("The model did not return a plan; defaults were used");
    return fallback;
  }
  const title = (authorTitle ?? "").trim() || str(raw.title) || fallback.title;
  if (!str(raw.title) && !authorTitle?.trim()) issues.push("The model gave no title");
  const language = oneOf(raw.language, DECK_LANGUAGES, fallback.language);
  const slideCount = int(raw.slideCount, SLIDE_COUNT_MIN, SLIDE_COUNT_MAX, fallback.slideCount);
  const outlinePreview = strList(raw.outlinePreview, SLIDE_COUNT_MAX);
  return {
    title,
    language,
    aspect: oneOf(raw.aspect, ["16:9", "4:3"] as const, fallback.aspect),
    slideCount,
    audience: str(raw.audience),
    goal: str(raw.goal),
    instructions: str(raw.instructions),
    outlinePreview,
  };
}

export function planSystemPrompt(profile: StyleProfile): string {
  return `You prepare the setup of a new slide deck. The author gives one free-form request and optionally source material. Decide every setup field yourself.

Style the deck will use (JSON): ${JSON.stringify(styleBrief(profile))}

Decide:
- title: a short deck title in the main language of the request. If the author already gave a title, repeat it unchanged.
- language: one of ${DECK_LANGUAGES.join(", ")}. Follow what the author asks for; otherwise the language of the request and sources; otherwise the style's languages (${profile.tone.languages.join(", ") || "unknown"}).
- aspect: "16:9" unless the author asks for 4:3 or the style is 4:3 (${profile.aspect}).
- slideCount: an integer from ${SLIDE_COUNT_MIN} to ${SLIDE_COUNT_MAX}. Use the number the author asks for; otherwise judge by the amount of material and the time available (about 1 slide per minute of talking, fewer for short briefings, more for detailed reports).
- audience: who will watch it, as one short phrase.
- goal: what the audience should take away, one sentence.
- instructions: tone, emphasis, things to include or avoid that the author asked for, kept short; empty when there is nothing beyond the other fields.
- outlinePreview: one short working title per slide, in slide order, exactly slideCount entries, the first being the opening slide and the last the closing slide.
Do not invent facts that are neither in the request nor in the sources. Return only JSON matching the schema.`;
}

async function readPlanSources(input: DeckPlanInput): Promise<SourceText[]> {
  const dir = await mkdtemp(join(tmpdir(), "slide-plan-"));
  const texts: SourceText[] = [];
  try {
    for (const [i, u] of (input.uploads ?? []).entries()) {
      if (!sourceKind(u.name)) throw new Error(`Unsupported source file: ${u.name}. Use ${SOURCE_EXTENSIONS.join(", ")}`);
      const target = join(dir, `${i}-${basename(u.name)}`);
      await Bun.write(target, u.data);
      texts.push(await extractSource(target, u.name));
    }
    const path = input.sourcePath?.trim();
    if (path) {
      if (!(await Bun.file(path).exists())) throw new Error(`Meeting Notes file not found: ${path}`);
      if (!/\.(md|markdown|txt)$/i.test(path)) throw new Error("Meeting Notes path must point to a .md or .txt summary");
      texts.push(await extractSource(path, basename(path), "meeting-notes"));
    }
    if (input.text?.trim()) texts.push({ file: "pasted.txt", kind: "pasted", text: input.text.trim() });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return texts;
}

export function sourceExcerpt(sources: SourceText[]): string {
  let budget = PLAN_SOURCE_CHARS_TOTAL;
  const parts: string[] = [];
  for (const s of sources) {
    if (budget <= 0) break;
    const take = s.text.slice(0, Math.min(PLAN_SOURCE_CHARS_EACH, budget));
    budget -= take.length;
    parts.push(`### Source: ${s.file} (${s.kind}, ${s.text.length} characters${take.length < s.text.length ? ", excerpt" : ""})\n${take}`);
  }
  return parts.join("\n\n");
}

export async function planDeck(input: DeckPlanInput): Promise<DeckPlanResult> {
  const style = input.styleId ? await getStyle(input.styleId) : null;
  if (!style) throw new Error("Style not found");
  if (!style.profile) throw new Error("This style has no profile yet. Wait for analysis to finish.");
  if (!config.openrouter.apiKey) throw new Error("No AI provider key is set. Add one in Settings.");
  const prompt = (input.prompt ?? "").trim();
  if (!prompt) throw new Error("Describe the deck you want");

  const sources = await readPlanSources(input);
  const excerpt = sourceExcerpt(sources);
  const fallback = fallbackPlan(style.profile, { title: input.title, prompt });
  const issues: string[] = [];
  const res = await chatJson({
    model: input.model || config.openrouter.textModel,
    system: planSystemPrompt(style.profile),
    content: [
      {
        type: "text",
        text: `Author's title: ${input.title?.trim() || "(not given, choose one)"}\n\nAuthor's request:\n${prompt}\n\nSource material:\n${excerpt || "(none provided)"}`,
      },
    ],
    schema: { name: "deck_plan", schema: planSchema },
    maxTokens: 3000,
    temperature: 0.3,
  });
  const plan = normalizeDeckPlan(res.data, fallback, issues, input.title);
  return { plan, issues, sources: sources.map((s) => ({ file: s.file, kind: s.kind, chars: s.text.length })) };
}
