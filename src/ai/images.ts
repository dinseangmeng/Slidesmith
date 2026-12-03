import { assertPublicHttps } from "../util/netsafe.ts";
import { config } from "../config.ts";
import { findImageModel, type ImageModel, type ParameterDescriptor } from "./models.ts";
import { describeOpenRouterError, fetchWithRetry, post } from "./openrouter.ts";
import { PROVIDERS } from "./providers.ts";
import { getSettings } from "../settings.ts";
import { sanitizeSvg, SvgError, viewBoxForAspect } from "../util/svg.ts";

export type ImageRequest = {
  model: string;
  prompt: string;
  aspect?: string;
  seed?: number | null;
  references?: string[];
  palette?: string[];
  kind?: "picture" | "icon";
};

export type ImageResult = { bytes: Uint8Array; mediaType: string; model: string; cost: number; usage: Record<string, number> | null; via: "images" | "chat" | "svg" };

export class ImageError extends Error {
  constructor(
    message: string,
    public kind: "refused" | "transient" | "fatal" | "credits",
  ) {
    super(message);
  }
}

const REFUSAL = /safety|policy|moderat|content.?filter|refus|not allowed|prohibited|violat|blocked|sensitive/i;

function headers(): Record<string, string> {
  if (!config.openrouter.apiKey) throw new ImageError("No AI provider key is set. Add one in Settings.", "fatal");
  const h: Record<string, string> = { Authorization: `Bearer ${config.openrouter.apiKey}`, "Content-Type": "application/json" };
  if (config.openrouter.provider === "openrouter") h["X-Title"] = config.openrouter.appName;
  return h;
}

function classify(status: number, detail: string): ImageError {
  const described = describeOpenRouterError(status, detail);
  if (described.kind === "credits" || described.kind === "auth") return new ImageError(described.message, described.kind === "credits" ? "credits" : "fatal");
  const message = described.message;
  if (REFUSAL.test(detail)) return new ImageError(message, "refused");
  if (status === 429 || status >= 500 || status === 408) return new ImageError(message, "transient");
  return new ImageError(message, "fatal");
}

function acceptsValue(desc: ParameterDescriptor | undefined, value: string): boolean {
  if (!desc) return false;
  if (desc.type === "enum") return desc.values.includes(value);
  return true;
}

export function buildImagesBody(req: ImageRequest, model: ImageModel | null): Record<string, unknown> {
  const params = model?.supportedParameters ?? {};
  const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n: 1 };
  if (req.aspect && (model ? acceptsValue(params.aspect_ratio, req.aspect) : true)) body.aspect_ratio = req.aspect;
  if (req.seed !== null && req.seed !== undefined && params.seed) body.seed = req.seed;
  if (params.resolution?.type === "enum" && params.resolution.values.includes("1K")) body.resolution = "1K";
  const refs = req.references ?? [];
  if (refs.length && params.input_references) {
    const desc = params.input_references;
    const max = desc.type === "range" ? Math.max(0, desc.max) : refs.length;
    const use = refs.slice(0, max);
    if (use.length) body.input_references = use.map((url) => ({ type: "image_url", image_url: { url } }));
  }
  return body;
}

function decodeDataUrl(url: string): { bytes: Uint8Array; mediaType: string } {
  const m = url.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!m) throw new ImageError("Image response was not a data URL", "fatal");
  const data = m[3]!;
  return { bytes: new Uint8Array(m[2] ? Buffer.from(data, "base64") : Buffer.from(decodeURIComponent(data))), mediaType: m[1] ?? "image/png" };
}

async function viaImagesEndpoint(req: ImageRequest, model: ImageModel | null): Promise<ImageResult> {
  let res: Response;
  try {
    res = await fetchWithRetry(`${config.openrouter.baseUrl}/images`, { method: "POST", headers: headers(), body: JSON.stringify(buildImagesBody(req, model)) }, 4);
  } catch (e) {
    throw new ImageError(`Network error: ${(e as Error).message}`, "transient");
  }
  const text = await res.text();
  if (!res.ok) throw classify(res.status, text);
  let json: { data?: { b64_json?: string; url?: string; media_type?: string }[]; usage?: Record<string, number>; error?: { message?: string } };
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImageError("Image endpoint returned invalid JSON", "transient");
  }
  if (json.error) throw classify(400, json.error.message ?? "error");
  const item = json.data?.[0];
  if (!item) throw new ImageError("No image returned (the request may have been refused)", "refused");
  let bytes: Uint8Array;
  let mediaType = item.media_type ?? "image/png";
  if (item.b64_json) bytes = new Uint8Array(Buffer.from(item.b64_json, "base64"));
  else if (item.url?.startsWith("data:")) ({ bytes, mediaType } = decodeDataUrl(item.url));
  else if (item.url) {
    const r = await fetch(assertPublicHttps(item.url));
    if (!r.ok) throw new ImageError(`Could not download image: ${r.status}`, "transient");
    bytes = new Uint8Array(await r.arrayBuffer());
    mediaType = r.headers.get("content-type") ?? mediaType;
  } else throw new ImageError("Image response had no data", "fatal");
  return { bytes, mediaType, model: req.model, cost: Number(json.usage?.cost ?? 0) || 0, usage: json.usage ?? null, via: "images" };
}

async function viaChat(req: ImageRequest): Promise<ImageResult> {
  const content: unknown[] = [{ type: "text", text: req.prompt }];
  for (const url of (req.references ?? []).slice(0, 3)) content.push({ type: "image_url", image_url: { url } });
  const body: Record<string, unknown> = {
    model: req.model,
    modalities: ["image", "text"],
    messages: [{ role: "user", content }],
    usage: { include: true },
  };
  if (req.aspect) body.image_config = { aspect_ratio: req.aspect };
  let res: Response;
  try {
    res = await fetchWithRetry(`${config.openrouter.baseUrl}/chat/completions`, { method: "POST", headers: headers(), body: JSON.stringify(body) }, 4);
  } catch (e) {
    throw new ImageError(`Network error: ${(e as Error).message}`, "transient");
  }
  const text = await res.text();
  if (!res.ok) throw classify(res.status, text);
  const json = JSON.parse(text) as {
    choices?: { message?: { content?: unknown; images?: { image_url?: { url?: string } }[] }; finish_reason?: string }[];
    usage?: Record<string, number>;
    error?: { message?: string };
  };
  if (json.error) throw classify(400, json.error.message ?? "error");
  const msg = json.choices?.[0]?.message;
  const url = msg?.images?.[0]?.image_url?.url;
  if (!url) {
    const said = typeof msg?.content === "string" ? msg.content.slice(0, 200) : "";
    throw new ImageError(`The model returned no image${said ? `: ${said}` : ""}`, "refused");
  }
  const { bytes, mediaType } = url.startsWith("data:") ? decodeDataUrl(url) : await fetch(assertPublicHttps(url)).then(async (r) => ({ bytes: new Uint8Array(await r.arrayBuffer()), mediaType: r.headers.get("content-type") ?? "image/png" }));
  return { bytes, mediaType, model: req.model, cost: Number(json.usage?.cost ?? 0) || 0, usage: json.usage ?? null, via: "chat" };
}

async function viaOpenAiImages(req: ImageRequest): Promise<ImageResult> {
  let res: Response;
  try {
    res = await fetchWithRetry(`${config.openrouter.baseUrl}/images/generations`, { method: "POST", headers: headers(), body: JSON.stringify({ model: req.model, prompt: req.prompt, n: 1, response_format: "b64_json" }) }, 4);
  } catch (e) {
    throw new ImageError(`Network error: ${(e as Error).message}`, "transient");
  }
  const text = await res.text();
  if (!res.ok) throw classify(res.status, text);
  let json: { data?: { b64_json?: string; url?: string }[]; error?: { message?: string } };
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImageError("Image endpoint returned invalid JSON", "transient");
  }
  if (json.error) throw classify(400, json.error.message ?? "error");
  const item = json.data?.[0];
  if (item?.b64_json) return { bytes: new Uint8Array(Buffer.from(item.b64_json, "base64")), mediaType: "image/png", model: req.model, cost: 0, usage: null, via: "images" };
  if (item?.url) {
    if (item.url.startsWith("data:")) return { ...decodeDataUrl(item.url), model: req.model, cost: 0, usage: null, via: "images" };
    const r = await fetch(assertPublicHttps(item.url));
    if (!r.ok) throw new ImageError(`Could not download image: ${r.status}`, "transient");
    return { bytes: new Uint8Array(await r.arrayBuffer()), mediaType: r.headers.get("content-type") ?? "image/png", model: req.model, cost: 0, usage: null, via: "images" };
  }
  throw new ImageError("No image returned (the request may have been refused)", "refused");
}

export function buildSvgInstructions(req: Pick<ImageRequest, "aspect" | "palette" | "kind">): string {
  const box = req.kind === "icon" ? { width: 512, height: 512 } : viewBoxForAspect(req.aspect);
  return [
    "You are an illustrator who draws slide visuals directly as SVG code.",
    `Reply with one complete <svg> element only: xmlns="http://www.w3.org/2000/svg", viewBox="0 0 ${box.width} ${box.height}", no width or height attributes.`,
    req.kind === "icon"
      ? "Draw one simple, bold, centered flat icon with generous padding and a transparent background."
      : "Draw a clean flat vector illustration that fills the whole canvas, with a background shape covering the full viewBox.",
    req.palette?.length ? `Use these exact colors: ${req.palette.join(", ")} (plus white, near-black and tints of them).` : "",
    "Use only basic shapes, paths, groups, linearGradient and radialGradient. Keep it under 300 elements.",
    "Never use <script>, <foreignObject>, <image>, external links, fonts or CSS imports. No text, letters or numbers unless the description asks for a label.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function viaSvg(req: ImageRequest): Promise<ImageResult> {
  const model = getSettings().textModel;
  const content: unknown[] = [{ type: "text", text: `Draw this as SVG:\n${req.prompt}` }];
  for (const url of (req.references ?? []).filter((u) => !u.startsWith("data:image/svg")).slice(0, 2)) content.push({ type: "image_url", image_url: { url } });
  let res: Response;
  try {
    res = await post({ model, messages: [{ role: "system", content: buildSvgInstructions(req) }, { role: "user", content }], max_tokens: 12000, temperature: 0.4, usage: { include: true } });
  } catch (e) {
    throw new ImageError((e as Error).message, "transient");
  }
  const text = await res.text();
  if (!res.ok) throw classify(res.status, text);
  const json = JSON.parse(text) as { model?: string; choices?: { message?: { content?: string | { text?: string }[] } }[]; usage?: Record<string, number> };
  const raw = json.choices?.[0]?.message?.content;
  const body = typeof raw === "string" ? raw : (raw ?? []).map((p) => p.text ?? "").join("");
  let svg: string;
  try {
    svg = sanitizeSvg(body);
  } catch (e) {
    throw new ImageError((e as Error).message, e instanceof SvgError ? "transient" : "fatal");
  }
  return { bytes: new TextEncoder().encode(svg), mediaType: "image/svg+xml", model: json.model ?? model, cost: Number(json.usage?.cost ?? 0) || 0, usage: json.usage ?? null, via: "svg" };
}

export async function generateImage(req: ImageRequest): Promise<ImageResult> {
  const settings = getSettings();
  if (settings.visualMode === "svg" || !req.model) return viaSvg(req);
  const endpoint = PROVIDERS[settings.aiProvider].imageEndpoint;
  if (!endpoint) return viaSvg(req);
  if (endpoint === "openai") return viaOpenAiImages(req);
  const model = await findImageModel(req.model);
  if (!model) return viaChat(req);
  try {
    return await viaImagesEndpoint(req, model);
  } catch (e) {
    if (e instanceof ImageError && e.kind === "fatal" && /404|not found|unsupported|not support/i.test(e.message)) return viaChat(req);
    throw e;
  }
}

export function extensionFor(mediaType: string): string {
  if (/svg/.test(mediaType)) return ".svg";
  if (/jpe?g/.test(mediaType)) return ".jpg";
  if (/webp/.test(mediaType)) return ".webp";
  return ".png";
}
