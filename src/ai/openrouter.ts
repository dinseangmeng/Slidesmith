import { config } from "../config.ts";
import { anthropicHeaders, fromAnthropicResponse, toAnthropicRequest } from "./anthropic.ts";
import { PROVIDERS } from "./providers.ts";

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ChatJsonResult = { data: unknown; raw: string; model: string; usage: Record<string, number> | null };

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export function visionReadable(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return Boolean(MIME[ext]);
}

export async function imageDataUrl(path: string): Promise<string> {
  const ext = path.split(".").pop()!.toLowerCase();
  const mime = MIME[ext];
  if (!mime) throw new Error(`Unsupported image type for vision: ${path}`);
  const b64 = Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64");
  return `data:${mime};base64,${b64}`;
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const objStart = body.indexOf("{");
  const arrStart = body.indexOf("[");
  const useArray = arrStart >= 0 && (objStart < 0 || arrStart < objStart);
  const start = useArray ? arrStart : objStart;
  const end = useArray ? body.lastIndexOf("]") : body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Model response did not contain JSON");
  const slice = body.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    return JSON.parse(slice.replace(/,\s*([}\]])/g, "$1"));
  }
}

export type UsageTotals = { promptTokens: number; completionTokens: number; cost: number; calls: number };

export function usageOf(usage: Record<string, number> | null): UsageTotals {
  const u = usage ?? {};
  return { promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0, cost: typeof u.cost === "number" ? u.cost : 0, calls: 1 };
}

export function addUsage(into: UsageTotals, add: UsageTotals) {
  into.promptTokens += add.promptTokens;
  into.completionTokens += add.completionTokens;
  into.cost = Math.round((into.cost + add.cost) * 1e6) / 1e6;
  into.calls += add.calls;
}

export const CREDITS_URL = "https://openrouter.ai/settings/credits";

export class OpenRouterError extends Error {
  constructor(
    message: string,
    public status: number,
    public kind: "credits" | "auth" | "other",
  ) {
    super(message);
  }
}

function providerLabel(): string {
  return PROVIDERS[config.openrouter.provider].label;
}

export function describeOpenRouterError(status: number, detail: string): OpenRouterError {
  const label = providerLabel();
  let message = "";
  try {
    message = (JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? "";
  } catch {
    message = detail.slice(0, 300);
  }
  if (status === 402 || /insufficient credits|credit balance|quota|billing/i.test(message)) {
    const where = config.openrouter.provider === "openrouter" ? ` Add credits at ${CREDITS_URL}, then try again.` : ` Check your ${label} account balance or quota, then try again.`;
    return new OpenRouterError(`Out of ${label} credits.${where}`, status, "credits");
  }
  if (status === 401 || status === 403) return new OpenRouterError(`${label} rejected the API key (${status}). Check the key in Settings.`, status, "auth");
  return new OpenRouterError(`${label} ${status}: ${message || detail.slice(0, 300)}`, status, "other");
}

export function isCreditsError(e: unknown): boolean {
  return (e instanceof OpenRouterError && e.kind === "credits") || /^Out of .+ credits/.test((e as Error)?.message ?? "");
}

export async function fetchCredits(): Promise<{ total: number; used: number; remaining: number } | null> {
  if (!config.openrouter.apiKey || config.openrouter.provider !== "openrouter") return null;
  const res = await fetch(`${config.openrouter.baseUrl}/credits`, { headers: { Authorization: `Bearer ${config.openrouter.apiKey}` } });
  if (!res.ok) return null;
  const data = ((await res.json()) as { data?: { total_credits?: number; total_usage?: number } }).data ?? {};
  const total = Number(data.total_credits ?? 0);
  const used = Number(data.total_usage ?? 0);
  return { total, used, remaining: Math.round((total - used) * 10000) / 10000 };
}

export const REQUEST_TIMEOUT_MS = 240_000;

export const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

export function retryDelayMs(attempt: number, retryAfter: string | null): number {
  const header = retryAfter ? Number(retryAfter) : NaN;
  const base = Number.isFinite(header) && header > 0 ? header * 1000 : 2000 * 2 ** attempt;
  return Math.min(60_000, base + Math.round(Math.random() * 750));
}

export async function fetchWithRetry(url: string, init: RequestInit, attempts = 5): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(init.signal ? [init.signal] : [])]) });
      if (!RETRY_STATUSES.has(res.status) || attempt === attempts - 1) return res;
      await res.body?.cancel().catch(() => {});
      await Bun.sleep(retryDelayMs(attempt, res.headers.get("retry-after")));
    } catch (e) {
      if (init.signal?.aborted) throw e;
      lastError = e;
      if (attempt === attempts - 1) break;
      await Bun.sleep(retryDelayMs(attempt, null));
    }
  }
  const timedOut = (lastError as Error)?.name === "TimeoutError";
  throw new Error(timedOut ? `${providerLabel()} did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds` : `Network error talking to ${providerLabel()}: ${(lastError as Error)?.message ?? "unknown"}`);
}

function withoutProviderFields(body: Record<string, unknown>, keepUsage: boolean): Record<string, unknown> {
  const { usage, ...rest } = body;
  const messages = Array.isArray(rest.messages) ? rest.messages.map((m: Record<string, unknown>) => {
    const { providerContent: _drop, ...plain } = m;
    return plain;
  }) : rest.messages;
  return { ...rest, messages, ...(keepUsage && usage ? { usage } : {}) };
}

async function postAnthropic(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  const request = toAnthropicRequest(body);
  const res = await fetchWithRetry(`${config.openrouter.baseUrl}/messages`, { method: "POST", headers: anthropicHeaders(config.openrouter.apiKey, request), body: JSON.stringify(request), signal });
  if (!res.ok) return res;
  const converted = fromAnthropicResponse(await res.json(), String(body.model));
  return new Response(JSON.stringify(converted), { status: 200, headers: { "Content-Type": "application/json" } });
}

export async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  if (!config.openrouter.apiKey) throw new Error(`No ${providerLabel()} API key is set. Add one in Settings.`);
  const provider = config.openrouter.provider;
  if (PROVIDERS[provider].wire === "anthropic") return postAnthropic(body, signal);
  const headers: Record<string, string> = { Authorization: `Bearer ${config.openrouter.apiKey}`, "Content-Type": "application/json" };
  if (provider === "openrouter") headers["X-Title"] = config.openrouter.appName;
  return fetchWithRetry(`${config.openrouter.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(withoutProviderFields(body, provider === "openrouter")),
    signal,
  });
}

async function chatJsonOnce(opts: {
  model: string;
  system: string;
  content: ContentPart[];
  schema?: { name: string; schema: Record<string, unknown> };
  maxTokens?: number;
  temperature?: number;
}): Promise<ChatJsonResult> {
  const base: Record<string, unknown> = {
    model: opts.model,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.content },
    ],
    max_tokens: opts.maxTokens ?? 6000,
    temperature: opts.temperature ?? 0.2,
    usage: { include: true },
  };

  let res: Response;
  if (opts.schema) {
    res = await post({
      ...base,
      response_format: { type: "json_schema", json_schema: { name: opts.schema.name, strict: true, schema: opts.schema.schema } },
    });
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      const detail = await res.text();
      if (!/response_format|json_schema|structured|schema|grammar/i.test(detail)) throw describeOpenRouterError(res.status, detail);
      console.warn(`[openrouter] structured output "${opts.schema.name}" rejected by the provider, falling back to plain JSON: ${detail.slice(0, 200)}`);
      res = await post(base);
    }
  } else {
    res = await post(base);
  }

  if (!res.ok) throw describeOpenRouterError(res.status, await res.text());
  const json = (await res.json()) as {
    model?: string;
    choices?: { message?: { content?: string | { type: string; text?: string }[] }; finish_reason?: string }[];
    usage?: Record<string, number>;
    error?: { message?: string };
  };
  if (json.error) throw new Error(`OpenRouter error: ${json.error.message}`);
  const choice = json.choices?.[0];
  const content = choice?.message?.content;
  const raw = typeof content === "string" ? content : (content ?? []).map((p) => p.text ?? "").join("");
  const usage = json.usage ?? null;
  if (!raw) throw Object.assign(new Error(`Empty response from model (finish_reason: ${choice?.finish_reason ?? "unknown"})`), { usage });
  try {
    return { data: extractJson(raw), raw, model: json.model ?? opts.model, usage };
  } catch (e) {
    throw Object.assign(e as Error, { usage });
  }
}

function sumUsage(a: Record<string, number> | null, b: Record<string, number> | null): Record<string, number> | null {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (typeof v === "number") out[k] = (out[k] ?? 0) + v;
  return out;
}

export async function chatJson(opts: Parameters<typeof chatJsonOnce>[0]): Promise<ChatJsonResult> {
  let spent: Record<string, number> | null = null;
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await chatJsonOnce(attempt === 1 ? opts : { ...opts, temperature: 0, content: [...opts.content, { type: "text", text: "Reply with the JSON object only, no other text." }] });
      return { ...result, usage: sumUsage(spent, result.usage) };
    } catch (e) {
      lastError = e as Error;
      if (!/^(Empty response|Model response did not contain JSON)/i.test(lastError.message) && !(e instanceof SyntaxError)) throw e;
      const used = (e as { usage?: Record<string, number> | null }).usage ?? null;
      spent = sumUsage(spent, used);
    }
  }
  throw lastError!;
}

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type AgentMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; providerContent?: unknown }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolSpec = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

export async function chatWithTools(opts: { model: string; messages: AgentMessage[]; tools: ToolSpec[]; maxTokens?: number; temperature?: number; signal?: AbortSignal }): Promise<{ message: { content: string | null; tool_calls?: ToolCall[]; providerContent?: unknown }; usage: Record<string, number> | null; finishReason: string | null }> {
  const res = await post({
    model: opts.model,
    messages: opts.messages,
    tools: opts.tools,
    tool_choice: "auto",
    max_tokens: opts.maxTokens ?? 4000,
    temperature: opts.temperature ?? 0.2,
    usage: { include: true },
  }, opts.signal);
  if (!res.ok) throw describeOpenRouterError(res.status, await res.text());
  const json = (await res.json()) as {
    choices?: { message?: { content?: string | { type: string; text?: string }[] | null; tool_calls?: ToolCall[]; providerContent?: unknown }; finish_reason?: string }[];
    usage?: Record<string, number>;
    error?: { message?: string };
  };
  if (json.error) throw new Error(`OpenRouter error: ${json.error.message}`);
  const choice = json.choices?.[0];
  const raw = choice?.message?.content;
  const content = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => p.text ?? "").join("") : null;
  const providerContent = choice?.message?.providerContent;
  return { message: { content, tool_calls: choice?.message?.tool_calls?.filter((t) => t?.function?.name), ...(providerContent ? { providerContent } : {}) }, usage: json.usage ?? null, finishReason: choice?.finish_reason ?? null };
}
