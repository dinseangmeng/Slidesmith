import { describe, expect, test } from "bun:test";
import { anthropicHeaders, estimateAnthropicCost, fromAnthropicResponse, toAnthropicRequest } from "../src/ai/anthropic.ts";
import { buildSvgInstructions } from "../src/ai/images.ts";
import { normalizeProviderImageModels, normalizeProviderModels } from "../src/ai/models.ts";
import { PROVIDERS, providerSupportsImages, publicProviders } from "../src/ai/providers.ts";
import { isPng, looksLikeSvg, rasterSize } from "../src/export/svgRaster.ts";
import { maskKey, normalizeSettingsPatch } from "../src/settings.ts";
import { sanitizeSvg, SvgError, viewBoxForAspect } from "../src/util/svg.ts";

describe("providers", () => {
  test("every provider has a base URL and default models, and only some paint images", () => {
    for (const p of publicProviders()) {
      expect(PROVIDERS[p.id].baseUrl).toStartWith("https://");
      expect(p.defaults.textModel).toBeTruthy();
    }
    expect(providerSupportsImages("openrouter")).toBe(true);
    expect(providerSupportsImages("anthropic")).toBe(false);
    expect(PROVIDERS.rayu.baseUrl).toBe("https://gateway.rayucode.com/v1");
    expect(PROVIDERS.anthropic.defaults.textModel).toBe("claude-opus-5-5");
  });

  test("model lists from Google, Claude and Rayu are normalized into one shape", () => {
    const google = normalizeProviderModels("google", { data: [{ id: "models/gemini-3.6-flash" }, { id: "models/text-embedding-004" }, { id: "models/imagen-4.0-generate-001" }] });
    expect(google.map((m) => m.id)).toEqual(["gemini-3.6-flash"]);
    const claude = normalizeProviderModels("anthropic", { data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_input_tokens: 1000000 }] });
    expect(claude[0]).toMatchObject({ id: "claude-opus-5-5", name: "Claude Opus 5.5", acceptsImages: true, contextLength: 1000000 });
    expect(normalizeProviderImageModels("google", { data: [{ id: "models/imagen-4.0-generate-001" }, { id: "models/gemini-3.6-flash" }] }).map((m) => m.id)).toEqual(["imagen-4.0-generate-001"]);
  });
});

describe("settings", () => {
  test("provider, per-provider keys and visual mode are validated", () => {
    const { patch, errors } = normalizeSettingsPatch({ aiProvider: "rayu", rayuApiKey: "  rayu_sk_abc  ", anthropicApiKey: null, visualMode: "svg", imageModel: "" });
    expect(errors).toEqual([]);
    expect(patch).toMatchObject({ aiProvider: "rayu", rayuApiKey: "rayu_sk_abc", anthropicApiKey: null, visualMode: "svg", imageModel: "" });
    expect(normalizeSettingsPatch({ aiProvider: "openai", visualMode: "video" }).errors).toHaveLength(2);
  });

  test("keys are masked with their provider prefix", () => {
    expect(maskKey("sk-ant-test-abcdefghijklmnop")).toBe("sk-ant-…mnop");
    expect(maskKey("rayu_sk_test_abcdefghijklmnop")).toBe("rayu_sk_…mnop");
  });
});

describe("Claude adapter", () => {
  const body = {
    model: "claude-opus-5-5",
    max_tokens: 4000,
    temperature: 0.2,
    messages: [
      { role: "system", content: "You write slides." },
      { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "assistant", content: "Checking", tool_calls: [{ id: "c1", type: "function", function: { name: "view", arguments: '{"slide":2}' } }, { id: "c2", type: "function", function: { name: "list", arguments: "" } }] },
      { role: "tool", tool_call_id: "c1", content: "ok" },
      { role: "tool", tool_call_id: "c2", content: "[]" },
    ],
    tools: [{ type: "function", function: { name: "view", description: "View a slide", parameters: { type: "object", properties: {} } } }],
    response_format: { type: "json_schema", json_schema: { name: "x", strict: true, schema: { type: "object", additionalProperties: false, properties: {} } } },
  };

  test("chat messages become a Messages API request", () => {
    const req = toAnthropicRequest(body);
    expect(req.system).toBe("You write slides.");
    expect(req.max_tokens).toBe(16000);
    expect(req).not.toHaveProperty("temperature");
    const messages = req.messages as { role: string; content: Record<string, unknown>[] }[];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[0]!.content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } });
    expect(messages[1]!.content[1]).toEqual({ type: "tool_use", id: "c1", name: "view", input: { slide: 2 } });
    expect(messages[1]!.content[2]).toMatchObject({ type: "tool_use", id: "c2", input: {} });
    expect(messages[2]!.content.map((b) => b.tool_use_id)).toEqual(["c1", "c2"]);
    expect(req.tools).toEqual([{ name: "view", description: "View a slide", input_schema: { type: "object", properties: {} } }]);
    expect(req.output_config).toEqual({ format: { type: "json_schema", schema: { type: "object", additionalProperties: false, properties: {} } } });
    expect(req.fallbacks).toBe("default");
    expect(anthropicHeaders("sk-ant-x", req)).toMatchObject({ "x-api-key": "sk-ant-x", "anthropic-version": "2026-10-21", "anthropic-beta": "server-side-fallback-2026-07-01" });
  });

  test("an assistant turn replays Claude's own blocks when it has them", () => {
    const blocks = [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "c9", name: "view", input: {} }];
    const req = toAnthropicRequest({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: null, providerContent: blocks }] });
    expect((req.messages as { content: unknown }[])[1]!.content).toEqual(blocks);
    expect(req).not.toHaveProperty("fallbacks");
  });

  test("a Messages API response becomes a chat completion with tool calls and a cost", () => {
    const out = fromAnthropicResponse(
      { model: "claude-opus-5-5", stop_reason: "tool_use", content: [{ type: "thinking" }, { type: "text", text: "Let me look." }, { type: "tool_use", id: "t1", name: "view", input: { slide: 1 } }], usage: { input_tokens: 1000, output_tokens: 500 } },
      "claude-opus-5-5",
    ) as { choices: { message: { content: string; tool_calls: { function: { arguments: string } }[]; providerContent: unknown[] }; finish_reason: string }[]; usage: Record<string, number> };
    expect(out.choices[0]!.message.content).toBe("Let me look.");
    expect(JSON.parse(out.choices[0]!.message.tool_calls[0]!.function.arguments)).toEqual({ slide: 1 });
    expect(out.choices[0]!.message.providerContent).toHaveLength(3);
    expect(out.choices[0]!.finish_reason).toBe("tool_calls");
    expect(out.usage).toEqual({ prompt_tokens: 1000, completion_tokens: 500, cost: estimateAnthropicCost("claude-opus-5-5", 1000, 500) });
    expect(estimateAnthropicCost("claude-opus-5-5", 1_000_000, 0)).toBe(4);
  });
});

describe("SVG visuals", () => {
  test("scripts, event handlers and external references are removed, internal ones kept", () => {
    const dirty = `Here you go:\n<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><defs><linearGradient id="g"/></defs><rect width="10" height="10" fill="url(#g)" onclick="x()"/><use href="#g"/><a href="javascript:alert(3)"><circle r="2"/></a><image href="https://evil.example/x.png"/><foreignObject><div>hi</div></foreignObject><rect style="fill:url(https://evil.example/a)"/></svg> done`;
    const clean = sanitizeSvg(dirty);
    expect(clean).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(clean).toEndWith("</svg>");
    for (const bad of ["<script", "onload", "onclick", "javascript:", "evil.example", "foreignObject"]) expect(clean).not.toContain(bad);
    expect(clean).toContain('fill="url(#g)"');
    expect(clean).toContain('<use href="#g"/>');
  });

  test("a reply without a drawing is refused", () => {
    expect(() => sanitizeSvg("Sorry, I can't draw that.")).toThrow(SvgError);
    expect(() => sanitizeSvg("<svg></svg>")).toThrow(SvgError);
  });

  test("the canvas follows the image slot's aspect ratio", () => {
    expect(viewBoxForAspect("16:9")).toEqual({ width: 1600, height: 900 });
    expect(viewBoxForAspect("3:4")).toEqual({ width: 1200, height: 1600 });
    expect(viewBoxForAspect(undefined)).toEqual({ width: 1600, height: 900 });
    expect(buildSvgInstructions({ aspect: "1:1", palette: ["#1A56DB"], kind: "picture" })).toContain('viewBox="0 0 1600 1600"');
    expect(buildSvgInstructions({ kind: "icon" })).toContain('viewBox="0 0 512 512"');
  });

  test("broken PowerPoint fallbacks are recognised and sized for rasterising", () => {
    expect(isPng(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]))).toBe(true);
    expect(looksLikeSvg(new TextEncoder().encode('<?xml version="1.0"?>\n<svg viewBox="0 0 4 3"/>'))).toBe(true);
    expect(rasterSize('<svg viewBox="0 0 400 300">')).toEqual({ width: 1600, height: 1200 });
  });
});
