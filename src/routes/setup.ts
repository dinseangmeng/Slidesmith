import { probeProvider } from "../ai/models.ts";
import { isProviderId, PROVIDERS, providerSupportsImages, publicProviders } from "../ai/providers.ts";
import { HttpError, json, readJsonBody, type RouteContext } from "../http.ts";
import { hit } from "../ops/ratelimit.ts";
import { API_KEY_FIELDS, envApiKeys, getSettings, publicSettings, setupFinished, updateSettings } from "../settings.ts";
import { addStarterStyle } from "../style/library.ts";
import { LOCAL_WORKSPACE_ID } from "../workspace/local.ts";

export function needsSetup(): boolean {
  return !setupFinished();
}

function limited(ip: string): Response | null {
  const result = hit(`setup:${ip}`, 30, 15 * 60_000);
  return result.ok ? null : json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429, { "Retry-After": String(result.retryAfterSeconds) });
}

function modelId(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : fallback;
}

export async function setupRoute({ req, parts, method: m, ip }: RouteContext): Promise<Response | null> {
  if (parts[1] !== "setup") return null;

  if (parts.length === 3 && parts[2] === "status" && m === "GET") {
    return json({ needsSetup: needsSetup(), providers: publicProviders(), envKeys: envApiKeys() });
  }

  if (!needsSetup()) return json({ error: "Slidesmith is already set up. Change the AI provider in Settings." }, 409);
  const blocked = limited(ip);
  if (blocked) return blocked;

  if (parts.length === 3 && parts[2] === "check-key" && m === "POST") {
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    if (!isProviderId(body.provider)) throw new HttpError(400, "Choose an AI provider");
    const typed = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const apiKey = typed || getSettings()[API_KEY_FIELDS[body.provider]] || "";
    if (!apiKey) throw new HttpError(400, "Paste an API key");
    try {
      const { textModels, imageModels } = await probeProvider(body.provider, apiKey);
      return json({ ok: true, textModels: textModels.map(({ id, name, acceptsImages }) => ({ id, name, acceptsImages })), imageModels: imageModels.map(({ id, name }) => ({ id, name })) });
    } catch (e) {
      return json({ ok: false, error: `${PROVIDERS[body.provider].label} did not accept this key: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  }

  if (parts.length === 2 && m === "POST") {
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    if (!isProviderId(body.provider)) throw new HttpError(400, "Choose an AI provider");
    const provider = body.provider;
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const defaults = PROVIDERS[provider].defaults;
    const imageModel = providerSupportsImages(provider) ? modelId(body.imageModel, defaults.imageModel ?? "") : "";
    const visualMode = body.visualMode === "image" && imageModel ? "image" : "svg";
    const { settings, errors } = updateSettings({
      aiProvider: provider,
      ...(apiKey ? { [API_KEY_FIELDS[provider]]: apiKey } : {}),
      supervisorModel: modelId(body.supervisorModel, defaults.supervisorModel),
      styleModel: modelId(body.styleModel, defaults.styleModel),
      textModel: modelId(body.textModel, defaults.textModel),
      imageModel,
      visualMode,
      setupDone: true,
    });
    await addStarterStyle(LOCAL_WORKSPACE_ID);
    return json({ settings: publicSettings(settings), errors }, 201);
  }

  return json({ error: "Not found" }, 404);
}
