import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isProviderId, PROVIDER_IDS, PROVIDERS, providerSupportsImages, type ProviderId } from "./ai/providers.ts";

export const VISUAL_MODES = ["image", "svg"] as const;
export type VisualMode = (typeof VISUAL_MODES)[number];

export const API_KEY_FIELDS = { openrouter: "openrouterApiKey", google: "googleApiKey", anthropic: "anthropicApiKey", rayu: "rayuApiKey" } as const satisfies Record<ProviderId, string>;
type ApiKeyField = (typeof API_KEY_FIELDS)[ProviderId];

export type Settings = {
  aiProvider: ProviderId;
  openrouterApiKey: string | null;
  googleApiKey: string | null;
  anthropicApiKey: string | null;
  rayuApiKey: string | null;
  visualMode: VisualMode;
  setupDone: boolean;
  supervisorModel: string;
  useSupervisor: boolean;
  supervisorMaxSteps: number;
  supervisorAutoContinue: boolean;
  styleModel: string;
  textModel: string;
  imageModel: string;
  imageConcurrency: number;
  useExemplarsAsImageReferences: boolean;
};

export type PublicSettings = Omit<Settings, ApiKeyField> & { [K in ApiKeyField]: string | null } & { hasApiKey: boolean; supportsImages: boolean };

export function activeApiKey(settings: Settings = getSettings()): string | null {
  return settings[API_KEY_FIELDS[settings.aiProvider]];
}

const settingsPath = join(resolve(process.env.DATA_DIR ?? "./data"), "settings.json");

let cached: { mtimeMs: number; stored: Partial<Settings> } | null = null;

function envProvider(): ProviderId {
  const fromEnv = process.env.AI_PROVIDER?.trim().toLowerCase();
  return isProviderId(fromEnv) ? fromEnv : "openrouter";
}

function envDefaults(provider: ProviderId): Settings {
  const models = PROVIDERS[provider].defaults;
  const sameAsEnv = provider === envProvider();
  const envModel = (name: string) => (sameAsEnv ? process.env[name]?.trim() : undefined);
  return {
    aiProvider: provider,
    openrouterApiKey: process.env.OPENROUTER_API_KEY?.trim() || null,
    googleApiKey: process.env.GOOGLE_API_KEY?.trim() || null,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
    rayuApiKey: process.env.RAYU_API_KEY?.trim() || null,
    visualMode: process.env.VISUAL_MODE === "svg" || !models.imageModel ? "svg" : "image",
    setupDone: false,
    supervisorModel: envModel("SUPERVISOR_MODEL") || models.supervisorModel,
    useSupervisor: process.env.USE_SUPERVISOR !== "false",
    supervisorMaxSteps: Math.min(60, Math.max(4, Number(process.env.SUPERVISOR_MAX_STEPS ?? 30) || 30)),
    supervisorAutoContinue: process.env.SUPERVISOR_AUTO_CONTINUE === "true",
    styleModel: envModel("STYLE_MODEL") || models.styleModel,
    textModel: envModel("TEXT_MODEL") || models.textModel,
    imageModel: envModel("IMAGE_MODEL") || models.imageModel || "",
    imageConcurrency: clampConcurrency(Number(process.env.IMAGE_CONCURRENCY ?? 3)),
    useExemplarsAsImageReferences: false,
  };
}

function clampConcurrency(value: unknown): number {
  const x = typeof value === "number" ? value : Number(value);
  return Number.isFinite(x) ? Math.min(8, Math.max(1, Math.round(x))) : 3;
}

function readStored(): Partial<Settings> {
  if (!existsSync(settingsPath)) {
    cached = null;
    return {};
  }
  const mtimeMs = statSync(settingsPath).mtimeMs;
  if (cached && cached.mtimeMs === mtimeMs) return cached.stored;
  let stored: Partial<Settings> = {};
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Partial<Settings>;
  } catch {
    stored = {};
  }
  cached = { mtimeMs, stored };
  return stored;
}

export function normalizeSettingsPatch(raw: unknown): { patch: Partial<Settings>; errors: string[] } {
  const errors: string[] = [];
  const patch: Partial<Settings> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { patch, errors: ["settings must be an object"] };
  const r = raw as Record<string, unknown>;
  if ("aiProvider" in r) {
    if (isProviderId(r.aiProvider)) patch.aiProvider = r.aiProvider;
    else errors.push(`aiProvider must be one of ${PROVIDER_IDS.join(", ")}`);
  }
  for (const field of Object.values(API_KEY_FIELDS)) {
    if (!(field in r)) continue;
    const v = r[field];
    if (v === null) patch[field] = null;
    else if (typeof v === "string" && v.trim()) patch[field] = v.trim();
  }
  if ("visualMode" in r) {
    if ((VISUAL_MODES as readonly unknown[]).includes(r.visualMode)) patch.visualMode = r.visualMode as VisualMode;
    else errors.push("visualMode must be image or svg");
  }
  if ("setupDone" in r && typeof r.setupDone === "boolean") patch.setupDone = r.setupDone;
  if ("imageModel" in r && r.imageModel === "") patch.imageModel = "";
  for (const key of ["supervisorModel", "styleModel", "textModel", "imageModel"] as const) {
    if (key === "imageModel" && r.imageModel === "") continue;
    if (!(key in r)) continue;
    const v = r[key];
    if (typeof v === "string" && v.trim()) patch[key] = v.trim();
    else errors.push(`${key} must be a non-empty model id`);
  }
  if ("imageConcurrency" in r) patch.imageConcurrency = clampConcurrency(r.imageConcurrency);
  if ("supervisorMaxSteps" in r) patch.supervisorMaxSteps = Math.min(60, Math.max(4, Math.round(Number(r.supervisorMaxSteps) || 30)));
  if ("supervisorAutoContinue" in r) {
    if (typeof r.supervisorAutoContinue === "boolean") patch.supervisorAutoContinue = r.supervisorAutoContinue;
    else errors.push("supervisorAutoContinue must be a boolean");
  }
  if ("useSupervisor" in r) {
    if (typeof r.useSupervisor === "boolean") patch.useSupervisor = r.useSupervisor;
    else errors.push("useSupervisor must be a boolean");
  }
  if ("useExemplarsAsImageReferences" in r) {
    if (typeof r.useExemplarsAsImageReferences === "boolean") patch.useExemplarsAsImageReferences = r.useExemplarsAsImageReferences;
    else errors.push("useExemplarsAsImageReferences must be a boolean");
  }
  return { patch, errors };
}

export function setupFinished(): boolean {
  const stored = readStored();
  return stored.setupDone === true || Object.values(API_KEY_FIELDS).some((field) => typeof stored[field] === "string" && Boolean(stored[field]));
}

export function envApiKeys(): Record<ProviderId, boolean> {
  const defaults = envDefaults(envProvider());
  return Object.fromEntries(PROVIDER_IDS.map((id) => [id, Boolean(defaults[API_KEY_FIELDS[id]])])) as Record<ProviderId, boolean>;
}

export function getSettings(): Settings {
  const { patch } = normalizeSettingsPatch(readStored());
  const merged = { ...envDefaults(patch.aiProvider ?? envProvider()), ...patch };
  if (!providerSupportsImages(merged.aiProvider) || !merged.imageModel) merged.visualMode = "svg";
  return merged;
}

export function maskKey(key: string | null): string | null {
  if (!key) return null;
  if (key.length <= 10) return "…" + key.slice(-2);
  const prefix = key.startsWith("sk-or-") ? "sk-or-" : key.startsWith("sk-ant-") ? "sk-ant-" : key.startsWith("rayu_sk_") ? "rayu_sk_" : key.slice(0, 3);
  return `${prefix}…${key.slice(-4)}`;
}

export function publicSettings(settings = getSettings()): PublicSettings {
  return {
    ...settings,
    openrouterApiKey: maskKey(settings.openrouterApiKey),
    googleApiKey: maskKey(settings.googleApiKey),
    anthropicApiKey: maskKey(settings.anthropicApiKey),
    rayuApiKey: maskKey(settings.rayuApiKey),
    hasApiKey: Boolean(activeApiKey(settings)),
    supportsImages: providerSupportsImages(settings.aiProvider),
  };
}



export function updateSettings(raw: unknown): { settings: Settings; errors: string[] } {
  const { patch, errors } = normalizeSettingsPatch(raw);
  const stored = readStored();
  const switching = patch.aiProvider && patch.aiProvider !== (stored.aiProvider ?? envProvider());
  const next: Partial<Settings> = { ...stored, ...patch };
  if (switching) {
    for (const key of ["supervisorModel", "styleModel", "textModel", "imageModel"] as const) if (!(key in patch)) delete next[key];
  }
  mkdirSync(dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  renameSync(tmp, settingsPath);
  cached = null;
  return { settings: getSettings(), errors };
}
