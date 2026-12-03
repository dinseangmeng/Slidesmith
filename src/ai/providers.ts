export const PROVIDER_IDS = ["openrouter", "google", "anthropic", "rayu"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type ProviderDefaults = { supervisorModel: string; styleModel: string; textModel: string; imageModel: string | null };

export type ProviderInfo = {
  id: ProviderId;
  label: string;
  baseUrl: string;
  keyUrl: string;
  keyPrefixHint: string;
  wire: "openai" | "anthropic";
  imageEndpoint: "openrouter" | "openai" | null;
  defaults: ProviderDefaults;
};

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    keyUrl: "https://openrouter.ai/settings/keys",
    keyPrefixHint: "sk-or-…",
    wire: "openai",
    imageEndpoint: "openrouter",
    defaults: { supervisorModel: "deepseek/deepseek-v4.1-flash", styleModel: "deepseek/deepseek-v4.1-flash", textModel: "google/gemini-3.6-flash", imageModel: "google/gemini-2.5-flash-image" },
  },
  google: {
    id: "google",
    label: "Google Gemini",
    baseUrl: process.env.GOOGLE_AI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta/openai",
    keyUrl: "https://aistudio.google.com/apikey",
    keyPrefixHint: "AIza…",
    wire: "openai",
    imageEndpoint: "openai",
    defaults: { supervisorModel: "gemini-3.6-flash", styleModel: "gemini-3.6-flash", textModel: "gemini-3.6-flash", imageModel: "imagen-4.0-generate-001" },
  },
  anthropic: {
    id: "anthropic",
    label: "Claude (Anthropic)",
    baseUrl: process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com/v1",
    keyUrl: "https://platform.claude.com/settings/keys",
    keyPrefixHint: "sk-ant-…",
    wire: "anthropic",
    imageEndpoint: null,
    defaults: { supervisorModel: "claude-opus-5-5", styleModel: "claude-opus-5-5", textModel: "claude-opus-5-5", imageModel: null },
  },
  rayu: {
    id: "rayu",
    label: "Rayu",
    baseUrl: process.env.RAYU_BASE_URL ?? "https://gateway.rayucode.com/v1",
    keyUrl: "https://rayucode.com",
    keyPrefixHint: "rayu_sk_…",
    wire: "openai",
    imageEndpoint: "openai",
    defaults: { supervisorModel: "deepseek-v3", styleModel: "deepseek-v3", textModel: "deepseek-v3", imageModel: null },
  },
};

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);
}

export function providerSupportsImages(id: ProviderId): boolean {
  return PROVIDERS[id].imageEndpoint !== null;
}

export function publicProviders() {
  return PROVIDER_IDS.map((id) => {
    const p = PROVIDERS[id];
    return { id, label: p.label, keyUrl: p.keyUrl, keyPrefixHint: p.keyPrefixHint, supportsImages: providerSupportsImages(id), defaults: p.defaults };
  });
}
