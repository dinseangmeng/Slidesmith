import { join } from "node:path";
import { addUsage, chatWithTools, imageDataUrl, isCreditsError, usageOf, type AgentMessage, type ContentPart } from "../ai/openrouter.ts";
import { config } from "../config.ts";
import { getSettings } from "../settings.ts";
import { loadContext } from "../deck/generate.ts";
import { deckDir, deckJob, emitDeckEvent, mutateDeck, releaseDeckJob, requireDeck, runDeckJob } from "../deck/store.ts";
import { runTool, TOOL_SPECS, type AgentRun } from "./tools.ts";

export type TranscriptEntry = { role: "user" | "assistant" | "step" | "error"; text: string; at: string; tool?: string; attachments?: string[] };

type Stored = { messages: AgentMessage[]; transcript: TranscriptEntry[] };

const stopRequests = new Set<string>();
const stopControllers = new Map<string, AbortController>();

class StoppedByAuthor extends Error {}

const MAX_EMPTY_REPLIES = 3;
const MAX_AUTO_CONTINUATIONS = 4;
const STEP_LIMIT_CONTINUE_PROMPT =
  "You are still working: the step limit was only a checkpoint, so keep going. Continue the task from where you stopped without repeating finished steps, then give the final answer to the author.";
const TOOL_TIMEOUT_MS = 600_000;
const FORCE_RELEASE_AFTER_STOP_MS = 15_000;
const TOOL_RESULT_CHARS = 1_000_000;
const BASE_REPLY_TOKENS = 8000;
const LONG_REPLY_TOKENS = 16000;

const SYSTEM_PROMPT = `You are the supervisor of Slidesmith, an AI slide editor. The author talks only to you. You never edit slides by hand: you plan the work, delegate it to your agents through tools, check the results, fix what is wrong, and report back.

Your agents and tools:
- writer agent (edit_slide, insert_slide): rewrites one slide from your precise instruction (text, layout, cards, charts, tables, picture choice, design, sizes, free elements).
- image agent (edit_image, generate_missing_images): creates or edits pictures and card icons; brand logos come from an official logo library when a card icon says "<Brand> logo".
- direct operations (set_design, add_element, remove_element, hide_parts, delete_slide, move_slide, rename_deck, restyle_deck, export_deck): instant and free; prefer them whenever they can do the job.
- inspection (deck_overview, read_sources, read_slide, view_slide): read the deck, read the author's source documents, and look at rendered slides.

How to work:
1. Understand the request. Call deck_overview first (and read_slide for slides you will change). A brand-new deck holds a single starter title slide and the author's documents as sources: call read_sources, decide the slide structure yourself (about 8-12 slides unless the author says otherwise, following the Brief when there is one), fill the starter slide with edit_slide, add the rest with insert_slide, then generate_missing_images.
2. Plan the smallest set of steps. Use direct operations for visual or structural changes across slides, the writer for content and per-slide rearranging, the image agent for pictures.
3. Give agents complete, concrete instructions (exact text, positions in px, which items to keep), because they see only one slide and your instruction.
4. Monitor: read the facts each tool returns (what changed, remaining problems). After visual changes, view_slide the changed slides you are unsure about and fix overlaps, overflow, empty space, wrong or missing pictures. Retry with a better instruction when an agent did not do what you asked, at most twice per problem.
5. Slide numbers shift after insert, delete and move: call deck_overview again before using numbers after such changes.
6. Never change slides the author did not ask about. Locked slides cannot be changed.
7. Finish with a short answer to the author in their language: what you changed (by slide number), anything you could not do and why, and suggestions only if useful. Do not describe your internal steps at length.
Be economical: avoid viewing or rewriting slides that do not need it.`;

function storePath(deckId: string) {
  return join(deckDir(deckId), "agent.json");
}

export async function loadConversation(deckId: string): Promise<Stored> {
  const f = Bun.file(storePath(deckId));
  if (!(await f.exists())) return { messages: [], transcript: [] };
  try {
    const raw = (await f.json()) as Partial<Stored>;
    return { messages: Array.isArray(raw.messages) ? raw.messages : [], transcript: Array.isArray(raw.transcript) ? raw.transcript : [] };
  } catch {
    return { messages: [], transcript: [] };
  }
}

function stripImages(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((m) => (m.role === "user" && Array.isArray(m.content) ? { role: "user", content: m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n") } : m));
}

export function trimHistory(messages: AgentMessage[], max = 60): AgentMessage[] {
  if (messages.length <= max) return messages;
  let start = messages.length - max;
  while (start < messages.length && messages[start]!.role !== "user") start++;
  return messages.slice(start);
}

async function saveConversation(deckId: string, stored: Stored) {
  const data: Stored = { messages: trimHistory(stripImages(stored.messages)), transcript: stored.transcript.slice(-300) };
  await Bun.write(storePath(deckId), JSON.stringify(data, null, 2));
}

export async function clearConversation(deckId: string) {
  await Bun.write(storePath(deckId), JSON.stringify({ messages: [], transcript: [] }, null, 2));
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${Math.round(ms / 60000)} minutes`)), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

export function requestStop(deckId: string) {
  stopRequests.add(deckId);
  const controller = stopControllers.get(deckId);
  if (!controller) {
    if (deckJob(deckId) === "agent") releaseDeckJob(deckId);
    return;
  }
  controller.abort();
  setTimeout(() => {
    if (stopControllers.get(deckId) !== controller) return;
    stopControllers.delete(deckId);
    if (deckJob(deckId) === "agent") releaseDeckJob(deckId);
  }, FORCE_RELEASE_AFTER_STOP_MS);
}

function shortArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    const text = typeof v === "string" ? v : JSON.stringify(v);
    parts.push(`${k}: ${text.length > 120 ? `${text.slice(0, 119)}…` : text}`);
  }
  return parts.join(" · ");
}

export type AgentResult = { answer: string; steps: string[]; changedSlides: string[] };

export type StepCheckpoint = { continue: true; continuations: number; budget: number; message: "" } | { continue: false; continuations: number; budget: number; message: string };

export function stepCheckpoint(input: { maxSteps: number; continuations: number; autoContinue: boolean }): StepCheckpoint {
  const budget = input.maxSteps * (input.continuations + 1);
  if (!input.autoContinue) return { continue: false, continuations: input.continuations, budget, message: "I reached my step limit before finishing. Tell me to continue if you want me to keep going." };
  if (input.continuations >= MAX_AUTO_CONTINUATIONS) {
    return { continue: false, continuations: input.continuations, budget, message: `I stopped after ${budget} steps before finishing. Tell me to continue if you want me to keep going.` };
  }
  const continuations = input.continuations + 1;
  return { continue: true, continuations, budget: input.maxSteps * (continuations + 1), message: "" };
}

export async function runSupervisor(deckId: string, input: { message: string; attachments?: string[]; origin?: string; context?: string }): Promise<AgentResult> {
  return runDeckJob(deckId, "agent", async () => {
    stopRequests.delete(deckId);
    const stopController = new AbortController();
    stopControllers.set(deckId, stopController);
    const stopped = new Promise<never>((_, reject) => stopController.signal.addEventListener("abort", () => reject(new StoppedByAuthor()), { once: true }));
    stopped.catch(() => {});
    const settings = getSettings();
    const ctx = await loadContext(deckId);
    const stored = await loadConversation(deckId);
    const attachments = new Map<string, string>();
    (input.attachments ?? []).forEach((path, i) => attachments.set(`A${i + 1}`, path));
    const run: AgentRun = { deckId, ctx, material: null, attachments, origin: input.origin ?? `http://localhost:${config.port}`, changedSlides: new Set() };
    const steps: string[] = [];
    const historyBeforeRun = stored.messages;
    let progressWrite: Promise<unknown> = Promise.resolve();
    const persistProgress = () => {
      progressWrite = progressWrite.then(() => saveConversation(deckId, { messages: historyBeforeRun, transcript: stored.transcript })).catch(() => {});
    };
    const at = () => new Date().toISOString();
    const emit = (role: TranscriptEntry["role"], text: string, tool?: string) => {
      const entry: TranscriptEntry = { role, text, at: at(), ...(tool ? { tool } : {}) };
      stored.transcript.push(entry);
      emitDeckEvent(deckId, { type: "agent", entry });
      persistProgress();
    };

    const userParts: ContentPart[] = [{ type: "text", text: `${input.context ? `${input.context}\n\n` : ""}${input.message}${attachments.size ? `\n\nAttached images: ${[...attachments.keys()].join(", ")}` : ""}` }];
    for (const [label, path] of attachments) {
      try {
        userParts.push({ type: "text", text: `Attachment ${label}:` }, { type: "image_url", image_url: { url: await imageDataUrl(join(deckDir(deckId), path)) } });
      } catch {}
    }
    const userEntry: TranscriptEntry = { role: "user", text: input.message, at: at(), ...(input.attachments?.length ? { attachments: input.attachments } : {}) };
    stored.transcript.push(userEntry);
    emitDeckEvent(deckId, { type: "agent", entry: userEntry });
    persistProgress();

    const messages: AgentMessage[] = [{ role: "system", content: SYSTEM_PROMPT }, ...trimHistory(stored.messages), { role: "user", content: userParts }];
    const usage = { promptTokens: 0, completionTokens: 0, cost: 0, calls: 0 };
    let answer = "";
    let emptyReplies = 0;
    let replyTokens = BASE_REPLY_TOKENS;
    let continuations = 0;
    const synthetic: AgentMessage[] = [];

    try {
      let budget = settings.supervisorMaxSteps;
      for (let step = 0; step < budget; step++) {
        if (stopRequests.has(deckId)) {
          answer = "Stopped by the author.";
          break;
        }
        emit("step", step === 0 ? "Reading your request…" : "Thinking…");
        const res = await Promise.race([chatWithTools({ model: settings.supervisorModel, messages, tools: TOOL_SPECS, maxTokens: replyTokens, signal: stopController.signal }), stopped]);
        addUsage(usage, usageOf(res.usage));
        const calls = res.message.tool_calls ?? [];
        if (!calls.length) {
          const reply = res.message.content?.trim() ?? "";
          if (!reply) {
            const reason = res.finishReason ?? "unknown";
            if (reason === "length") replyTokens = LONG_REPLY_TOKENS;
            if (emptyReplies < MAX_EMPTY_REPLIES) {
              emptyReplies++;
              emit("step", `The model sent an empty reply (finish reason: ${reason}); asking it to continue`);
              messages.push({ role: "user", content: "Your last reply was empty. Continue the task with tool calls, or give the final answer to the author." });
              continue;
            }
            answer = `The model kept sending empty replies (finish reason: ${reason}) so I stopped before finishing. Tell me to continue, or try a different supervisor model in Settings.`;
            messages.push({ role: "assistant", content: answer });
            break;
          }
          answer = reply;
          messages.push({ role: "assistant", content: answer });
          break;
        }
        messages.push({ role: "assistant", content: res.message.content ?? null, tool_calls: calls, ...(res.message.providerContent ? { providerContent: res.message.providerContent } : {}) });
        if (res.message.content?.trim()) emit("step", res.message.content.trim());
        const images: ContentPart[] = [];
        for (const call of calls) {
          let args: Record<string, unknown> = {};
          let argumentsError: string | null = null;
          try {
            args = call.function.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {};
          } catch {
            argumentsError = `Your arguments for ${call.function.name} were not valid JSON${res.finishReason === "length" ? " (the reply was cut off by the length limit)" : ""}. Call it again with shorter, valid arguments.`;
            if (res.finishReason === "length") replyTokens = LONG_REPLY_TOKENS;
          }
          const label = `${call.function.name}${Object.keys(args).length ? ` (${shortArgs(args)})` : ""}`;
          emit("step", label, call.function.name);
          steps.push(label);
          let content: string;
          try {
            if (argumentsError) throw new Error(argumentsError);
            const result = await Promise.race([withTimeout(runTool(run, call.function.name, args), TOOL_TIMEOUT_MS, call.function.name), stopped]);
            content = result.text;
            if (result.image) images.push({ type: "text", text: result.image.label }, { type: "image_url", image_url: { url: result.image.dataUrl } });
          } catch (e) {
            if (isCreditsError(e) || e instanceof StoppedByAuthor) throw e;
            content = `Error: ${(e as Error).message}`;
          }
          emit("step", `→ ${content.split("\n")[0]!.slice(0, 240)}`, call.function.name);
          messages.push({ role: "tool", tool_call_id: call.id, content: content.slice(0, TOOL_RESULT_CHARS) });
        }
        if (images.length) messages.push({ role: "user", content: images });
        if (step === budget - 1) {
          const next = stepCheckpoint({ maxSteps: settings.supervisorMaxSteps, continuations, autoContinue: settings.supervisorAutoContinue });
          if (!next.continue) {
            answer = next.message;
            break;
          }
          continuations = next.continuations;
          budget = next.budget;
          emit("step", `Continuing past ${settings.supervisorMaxSteps} steps (${continuations}/${MAX_AUTO_CONTINUATIONS})…`);
          const nudge: AgentMessage = { role: "user", content: STEP_LIMIT_CONTINUE_PROMPT };
          synthetic.push(nudge);
          messages.push(nudge);
        }
      }
    } catch (e) {
      if (e instanceof StoppedByAuthor || stopController.signal.aborted) answer = "Stopped by the author.";
      else {
        answer = `I could not finish: ${(e as Error).message}`;
        emit("error", answer);
      }
    } finally {
      stopControllers.delete(deckId);
      if (usage.calls) await mutateDeck(deckId, (d) => addUsage(d.usage, usage)).catch(() => {});
      stopRequests.delete(deckId);
    }

    if (!messages.some((m) => m.role === "assistant" && m.content === answer)) messages.push({ role: "assistant", content: answer });
    emit("assistant", answer);
    stored.messages = messages.filter((m) => m.role !== "system" && !synthetic.includes(m));
    await progressWrite;
    await saveConversation(deckId, stored);
    const deck = await requireDeck(deckId);
    return { answer, steps, changedSlides: deck.slides.filter((s) => run.changedSlides.has(s.id)).map((s) => s.id) };
  });
}

function commentText(c: { text: string; attachments: string[] }, labels: Map<string, string>): string {
  const att = c.attachments.map((a) => labels.get(a)).filter(Boolean);
  return `${c.text || "(see attached image)"}${att.length ? ` [attached: ${att.join(", ")}]` : ""}`;
}

function labelAttachments(comments: { attachments: string[] }[]): { paths: string[]; labels: Map<string, string> } {
  const paths = [...new Set(comments.flatMap((c) => c.attachments))];
  return { paths, labels: new Map(paths.map((p, i) => [p, `A${i + 1}`])) };
}

export async function supervisorApplyDeckComments(deckId: string, opts: { commentIds?: string[]; origin?: string } = {}): Promise<AgentResult> {
  const deck = await requireDeck(deckId);
  const wanted = opts.commentIds?.length ? new Set(opts.commentIds) : null;
  const comments = deck.comments.filter((c) => c.status === "open" && (!wanted || wanted.has(c.id)));
  if (!comments.length) throw new Error("No open deck comments to apply");
  const { paths, labels } = labelAttachments(comments);
  const message = comments.length === 1 ? commentText(comments[0]!, labels) : comments.map((c, i) => `${i + 1}. ${commentText(c, labels)}`).join("\n");
  const result = await runSupervisor(deckId, { message, attachments: paths, origin: opts.origin, context: "Deck comment from the author (applies to the whole deck unless it names slides):" });
  const ids = new Set(comments.map((c) => c.id));
  const at = new Date().toISOString();
  await mutateDeck(deckId, (d) => {
    d.comments = d.comments.map((c) => (ids.has(c.id) ? { ...c, status: "applied", appliedAt: at, changes: result.answer.slice(0, 600), diff: result.steps.filter((s) => !s.startsWith("deck_overview") && !s.startsWith("read_slide")).join("\n") || null } : c));
  });
  return result;
}

export async function supervisorApplySlideComments(deckId: string, slideId: string, opts: { commentIds?: string[]; origin?: string } = {}) {
  const deck = await requireDeck(deckId);
  const index = deck.slides.findIndex((s) => s.id === slideId);
  const slide = deck.slides[index];
  if (!slide) throw new Error("Slide not found");
  if (slide.locked) throw new Error("Slide is locked. Unlock it to apply comments.");
  const wanted = opts.commentIds?.length ? new Set(opts.commentIds) : null;
  const comments = slide.comments.filter((c) => c.status === "open" && (!wanted || wanted.has(c.id)));
  if (!comments.length) throw new Error("No open comments to apply on this slide");
  const { paths, labels } = labelAttachments(comments);
  const message = comments.length === 1 ? commentText(comments[0]!, labels) : comments.map((c, i) => `${i + 1}. ${commentText(c, labels)}`).join("\n");
  const result = await runSupervisor(deckId, { message, attachments: paths, origin: opts.origin, context: `Comment from the author on slide ${index + 1} ("${slide.title}"). Change only this slide unless the comment clearly asks for more.` });
  const ids = new Set(comments.map((c) => c.id));
  const at = new Date().toISOString();
  const after = await mutateDeck(deckId, (d) => {
    const s = d.slides.find((x) => x.id === slideId);
    if (s) s.comments = s.comments.map((c) => (ids.has(c.id) ? { ...c, status: "applied", appliedAt: at, changes: result.answer.slice(0, 600) } : c));
  });
  return { slide: after.slides.find((s) => s.id === slideId) ?? slide, answer: result.answer };
}

export async function supervisorSlideInstruction(deckId: string, slideId: string, instruction: string, origin?: string) {
  const deck = await requireDeck(deckId);
  const index = deck.slides.findIndex((s) => s.id === slideId);
  const slide = deck.slides[index];
  if (!slide) throw new Error("Slide not found");
  if (slide.locked) throw new Error("Slide is locked. Unlock it to regenerate.");
  const result = await runSupervisor(deckId, { message: instruction.trim() || "Improve this slide.", origin, context: `Request about slide ${index + 1} ("${slide.title}"). Change only this slide unless the request clearly asks for more.` });
  const after = await requireDeck(deckId);
  return { slide: after.slides.find((s) => s.id === slideId) ?? slide, answer: result.answer };
}
