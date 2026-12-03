import { chatJson, imageDataUrl, type ContentPart } from "../ai/openrouter.ts";
import { config } from "../config.ts";
import { int } from "../util/coerce.ts";

export type JudgeResult = { color: number; font: number; layout: number; spacing: number; logo: number; overall: number; notes: string };

export const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["color", "font", "layout", "spacing", "logo", "overall", "notes"],
  properties: {
    color: { type: "integer" },
    font: { type: "integer" },
    layout: { type: "integer" },
    spacing: { type: "integer" },
    logo: { type: "integer" },
    overall: { type: "integer" },
    notes: { type: "string" },
  },
};

export function normalizeJudge(raw: unknown): JudgeResult {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const score = (key: string) => int(r[key], 1, 5, 1);
  return { color: score("color"), font: score("font"), layout: score("layout"), spacing: score("spacing"), logo: score("logo"), overall: score("overall"), notes: typeof r.notes === "string" ? r.notes.slice(0, 600) : "" };
}

const JUDGE_SYSTEM = `You compare NEW slides against REFERENCE slides from a brand's own deck. Rate how well the new slides look like they belong to the same brand, from 1 (clearly different brand) to 5 (indistinguishable style).
Rate separately: color (palette and use of color), font (typeface, size and weight impression), layout (structure, alignment, decoration), spacing (margins, density, white space), logo (placement and size, 3 if there is no logo in the reference), overall.
Judge style only, not the topic of the text. Reply with the JSON object only. Notes: at most two short sentences naming the biggest mismatch.`;

export async function judgeStyleMatch(input: { referenceImages: string[]; slideImages: string[]; model?: string }): Promise<{ result: JudgeResult; cost: number }> {
  const content: ContentPart[] = [{ type: "text", text: "REFERENCE slides (the brand):" }];
  for (const path of input.referenceImages) content.push({ type: "image_url", image_url: { url: await imageDataUrl(path) } });
  content.push({ type: "text", text: "NEW slides (to be judged):" });
  for (const path of input.slideImages) content.push({ type: "image_url", image_url: { url: await imageDataUrl(path) } });
  const res = await chatJson({ model: input.model ?? config.openrouter.styleModel, system: JUDGE_SYSTEM, content, schema: { name: "style_match", schema: JUDGE_SCHEMA }, maxTokens: 600, temperature: 0 });
  return { result: normalizeJudge(res.data), cost: Number(res.usage?.cost ?? 0) || 0 };
}
