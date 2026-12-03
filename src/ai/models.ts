import { config } from "../config.ts";
import { ANTHROPIC_VERSION } from "./anthropic.ts";
import { PROVIDERS, type ProviderId } from "./providers.ts";

export type TextModel = {
  id: string;
  name: string;
  inputModalities: string[];
  outputModalities: string[];
  acceptsImages: boolean;
  contextLength: number | null;
  pricing: Record<string, string>;
};

export type ParameterDescriptor =
  | { type: "enum"; values: string[] }
  | { type: "range"; min: number; max: number }
  | { type: "boolean" };

export type ImageModel = {
  id: string;
  name: string;
  description: string;
  inputModalities: string[];
  outputModalities: string[];
  acceptsImages: boolean;
  supportedParameters: Record<string, ParameterDescriptor>;
  supportsStreaming: boolean;
};

const CACHE_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: unknown }>();

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function providerHeaders(provider: ProviderId, apiKey: string): Record<string, string> {
  if (PROVIDERS[provider].wire === "anthropic") return { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION };
  const headers: Record<string, string> = {};
  if (provider === "openrouter") headers["X-Title"] = config.openrouter.appName;
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

async function getJsonFrom(provider: ProviderId, apiKey: string, path: string): Promise<unknown> {
  const res = await fetch(`${PROVIDERS[provider].baseUrl}${path}`, { headers: providerHeaders(provider, apiKey), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${PROVIDERS[provider].label} ${res.status} for ${path}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function getJson(path: string): Promise<unknown> {
  return getJsonFrom(config.openrouter.provider, config.openrouter.apiKey, path);
}

export function normalizeProviderModels(provider: ProviderId, raw: unknown): TextModel[] {
  if (provider === "openrouter") return normalizeTextModels(raw);
  const list = isObj(raw) && Array.isArray(raw.data) ? raw.data : [];
  const models: TextModel[] = [];
  for (const m of list) {
    if (!isObj(m) || typeof m.id !== "string") continue;
    const id = m.id.replace(/^models\//, "");
    if (/embed|tts|audio|aqa|imagen|veo|whisper|moderation/i.test(id)) continue;
    const name = typeof m.display_name === "string" ? m.display_name : typeof m.name === "string" ? m.name : id;
    models.push({ id, name, inputModalities: ["text", "image"], outputModalities: ["text"], acceptsImages: true, contextLength: typeof m.max_input_tokens === "number" ? m.max_input_tokens : null, pricing: {} });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

export function normalizeProviderImageModels(provider: ProviderId, raw: unknown): ImageModel[] {
  if (provider === "openrouter") return normalizeImageModels(raw);
  const list = isObj(raw) && Array.isArray(raw.data) ? raw.data : [];
  return list
    .filter((m): m is Record<string, unknown> & { id: string } => isObj(m) && typeof m.id === "string" && /imagen|image|dall-e|gpt-image|flux|sdxl|stable-diffusion/i.test(m.id))
    .map((m) => {
      const id = m.id.replace(/^models\//, "");
      return { id, name: id, description: "", inputModalities: ["text"], outputModalities: ["image"], acceptsImages: false, supportedParameters: {}, supportsStreaming: false };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function probeProvider(provider: ProviderId, apiKey: string): Promise<{ textModels: TextModel[]; imageModels: ImageModel[] }> {
  const raw = await getJsonFrom(provider, apiKey, "/models");
  const textModels = normalizeProviderModels(provider, raw);
  let imageModels: ImageModel[] = [];
  if (provider === "openrouter") imageModels = normalizeImageModels(await getJsonFrom(provider, apiKey, "/images/models").catch(() => ({ data: [] })));
  else if (PROVIDERS[provider].imageEndpoint) imageModels = normalizeProviderImageModels(provider, raw);
  return { textModels, imageModels };
}

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function normalizeParameterDescriptors(raw: unknown): Record<string, ParameterDescriptor> {
  const out: Record<string, ParameterDescriptor> = {};
  if (Array.isArray(raw)) {
    for (const name of strList(raw)) out[name] = { type: "boolean" };
    return out;
  }
  if (!isObj(raw)) return out;
  for (const [name, d] of Object.entries(raw)) {
    if (!isObj(d)) {
      if (d) out[name] = { type: "boolean" };
      continue;
    }
    if (d.type === "enum") out[name] = { type: "enum", values: strList(d.values) };
    else if (d.type === "range") out[name] = { type: "range", min: Number(d.min ?? 0), max: Number(d.max ?? 0) };
    else out[name] = { type: "boolean" };
  }
  return out;
}

export function normalizeTextModels(raw: unknown): TextModel[] {
  const list = isObj(raw) && Array.isArray(raw.data) ? raw.data : [];
  const models: TextModel[] = [];
  for (const m of list) {
    if (!isObj(m) || typeof m.id !== "string") continue;
    const arch = isObj(m.architecture) ? m.architecture : {};
    const inputModalities = strList(arch.input_modalities);
    const outputModalities = strList(arch.output_modalities);
    if (outputModalities.length && !outputModalities.includes("text")) continue;
    const pricing: Record<string, string> = {};
    if (isObj(m.pricing)) for (const [k, v] of Object.entries(m.pricing)) if (typeof v === "string" || typeof v === "number") pricing[k] = String(v);
    models.push({
      id: m.id,
      name: typeof m.name === "string" ? m.name : m.id,
      inputModalities,
      outputModalities: outputModalities.length ? outputModalities : ["text"],
      acceptsImages: inputModalities.includes("image"),
      contextLength: typeof m.context_length === "number" ? m.context_length : null,
      pricing,
    });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

export function normalizeImageModels(raw: unknown): ImageModel[] {
  const list = isObj(raw) && Array.isArray(raw.data) ? raw.data : [];
  const models: ImageModel[] = [];
  for (const m of list) {
    if (!isObj(m) || typeof m.id !== "string") continue;
    const arch = isObj(m.architecture) ? m.architecture : {};
    const inputModalities = strList(arch.input_modalities);
    models.push({
      id: m.id,
      name: typeof m.name === "string" ? m.name : m.id,
      description: typeof m.description === "string" ? m.description : "",
      inputModalities,
      outputModalities: strList(arch.output_modalities),
      acceptsImages: inputModalities.includes("image"),
      supportedParameters: normalizeParameterDescriptors(m.supported_parameters),
      supportsStreaming: m.supports_streaming === true,
    });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

export function listTextModels(): Promise<TextModel[]> {
  const provider = config.openrouter.provider;
  return cached(`text:${provider}`, async () => normalizeProviderModels(provider, await getJson("/models")));
}

export function listImageModels(): Promise<ImageModel[]> {
  const provider = config.openrouter.provider;
  if (provider === "openrouter") return cached("image:openrouter", async () => normalizeImageModels(await getJson("/images/models")));
  if (!PROVIDERS[provider].imageEndpoint) return Promise.resolve([]);
  return cached(`image:${provider}`, async () => normalizeProviderImageModels(provider, await getJson("/models")));
}

export async function findImageModel(id: string): Promise<ImageModel | null> {
  try {
    return (await listImageModels()).find((m) => m.id === id) ?? null;
  } catch {
    return null;
  }
}
