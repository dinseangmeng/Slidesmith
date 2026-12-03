import { isAdminUser } from "../auth/users.ts";
import { listImageModels, listTextModels, probeProvider } from "../ai/models.ts";
import { fetchCredits } from "../ai/openrouter.ts";
import { isProviderId, PROVIDERS, publicProviders } from "../ai/providers.ts";
import { fail, json, readJsonBody, type AuthedContext } from "../http.ts";
import { API_KEY_FIELDS, getSettings, publicSettings, updateSettings, withoutApiKeys } from "../settings.ts";

export async function settingsRoute({ req, parts, method: m, identity }: AuthedContext): Promise<Response | null> {
  if (parts[1] === "settings" && parts.length === 2) {
    if (m === "GET") {
      const settings = publicSettings();
      return json(isAdminUser(identity.user) ? settings : withoutApiKeys(settings));
    }
    if (m === "PUT") {
      if (!isAdminUser(identity.user)) return fail("Only an administrator can change settings", 403);
      const { settings, errors } = updateSettings(await readJsonBody(req, {}));
      return json({ ...publicSettings(settings), errors });
    }
    return fail("Method not allowed", 405);
  }
  if (parts[1] === "providers" && parts.length === 2 && m === "GET") return json(publicProviders());
  if (parts[1] === "settings" && parts[2] === "check-key" && parts.length === 3 && m === "POST") {
    if (!isAdminUser(identity.user)) return fail("Only an administrator can change settings", 403);
    const body = await readJsonBody<Record<string, unknown>>(req, {});
    if (!isProviderId(body.provider)) return fail("Choose an AI provider");
    const typed = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const apiKey = typed || getSettings()[API_KEY_FIELDS[body.provider]] || "";
    if (!apiKey) return fail("Paste an API key");
    try {
      const { textModels, imageModels } = await probeProvider(body.provider, apiKey);
      return json({ ok: true, textModels: textModels.map(({ id, name, acceptsImages }) => ({ id, name, acceptsImages })), imageModels: imageModels.map(({ id, name }) => ({ id, name })) });
    } catch (e) {
      return json({ ok: false, error: `${PROVIDERS[body.provider].label} did not accept this key: ${(e as Error).message.slice(0, 200)}` }, 400);
    }
  }
  if (parts[1] === "credits" && m === "GET") {
    if (!isAdminUser(identity.user)) return json(null);
    try {
      return json(await fetchCredits());
    } catch {
      return json(null);
    }
  }
  if (parts[1] === "models" && m === "GET") {
    if (parts[2] !== "text" && parts[2] !== "image") return fail("Not found", 404);
    const provider = PROVIDERS[getSettings().aiProvider];
    if (provider.id !== "openrouter" && !getSettings()[API_KEY_FIELDS[provider.id]]) return fail(`Add a ${provider.label} API key to load the model list.`, 400);
    try {
      return json(parts[2] === "text" ? await listTextModels() : await listImageModels());
    } catch (e) {
      return fail(`Could not load ${provider.label} models: ${(e as Error).message.slice(0, 200)}`, 502);
    }
  }
  return null;
}
