import { STYLE_PRESETS } from "../style/presets.ts";
import { importPreset } from "../style/library.ts";
import { chosenModel } from "../auth/users.ts";
import { config } from "../config.ts";
import { beginTracked, type TrackedHandle } from "../jobs/tracked.ts";
import { collectUploads, fail, fileResponse, HttpError, json, readJsonBody, type AuthedContext } from "../http.ts";
import { registerStyle, styleIdsFor, styleInWorkspace, unregisterStyle } from "../workspace/access.ts";
import {
  addStyleImageRef,
  addStyleMedia,
  createStyle,
  deleteStyle,
  deleteStyleImageRef,
  getStyle,
  isRunning,
  listStyleImageRefs,
  listStyles,
  processStyle,
  resolveStyleFile,
  saveProfile,
  type Upload,
} from "../store.ts";

export function aiEnabled(flag: unknown): boolean {
  if (flag === "false" || flag === false) return false;
  return Boolean(config.openrouter.apiKey);
}

function firstUpload(form: FormData): { name: string; data: Blob } | null {
  return collectUploads(form, ["file", "files"])[0] ?? null;
}

export async function stylesRoute({ req, parts, method: m, identity }: AuthedContext): Promise<Response | null> {
  const trackAnalysis = (workspaceId: string): Promise<TrackedHandle> => beginTracked({ workspaceId, userId: identity.user.id, deckId: null, type: "style" });
  const analyzeInBackground = (handle: TrackedHandle, id: string, opts: { ai: boolean; model?: string; reingest?: boolean }) =>
    handle.runInBackground(
      () => processStyle(id, opts),
      (meta) => (meta.status === "failed" ? { error: meta.error ?? "Style analysis failed", aiCost: meta.analysisCost ?? 0 } : { aiCost: meta.analysisCost ?? 0 }),
    );
  if (parts[1] !== "styles") return null;
  const id = parts[2];

  const workspaceId = identity.workspace.id;

  if (id === "library") {
    if (parts.length === 3 && m === "GET") return json(STYLE_PRESETS.map(({ id: presetId, name, description, profile }) => ({ id: presetId, name, description, profile })));
    if (parts.length === 4 && m === "POST") {
      const meta = await importPreset(workspaceId, identity.user.id, parts[3]!);
      return meta ? json(meta, 201) : fail("Style not found", 404);
    }
    return fail("Not found", 404);
  }

  if (!id && m === "GET") {
    const owned = await styleIdsFor(workspaceId);
    return json((await listStyles()).filter((style) => owned.has(style.id)));
  }

  if (!id && m === "POST") {
    const form = await req.formData();
    const name = String(form.get("name") ?? "").trim();
    if (!name) return fail("name is required");
    const uploads: Upload[] = [];
    uploads.push(...collectUploads(form));
    const ai = aiEnabled(form.get("ai"));
    const job = ai ? await trackAnalysis(workspaceId) : null;
    const meta = await createStyle(name, uploads).catch((e: Error) => e);
    if (meta instanceof Error) {
      await job?.cancel(meta.message);
      return fail(meta.message);
    }
    await registerStyle({ id: meta.id, workspaceId, userId: identity.user.id, name: meta.name });
    const model = chosenModel(identity, String(form.get("model") ?? ""));
    if (job) analyzeInBackground(job, meta.id, { ai, model });
    else processStyle(meta.id, { ai, model });
    return json(meta, 202);
  }

  if (!id) return fail("Not found", 404);
  if (!(await styleInWorkspace(workspaceId, id))) return fail("Style not found", 404);

  if (parts.length === 3 && m === "GET") {
    const rec = await getStyle(id);
    return rec ? json({ ...rec, running: isRunning(id), imageRefs: await listStyleImageRefs(id) }) : fail("Style not found", 404);
  }

  if (parts.length === 3 && m === "DELETE") {
    await deleteStyle(id);
    await unregisterStyle(id);
    return json({ ok: true });
  }

  if (parts[3] === "profile" && m === "PUT") {
    return json(await saveProfile(id, await readJsonBody(req, {})));
  }

  if (parts[3] === "analyze" && m === "POST") {
    const rec = await getStyle(id);
    if (!rec) return fail("Style not found", 404);
    if (rec.meta.preset) return fail("Library styles have no reference files to analyze. Create a new style from your template instead.", 400);
    const body = await readJsonBody<{ model?: string; reingest?: boolean; ai?: boolean }>(req, {});
    const ai = aiEnabled(body.ai);
    if (isRunning(id)) throw new HttpError(409, "This style is already being processed");
    if (ai) analyzeInBackground(await trackAnalysis(workspaceId), id, { ai, model: chosenModel(identity, body.model), reingest: body.reingest });
    else processStyle(id, { ai, model: chosenModel(identity, body.model), reingest: body.reingest });
    return json({ ...rec.meta, status: "processing", ai }, 202);
  }

  if (parts[3] === "media" && parts.length === 4 && m === "POST") {
    const upload = firstUpload(await req.formData());
    if (!upload) return fail("file is required");
    return json({ file: await addStyleMedia(id, upload) });
  }

  if (parts[3] === "image-refs" && parts.length === 4 && m === "GET") return json(await listStyleImageRefs(id));

  if (parts[3] === "image-refs" && parts.length === 4 && m === "POST") {
    const upload = firstUpload(await req.formData());
    if (!upload) return fail("file is required");
    await addStyleImageRef(id, upload);
    return json(await listStyleImageRefs(id));
  }

  if (parts[3] === "image-refs" && parts.length === 5 && m === "DELETE") {
    await deleteStyleImageRef(id, parts[4]!);
    return json(await listStyleImageRefs(id));
  }

  if (parts[3] === "files" && m === "GET") {
    const path = resolveStyleFile(id, parts.slice(4).join("/"));
    if (!path) return fail("Not found", 404);
    const file = Bun.file(path);
    if (!(await file.exists())) return fail("Not found", 404);
    return fileResponse(file);
  }

  return fail("Not found", 404);
}
