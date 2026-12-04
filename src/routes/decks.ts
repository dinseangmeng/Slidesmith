import { runTracked } from "../jobs/tracked.ts";
import { requestedModel } from "../workspace/local.ts";
import { LAYOUT_IDS, type LayoutId } from "../types.ts";
import { join } from "node:path";
import { CORS, collectUploads, fail, fileResponse, HttpError, json, readJsonBody, type AppContext } from "../http.ts";
import { agentModeForDeckComments } from "../jobs/handlers.ts";
import { activeJobType, enqueueJob, latestJobForDeck, requestCancel, requireIdleDeck, type InlineJobType, type JobType } from "../jobs/queue.ts";
import { workerAlive } from "../jobs/heartbeat.ts";
import { deckIdsFor, deckInWorkspace, registerDeck, styleInWorkspace, syncDeckRecord, unregisterDeck } from "../workspace/access.ts";
import { config } from "../config.ts";
import { applySlideComments, changeSlideLayout, regenerateSlide } from "../deck/generate.ts";
import { saveAttachment, saveDeckImage, selectCardImage, selectSlideImage, uploadSlideImage } from "../deck/images.ts";
import {
  createDeck,
  deleteDeck,
  deckDir,
  getDeck,
  listDecks,
  resolveDeckFile,
  addDeckSources,
  removeDeckSource,
  restyleDeck,
  seedStarterSlide,
  saveDeck,
  type DeckUpload,
} from "../deck/store.ts";
import { exportDeck } from "../export/index.ts";
import { planDeck } from "../deck/plan.ts";
import { clearConversation, loadConversation, supervisorApplySlideComments, supervisorSlideInstruction } from "../agent/supervisor.ts";
import { getSettings } from "../settings.ts";

function sse(req: Request, id: string, initial: unknown): Response {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      send("hello", initial);
      const seen = { deckStamp: 0, agentStamp: 0, agentCount: -1, jobKey: "", progressKey: "", workerAlive: null as boolean | null };
      let polling = false;
      const poll = async () => {
        if (polling) return;
        polling = true;
        try {
          const stamp = Bun.file(join(deckDir(id), "deck.json")).lastModified;
          if (seen.deckStamp && stamp !== seen.deckStamp) send("deck", { type: "deck", updatedAt: new Date(stamp).toISOString() });
          seen.deckStamp = stamp;

          const job = await latestJobForDeck(id);
          const jobKey = job ? `${job.id}:${job.status}` : "";
          if (jobKey !== seen.jobKey) {
            if (seen.jobKey) send("status", { type: "status", job: job ? { id: job.id, type: job.type, status: job.status, error: job.error } : null });
            seen.jobKey = jobKey;
          }
          if (job?.progress) {
            const progressKey = `${job.id}:${job.progress.stage}:${job.progress.done}/${job.progress.total}`;
            if (progressKey !== seen.progressKey && (job.status === "running" || job.status === "queued")) send("progress", { type: "progress", ...job.progress });
            seen.progressKey = progressKey;
          }
          const pending = job?.status === "queued" || job?.status === "running";
          const alive = pending ? await workerAlive() : true;
          if (alive !== seen.workerAlive) {
            seen.workerAlive = alive;
            send("worker", { type: "worker", alive });
          }

          const agentStamp = Bun.file(join(deckDir(id), "agent.json")).lastModified;
          if (agentStamp !== seen.agentStamp) {
            seen.agentStamp = agentStamp;
            const transcript = (await loadConversation(id)).transcript;
            if (seen.agentCount >= 0) for (const entry of transcript.slice(seen.agentCount)) send("agent", { type: "agent", entry });
            seen.agentCount = transcript.length;
          }
        } catch {
        } finally {
          polling = false;
        }
      };
      const timer = setInterval(poll, 1000);
      const ping = setInterval(() => send("ping", { t: Date.now() }), 20_000);
      poll();
      cleanup = () => {
        clearInterval(timer);
        clearInterval(ping);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: { ...CORS, "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}

function requireAi() {
  if (!config.openrouter.apiKey) throw new HttpError(400, "No AI provider key is set. Add one in Settings.");
}

function asLayout(v: unknown): LayoutId {
  if (typeof v === "string" && (LAYOUT_IDS as readonly string[]).includes(v)) return v as LayoutId;
  throw new HttpError(400, `layout must be one of ${LAYOUT_IDS.join(", ")}`);
}

export async function decksRoute({ req, parts, method: m, identity }: AppContext): Promise<Response | null> {
  if (parts[1] !== "decks") return null;
  const id = parts[2];
  const workspaceId = identity.workspace.id;
  const queue = async (deckId: string, type: JobType, payload: Record<string, unknown> = {}) =>
    enqueueJob({ workspaceId, userId: identity.user.id, deckId, type, payload });
  const tracked = <T>(deckId: string | null, type: InlineJobType, fn: () => Promise<T>) => runTracked({ workspaceId, userId: identity.user.id, deckId, type }, fn);
  const requireStyle = async (styleId: string | undefined) => {
    if (!styleId || !(await styleInWorkspace(workspaceId, styleId))) throw new HttpError(404, "Style not found");
  };

  if (!id && m === "GET") {
    const owned = await deckIdsFor(workspaceId);
    const decks = (await listDecks()).filter((d) => owned.has(d.id));
    const jobs = await Promise.all(decks.map((d) => activeJobType(d.id)));
    const alive = await workerAlive();
    return json(decks.map((d, i) => ({ ...d, running: jobs[i], workerAlive: alive })));
  }

  if (id === "plan" && parts.length === 3 && m === "POST") {
    const form = await req.formData();
    const field = (k: string) => {
      const v = form.get(k);
      return typeof v === "string" ? v : undefined;
    };
    const uploads: { name: string; data: Blob }[] = [];
    uploads.push(...collectUploads(form));
    await requireStyle(field("styleId"));
    const result = await tracked(null, "plan", () => planDeck({
      styleId: field("styleId") ?? "",
      prompt: field("prompt") ?? "",
      title: field("title"),
      text: field("text"),
      uploads,
    })).catch((e: Error) => {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e.message);
    });
    if (result.plan.slideCount > config.maxSlidesPerDeck) {
      result.plan.slideCount = config.maxSlidesPerDeck;
      result.plan.outlinePreview = result.plan.outlinePreview.slice(0, config.maxSlidesPerDeck);
    }
    return json(result);
  }

  if (!id && m === "POST") {
    const form = await req.formData();
    const field = (k: string) => {
      const v = form.get(k);
      return typeof v === "string" ? v : undefined;
    };
    const uploads: DeckUpload[] = [];
    uploads.push(...collectUploads(form));
    await requireStyle(field("styleId"));
    if (Number(field("slideCount") ?? 0) > config.maxSlidesPerDeck) throw new HttpError(400, `Decks can have up to ${config.maxSlidesPerDeck} slides`, { code: "slide_limit" });
    const deck = await createDeck(
      {
        title: field("title") ?? "",
        styleId: field("styleId") ?? "",
        language: field("language"),
        aspect: field("aspect"),
        slideCount: field("slideCount"),
        audience: field("audience"),
        goal: field("goal"),
        instructions: field("instructions"),
        text: field("text"),
      },
      uploads,
    ).catch((e: Error) => {
      throw new HttpError(400, e.message);
    });
    await registerDeck({ id: deck.id, workspaceId, userId: identity.user.id, title: deck.title, styleId: deck.styleId });
    if (field("quick") === "true") return json({ ...(await seedStarterSlide(deck.id)), running: null }, 201);
    const outline = field("outline") !== "false" && Boolean(config.openrouter.apiKey);
    if (outline) await queue(deck.id, "outline", { model: requestedModel(field("model")) });
    return json({ ...deck, running: outline ? "outline" : null }, 202);
  }

  if (!id) return fail("Not found", 404);
  if (!(await deckInWorkspace(workspaceId, id))) return fail("Deck not found", 404);
  const deck = await getDeck(id);
  if (!deck) return fail("Deck not found", 404);

  if (parts.length === 3) {
    if (m === "GET") return json({ ...deck, running: await activeJobType(id), workerAlive: await workerAlive() });
    if (m === "PUT") {
      const { deck: saved, issues } = await saveDeck(id, await readJsonBody(req, {}));
      await syncDeckRecord(id, { title: saved.title });
      return json({ deck: { ...saved, running: await activeJobType(id), workerAlive: await workerAlive() }, issues });
    }
    if (m === "DELETE") {
      await requireIdleDeck(id);
      await deleteDeck(id);
      await unregisterDeck(id);
      return json({ ok: true });
    }
    return fail("Method not allowed", 405);
  }

  const action = parts[3];

  if (action === "events" && m === "GET") return sse(req, id, { status: deck.status, running: await activeJobType(id), workerAlive: await workerAlive(), updatedAt: deck.updatedAt });

  if (action === "outline" && m === "POST") {
    requireAi();
    const body = await readJsonBody<{ model?: string; instructions?: string }>(req, {});
    await queue(id, "outline", { model: requestedModel(body.model), instructions: body.instructions });
    return json({ ...deck, status: "outlining", running: "outline" }, 202);
  }

  if (action === "write" && m === "POST") {
    requireAi();
    if (!deck.outline.length) return fail("Create an outline first");
    const body = await readJsonBody<{ model?: string; slideIds?: string[] }>(req, {});
    await queue(id, "write", { model: requestedModel(body.model), slideIds: Array.isArray(body.slideIds) ? body.slideIds : undefined });
    return json({ ...deck, status: "writing", running: "write" }, 202);
  }

  if (action === "images" && m === "POST") {
    requireAi();
    const body = await readJsonBody<{ slideIds?: string[]; force?: boolean; model?: string }>(req, {});
    await queue(id, "images", { slideIds: Array.isArray(body.slideIds) ? body.slideIds : undefined, force: body.force === true, model: requestedModel(body.model) });
    return json({ ...deck, running: "images" }, 202);
  }

  if (action === "agent" && parts.length === 4 && m === "GET") {
    const conv = await loadConversation(id);
    return json({ transcript: conv.transcript, running: await activeJobType(id), workerAlive: await workerAlive() });
  }

  if (action === "agent" && parts.length === 4 && m === "POST") {
    requireAi();
    const body = await readJsonBody<{ message?: string; attachments?: string[] }>(req, {});
    const message = String(body.message ?? "").trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments.filter((a) => typeof a === "string" && /^attachments\/[a-zA-Z0-9._-]+$/.test(a)) : [];
    if (!message && !attachments.length) return fail("message is required");
    await queue(id, "agent", { message: message || "(see attached images)", attachments });
    return json({ ...deck, running: "agent" }, 202);
  }

  if (action === "agent" && parts[4] === "stop" && m === "POST") {
    const cancelled = await requestCancel(id);
    return json({ ok: true, ...cancelled });
  }

  if (action === "agent" && parts[4] === "clear" && m === "POST") {
    if ((await activeJobType(id)) === "agent") return fail("The assistant is working; stop it first", 409);
    await clearConversation(id);
    return json({ ok: true });
  }

  if (action === "assets" && parts.length === 4 && m === "POST") {
    const form = await req.formData();
    const [file] = collectUploads(form, ["file", "files"]);
    if (!file) return fail("file is required");
    return json({ file: await saveDeckImage(id, file) });
  }

  if (action === "attachments" && parts.length === 4 && m === "POST") {
    const form = await req.formData();
    const files: string[] = [];
    for (const upload of collectUploads(form, ["files", "file"])) files.push(await saveAttachment(id, upload));
    if (!files.length) return fail("file is required");
    return json({ files });
  }

  if (action === "deck-comments" && parts[4] === "apply" && m === "POST") {
    requireAi();
    const body = await readJsonBody<{ commentIds?: string[]; model?: string }>(req, {});
    if (!deck.comments.some((c) => c.status === "open")) return fail("No open deck comments to apply");
    const commentIds = Array.isArray(body.commentIds) ? body.commentIds : undefined;
    if (agentModeForDeckComments()) {
      await queue(id, "agent", { mode: "apply-deck-comments", commentIds });
      return json({ ...deck, running: "agent" }, 202);
    }
    await queue(id, "deck-comments", { commentIds, model: requestedModel(body.model) });
    return json({ ...deck, running: "deck-comments" }, 202);
  }

  if (action === "comments" && parts[4] === "apply" && m === "POST") {
    requireAi();
    const body = await readJsonBody<{ model?: string }>(req, {});
    await queue(id, "comments", { model: requestedModel(body.model) });
    return json({ ...deck, running: "comments" }, 202);
  }

  if (action === "sources" && parts.length === 4 && m === "POST") {
    const form = await req.formData();
    const uploads: DeckUpload[] = [];
    uploads.push(...collectUploads(form));
    const text = form.get("text");
    const updated = await addDeckSources(id, uploads, typeof text === "string" ? text : undefined).catch((e: Error) => {
      throw new HttpError(400, e.message);
    });
    return json({ ...updated, running: await activeJobType(id), workerAlive: await workerAlive() });
  }

  if (action === "sources" && parts.length === 5 && m === "DELETE") {
    const updated = await removeDeckSource(id, decodeURIComponent(parts[4]!)).catch((e: Error) => {
      throw new HttpError(404, e.message);
    });
    return json({ ...updated, running: await activeJobType(id), workerAlive: await workerAlive() });
  }

  if (action === "restyle" && m === "POST") {
    const body = await readJsonBody<{ styleId?: string; fixDensity?: boolean; aspect?: string }>(req, {});
    if (!body.styleId) return fail("styleId is required");
    const aspect = body.aspect === "4:3" || body.aspect === "16:9" ? body.aspect : undefined;
    await requireIdleDeck(id);
    await requireStyle(body.styleId);
    const { deck: saved, issues } = await restyleDeck(id, body.styleId, { fixDensity: body.fixDensity === true, aspect });
    await syncDeckRecord(id, { styleId: saved.styleId });
    return json({ deck: { ...saved, running: await activeJobType(id), workerAlive: await workerAlive() }, issues });
  }

  if (action === "export" && m === "POST") {
    const body = await readJsonBody<{ format?: string }>(req, {});
    const format = body.format === "pdf" ? "pdf" : body.format === "pptx" || !body.format ? "pptx" : null;
    if (!format) return fail('format must be "pptx" or "pdf"');
    if (!deck.slides.length) return fail("Write the slides before exporting");
    const job = await queue(id, "export", { format });
    return json({ jobId: job.id, status: job.status, running: "export" }, 202);
  }

  if (action === "files" && m === "GET") {
    const path = resolveDeckFile(id, parts.slice(4).join("/"));
    if (!path) return fail("Not found", 404);
    const file = Bun.file(path);
    if (!(await file.exists())) return fail("Not found", 404);
    if (parts[4] === "exports") {
      return new Response(file, { headers: { ...CORS, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(parts[parts.length - 1]!)}` } });
    }
    return fileResponse(file);
  }

  if (action === "slides" && parts[4]) {
    const slideId = parts[4];
    if (!deck.slides.some((s) => s.id === slideId)) return fail("Slide not found", 404);
    const sub = parts[5];
    if (sub === "regenerate" && m === "POST") {
      requireAi();
      const body = await readJsonBody<{ instruction?: string; model?: string }>(req, {});
      if (getSettings().useSupervisor) return json(await tracked(id, "regenerate", () => supervisorSlideInstruction(id, slideId, String(body.instruction ?? ""), config.appOrigin)));
      const slide = await tracked(id, "regenerate", () => regenerateSlide(id, slideId, String(body.instruction ?? ""), { model: requestedModel(body.model) }));
      return json({ slide });
    }
    if (sub === "comments" && parts[6] === "apply" && m === "POST") {
      requireAi();
      const body = await readJsonBody<{ commentIds?: string[]; model?: string }>(req, {});
      const commentIds = Array.isArray(body.commentIds) ? body.commentIds : undefined;
      if (getSettings().useSupervisor) return json(await tracked(id, "slide-comments", () => supervisorApplySlideComments(id, slideId, { commentIds, origin: config.appOrigin })));
      const slide = await tracked(id, "slide-comments", () => applySlideComments(id, slideId, { commentIds, model: requestedModel(body.model) }));
      return json({ slide });
    }
    if (sub === "layout" && m === "POST") {
      const body = await readJsonBody<{ layout?: string; ai?: boolean; model?: string }>(req, {});
      const layout = asLayout(body.layout);
      const changeLayout = () => changeSlideLayout(id, slideId, layout, { ai: body.ai, model: requestedModel(body.model) });
      const usesAi = body.ai !== false && Boolean(config.openrouter.apiKey) && deck.slides.find((s) => s.id === slideId)?.layout !== layout;
      const slide = usesAi ? await tracked(id, "layout", changeLayout) : (await requireIdleDeck(id), await changeLayout());
      return json({ slide });
    }
    if (sub === "image" && parts[6] === "revise" && m === "POST") {
      requireAi();
      const body = await readJsonBody<{ instruction?: string; card?: number; model?: string }>(req, {});
      if (!String(body.instruction ?? "").trim()) return fail("instruction is required");
      await queue(id, "images", { mode: "revise", slideId, instruction: String(body.instruction), card: typeof body.card === "number" ? body.card : null, model: requestedModel(body.model) });
      return json({ ...deck, running: "images" }, 202);
    }
    if (sub === "image" && m === "POST") {
      const type = req.headers.get("content-type") ?? "";
      if (type.includes("multipart/form-data")) {
        const form = await req.formData();
        const [file] = collectUploads(form, ["file", "files"]);
        if (!file) return fail("file is required");
        const saved = await uploadSlideImage(id, slideId, file);
        return json({ ...saved, running: await activeJobType(id), workerAlive: await workerAlive() });
      }
      const body = await readJsonBody<{ file?: string | null; generate?: boolean; force?: boolean; card?: number }>(req, {});
      if (typeof body.card === "number" && body.file) {
        const saved = await selectCardImage(id, slideId, body.card, body.file);
        return json({ ...saved, running: await activeJobType(id), workerAlive: await workerAlive() });
      }
      if (body.generate) {
        requireAi();
        await queue(id, "images", { slideIds: [slideId], force: body.force !== false });
        return json({ ...deck, running: "images" }, 202);
      }
      const saved = await selectSlideImage(id, slideId, body.file ?? null);
      return json({ ...saved, running: await activeJobType(id), workerAlive: await workerAlive() });
    }
  }

  return fail("Not found", 404);
}
