export const ANTHROPIC_VERSION = "2026-10-21";
export const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";

const MIN_MAX_TOKENS = 16000;

const PRICES_PER_MILLION: Record<string, { input: number; output: number }> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

const MODELS_WITH_DEFAULT_FALLBACKS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

type OpenAiPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type OpenAiToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type OpenAiMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | OpenAiPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAiToolCall[]; providerContent?: unknown }
  | { role: "tool"; tool_call_id: string; content: string };

type AnthropicBlock = Record<string, unknown>;
type AnthropicMessage = { role: "user" | "assistant"; content: AnthropicBlock[] };

function imageBlock(url: string): AnthropicBlock {
  const m = url.match(/^data:([^;,]+);base64,(.*)$/s);
  if (m) return { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
  return { type: "image", source: { type: "url", url } };
}

function userBlocks(content: string | OpenAiPart[]): AnthropicBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content.map((part) => (part.type === "text" ? { type: "text", text: part.text } : imageBlock(part.image_url.url))).filter((b) => b.type !== "text" || b.text);
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function assistantBlocks(message: Extract<OpenAiMessage, { role: "assistant" }>): AnthropicBlock[] {
  if (Array.isArray(message.providerContent)) return message.providerContent as AnthropicBlock[];
  const blocks: AnthropicBlock[] = [];
  if (message.content) blocks.push({ type: "text", text: message.content });
  for (const call of message.tool_calls ?? []) blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: parseArguments(call.function.arguments) });
  return blocks;
}

function pushMerged(into: AnthropicMessage[], role: "user" | "assistant", blocks: AnthropicBlock[]) {
  if (!blocks.length) return;
  const last = into[into.length - 1];
  if (last && last.role === role) last.content.push(...blocks);
  else into.push({ role, content: [...blocks] });
}

export function toAnthropicRequest(body: Record<string, unknown>): Record<string, unknown> {
  const messages = (body.messages ?? []) as OpenAiMessage[];
  const system: string[] = [];
  const converted: AnthropicMessage[] = [];
  for (const message of messages) {
    if (message.role === "system") system.push(message.content);
    else if (message.role === "user") pushMerged(converted, "user", userBlocks(message.content));
    else if (message.role === "assistant") pushMerged(converted, "assistant", assistantBlocks(message));
    else pushMerged(converted, "user", [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content }]);
  }
  const model = String(body.model);
  const request: Record<string, unknown> = {
    model,
    max_tokens: Math.max(MIN_MAX_TOKENS, Number(body.max_tokens ?? 0) || 0),
    messages: converted,
  };
  if (system.length) request.system = system.join("\n\n");
  const tools = body.tools as { function: { name: string; description: string; parameters: Record<string, unknown> } }[] | undefined;
  if (tools?.length) request.tools = tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
  const format = body.response_format as { type?: string; json_schema?: { schema?: Record<string, unknown> } } | undefined;
  if (format?.type === "json_schema" && format.json_schema?.schema) request.output_config = { format: { type: "json_schema", schema: format.json_schema.schema } };
  if (MODELS_WITH_DEFAULT_FALLBACKS.has(model)) request.fallbacks = "default";
  return request;
}

export function anthropicHeaders(apiKey: string, request: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION, "Content-Type": "application/json" };
  if (request.fallbacks) headers["anthropic-beta"] = ANTHROPIC_FALLBACK_BETA;
  return headers;
}

type AnthropicResponse = {
  model?: string;
  content?: { type: string; text?: string; id?: string; name?: string; input?: unknown }[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
};

export function estimateAnthropicCost(model: string, inputTokens: number, outputTokens: number): number {
  const price = PRICES_PER_MILLION[model];
  if (!price) return 0;
  return Math.round(((inputTokens * price.input + outputTokens * price.output) / 1e6) * 1e6) / 1e6;
}

export function fromAnthropicResponse(json: AnthropicResponse, requestedModel: string): Record<string, unknown> {
  const blocks = json.content ?? [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const toolCalls: OpenAiToolCall[] = blocks
    .filter((b) => b.type === "tool_use" && b.name)
    .map((b) => ({ id: b.id ?? crypto.randomUUID(), type: "function", function: { name: b.name!, arguments: JSON.stringify(b.input ?? {}) } }));
  const input = (json.usage?.input_tokens ?? 0) + (json.usage?.cache_read_input_tokens ?? 0) + (json.usage?.cache_creation_input_tokens ?? 0);
  const output = json.usage?.output_tokens ?? 0;
  const model = json.model ?? requestedModel;
  const finish = json.stop_reason === "tool_use" ? "tool_calls" : json.stop_reason === "max_tokens" ? "length" : json.stop_reason === "refusal" ? "refusal" : "stop";
  return {
    model,
    choices: [{ message: { content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), providerContent: blocks }, finish_reason: finish }],
    usage: { prompt_tokens: input, completion_tokens: output, cost: estimateAnthropicCost(model, input, output) },
  };
}
