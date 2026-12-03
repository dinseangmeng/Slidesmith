import type { IngestedFile, StyleMeta, StyleProfile } from "@server/types.ts";

export type StyleRecord = { meta: StyleMeta; profile: StyleProfile | null; ingest: IngestedFile[] | null; running: boolean; imageRefs: string[] };

export type ProviderId = "openrouter" | "google" | "anthropic" | "rayu";
export type VisualMode = "image" | "svg";

export type ProviderInfo = {
  id: ProviderId;
  label: string;
  keyUrl: string;
  keyPrefixHint: string;
  supportsImages: boolean;
  defaults: { supervisorModel: string; styleModel: string; textModel: string; imageModel: string | null };
};

export type KeyCheck = { ok: boolean; error?: string; textModels: { id: string; name: string; acceptsImages: boolean }[]; imageModels: { id: string; name: string }[] };

export type PublicSettings = {
  aiProvider: ProviderId;
  openrouterApiKey: string | null;
  googleApiKey: string | null;
  anthropicApiKey: string | null;
  rayuApiKey: string | null;
  visualMode: VisualMode;
  supportsImages: boolean;
  hasApiKey: boolean;
  supervisorModel: string;
  useSupervisor: boolean;
  supervisorMaxSteps: number;
  styleModel: string;
  textModel: string;
  imageModel: string;
  imageConcurrency: number;
  useExemplarsAsImageReferences: boolean;
};

export type TextModel = { id: string; name: string; acceptsImages: boolean; contextLength: number | null; pricing: Record<string, string> };
export type ImageModel = { id: string; name: string; description: string; acceptsImages: boolean; supportedParameters: Record<string, unknown> };

export const unauthorizedListeners = new Set<() => void>();

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await fetch(`/api${path}`, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (res.status === 401 && !path.startsWith("/auth/")) for (const listener of unauthorizedListeners) listener();
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string, body?: unknown) => request<T>("DELETE", path, body),
};

export const styleFileUrl = (id: string, rel: string) => `/api/styles/${encodeURIComponent(id)}/files/${rel.split("/").map(encodeURIComponent).join("/")}`;
export const deckFileUrl = (id: string, rel: string) => `/api/decks/${encodeURIComponent(id)}/files/${rel.split("/").map(encodeURIComponent).join("/")}`;
