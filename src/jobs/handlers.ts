import { runSupervisor, supervisorApplyDeckComments } from "../agent/supervisor.ts";
import { config } from "../config.ts";
import { applyWholeDeckComments } from "../deck/deckComments.ts";
import { applyDeckComments, generateOutline, writeSlides } from "../deck/generate.ts";
import { generateDeckImages, reviseImage } from "../deck/images.ts";
import { requireDeck } from "../deck/store.ts";
import { exportDeck } from "../export/index.ts";
import { getSettings } from "../settings.ts";
import type { Deck } from "../deck/types.ts";
import type { JobRecord, WorkerJobType } from "./queue.ts";

type Payload = Record<string, any>;

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export type HandlerOutcome = { result: Record<string, unknown> | null };

function writeTargetCount(deck: Deck, slideIds?: string[]): number {
  const wanted = new Set(slideIds ?? deck.outline.map((o) => o.id));
  const locked = new Set(deck.slides.filter((s) => s.locked).map((s) => s.id));
  return deck.outline.filter((o) => wanted.has(o.id) && !locked.has(o.id)).length;
}

export type JobHandler = (job: JobRecord & { deckId: string }) => Promise<HandlerOutcome>;

export const jobHandlers: Record<WorkerJobType, JobHandler> = {
  async outline(job) {
    const p: Payload = job.payload;
    const deck = await generateOutline(job.deckId, { model: text(p.model), instructions: text(p.instructions) });
    if (deck.error) throw new Error(deck.error);
    return { result: null };
  },
  async write(job) {
    const p: Payload = job.payload;
    const before = await requireDeck(job.deckId);
    const slides = writeTargetCount(before, strings(p.slideIds));
    const deck = await writeSlides(job.deckId, { model: text(p.model), slideIds: strings(p.slideIds) });
    if (deck.error) throw new Error(deck.error);
    return { result: { slides } };
  },
  async images(job) {
    const p: Payload = job.payload;
    if (p.mode === "revise") {
      const outcome = await reviseImage(job.deckId, String(p.slideId), { instruction: String(p.instruction ?? ""), card: typeof p.card === "number" ? p.card : null, model: text(p.model) });
      return { result: { outcome } };
    }
    const result = await generateDeckImages(job.deckId, { slideIds: strings(p.slideIds), force: p.force === true, model: text(p.model) });
    return { result: { ...result } };
  },
  async comments(job) {
    const p: Payload = job.payload;
    const result = await applyDeckComments(job.deckId, { model: text(p.model) });
    return { result: { applied: result.applied, failed: result.failed.length } };
  },
  async "deck-comments"(job) {
    const p: Payload = job.payload;
    await applyWholeDeckComments(job.deckId, { commentIds: strings(p.commentIds), model: text(p.model) });
    return { result: null };
  },
  async agent(job) {
    const p: Payload = job.payload;
    if (p.mode === "apply-deck-comments") await supervisorApplyDeckComments(job.deckId, { commentIds: strings(p.commentIds), origin: config.appOrigin });
    else await runSupervisor(job.deckId, { message: String(p.message ?? ""), attachments: strings(p.attachments) ?? [], origin: config.appOrigin });
    return { result: null };
  },
  async export(job) {
    const p: Payload = job.payload;
    const format = p.format === "pdf" ? "pdf" : "pptx";
    const { file, url } = await exportDeck(job.deckId, format, { origin: config.appOrigin });
    return { result: { file, url, format } };
  },
};

export function agentModeForDeckComments(): "apply-deck-comments" | null {
  return getSettings().useSupervisor ? "apply-deck-comments" : null;
}

