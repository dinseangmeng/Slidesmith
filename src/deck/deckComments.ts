import { join } from "node:path";
import { imageDataUrl, isCreditsError, type ContentPart } from "../ai/openrouter.ts";
import { listStyles } from "../store.ts";
import { LAYOUT_IDS, type LayoutId } from "../types.ts";
import { describeSlideDiff } from "./diff.ts";
import { colorName } from "../layout/colorNames.ts";
import { decorShapes, deriveDecor } from "../layout/geometry.ts";
import type { StyleProfile } from "../types.ts";
import { attachmentLabels, call, flushUsage, loadContext, mergeDesign, modelAcceptsImages, rewriteSlide, sourceMaterial, type Ctx } from "./generate.ts";
import { compactSlideForPlan, DECK_OPERATIONS, DECK_PLAN_RULES, deckPlanSchema, historyBlock, styleBrief, type DeckOperationType } from "./prompts.ts";
import { blankSlideFor, emptyDesign, normalizeDesign, normalizeElement } from "./schema.ts";
import { copyIntoImages } from "./images.ts";
import { deckDir, emitDeckEvent, mutateDeck, requireDeck, restyleDeck, runDeckJob } from "./store.ts";
import type { Deck, FreeElement, OutlineItem, Slide, SlideComment } from "./types.ts";

export type DeckOperation = {
  type: DeckOperationType;
  slides: number[];
  element: Record<string, unknown> | null;
  target: string;
  slide: number;
  after: number;
  layout: LayoutId | "keep";
  instruction: string;
  attachments: string[];
  design: Record<string, string>;
  styleId: string;
  title: string;
};

export type DeckPlan = { summary: string; operations: DeckOperation[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function normalizePlan(raw: unknown, slideCount: number, issues: string[]): DeckPlan {
  const r = isObj(raw) ? raw : {};
  const ops: DeckOperation[] = [];
  for (const [i, item] of (Array.isArray(r.operations) ? r.operations : []).entries()) {
    if (!isObj(item)) continue;
    const type = (DECK_OPERATIONS as readonly string[]).includes(String(item.type)) ? (item.type as DeckOperationType) : null;
    if (!type) {
      issues.push(`plan step ${i + 1}: unknown operation ${JSON.stringify(item.type)} skipped`);
      continue;
    }
    const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : Number.parseInt(String(v ?? "0"), 10) || 0);
    const op: DeckOperation = {
      type,
      slide: int(item.slide),
      after: int(item.after),
      layout: (LAYOUT_IDS as readonly string[]).includes(String(item.layout)) ? (item.layout as LayoutId) : "keep",
      instruction: typeof item.instruction === "string" ? item.instruction.trim() : "",
      attachments: Array.isArray(item.attachments) ? item.attachments.filter((a): a is string => typeof a === "string").map((a) => a.trim().toUpperCase()) : [],
      design: isObj(item.design) ? Object.fromEntries(Object.entries(item.design).filter(([, v]) => typeof v === "string")) as Record<string, string> : {},
      styleId: typeof item.styleId === "string" ? item.styleId.trim() : "",
      title: typeof item.title === "string" ? item.title.trim() : "",
      slides: Array.isArray(item.slides) ? [...new Set(item.slides.map(int).filter((n) => n >= 1 && n <= slideCount))] : [],
      element: isObj(item.element) ? item.element : null,
      target: typeof item.target === "string" ? item.target.trim() : "",
    };
    if (type === "add_element" && !op.element) {
      issues.push(`plan step ${i + 1}: add_element without element skipped`);
      continue;
    }
    if ((type === "remove_element" || type === "hide_part" || type === "show_part") && !op.target) {
      issues.push(`plan step ${i + 1}: ${type} without target skipped`);
      continue;
    }
    const needsSlide = type === "edit" || type === "delete" || type === "move" || type === "design_slide";
    if (needsSlide && (op.slide < 1 || op.slide > slideCount)) {
      issues.push(`plan step ${i + 1}: ${type} refers to slide ${op.slide}, which does not exist`);
      continue;
    }
    if ((type === "insert" || type === "move") && (op.after < 0 || op.after > slideCount)) op.after = Math.min(Math.max(op.after, 0), slideCount);
    if ((type === "edit" || type === "insert") && !op.instruction) {
      issues.push(`plan step ${i + 1}: ${type} without instruction skipped`);
      continue;
    }
    if (type === "restyle" && !op.styleId) continue;
    if ((type === "design_all" || type === "design_slide") && !Object.values(op.design).some((v) => v && v !== "keep")) {
      issues.push(`plan step ${i + 1}: design_all without any change skipped`);
      continue;
    }
    if (type === "retitle_deck" && !op.title) continue;
    ops.push(op);
  }
  return { summary: typeof r.summary === "string" ? r.summary.trim() : "", operations: ops };
}

function syncOutline(d: Deck) {
  const existing = new Map(d.outline.map((o) => [o.id, o]));
  d.outline = d.slides.map<OutlineItem>((s) => {
    const o = existing.get(s.id);
    return o ? { ...o, layout: s.layout, title: o.title || s.title } : { id: s.id, layout: s.layout, title: s.title, keyPoints: s.bullets.slice(0, 5), needsImage: Boolean(s.image) };
  });
}

function logDeckEntry(slide: Slide, text: string, changes: string | null, attachments: string[]): string[] {
  const at = new Date().toISOString();
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  slide.comments = [...slide.comments, { id, text, status: "applied", createdAt: at, appliedAt: at, attachments, changes, diff: null, kind: "deck" }];
  return [id];
}

async function planDeck(ctx: Ctx, comments: SlideComment[], labels: Map<string, string>): Promise<{ plan: DeckPlan; issues: string[] }> {
  const deck = ctx.deck;
  const styles = (await listStyles()).filter((s) => s.status === "analyzed" || s.status === "ingested").map((s) => ({ id: s.id, name: s.name, current: s.id === deck.styleId || undefined }));
  const visual: ContentPart[] = [];
  if (labels.size && (await modelAcceptsImages(ctx.model))) {
    for (const [path, label] of labels) {
      try {
        visual.push({ type: "text", text: `Attachment ${label}:` }, { type: "image_url", image_url: { url: await imageDataUrl(join(deckDir(deck.id), path)) } });
      } catch {}
    }
  }
  const request = comments.map((c, i) => `${comments.length > 1 ? `${i + 1}. ` : ""}${c.text || "(see attached image)"}${c.attachments.length ? ` [attached: ${c.attachments.map((a) => labels.get(a)).join(", ")}]` : ""}`).join("\n");
  const res = await call(ctx, {
    model: ctx.model,
    system: DECK_PLAN_RULES,
    content: [
      {
        type: "text",
        text: [
          `Deck title: ${deck.title} · language ${deck.language} · ${deck.slides.length} slides`,
          `Style: ${JSON.stringify(styleBrief(ctx.profile))}`,
          `What every slide shows from the style: background ${ctx.profile.palette.background} (${colorName(ctx.profile.palette.background)}); palette ${Object.entries(ctx.profile.palette).map(([k, v]) => `${k} ${v} (${colorName(v)})`).join(", ")}; decorative shapes: ${decorText(ctx.profile)}; style logo ${ctx.profile.logo.file ? `at ${ctx.profile.logo.position}` : "none"}. Page numbers are off unless a slide's design sets pageNumber.`,
          `Available styles: ${JSON.stringify(styles)}`,
          `Layouts: ${LAYOUT_IDS.join(", ")}`,
          `Slides:\n${deck.slides.map((s, i) => JSON.stringify(compactSlideForPlan(s, i + 1))).join("\n")}`,
          historyBlock(deck.comments.filter((c) => !comments.some((x) => x.id === c.id))).replace("this slide", "this deck"),
          `Author's comment${comments.length > 1 ? "s" : ""} on the whole deck:\n${request}`,
        ].join("\n\n"),
      },
      ...visual,
    ],
    schema: { name: "deck_plan", schema: deckPlanSchema([...LAYOUT_IDS]) },
    maxTokens: 6000,
    temperature: 0.2,
  });
  const issues: string[] = [];
  return { plan: normalizePlan(res.data, deck.slides.length, issues), issues };
}

function decorText(profile: StyleProfile): string {
  const shapes = decorShapes(deriveDecor(profile), "16:9");
  if (!shapes.length) return "none";
  const names: Record<string, string> = { triangle: "corner triangle at the bottom right", wash: "soft diagonal color wash over the whole slide", waves: "faint wave lines across the lower half" };
  return shapes
    .map((d) => `${d.kind === "triangle" || d.kind === "wash" || d.kind === "waves" ? names[d.kind] : d.box.y === 0 && d.box.w > d.box.h ? "bar along the top" : d.box.x === 0 && d.box.h > d.box.w ? "bar along the left side" : "bar along the bottom"} in ${d.color} ${profile.palette[d.color]} (${colorName(profile.palette[d.color])})`)
    .join(", ");
}

export type DeckCommentResult = { summary: string; done: string[]; failed: string[]; warnings: string[] };

function describeOp(op: DeckOperation, slideNo: Map<string, number>, id?: string): string {
  const n = id ? slideNo.get(id) : undefined;
  switch (op.type) {
    case "edit":
      return `slide ${op.slide}: ${op.instruction}`;
    case "insert":
      return `new ${op.layout === "keep" ? "bullets" : op.layout} slide after slide ${op.after}${n ? ` (now slide ${n})` : ""}: ${op.instruction}`;
    case "delete":
      return `deleted slide ${op.slide}`;
    case "move":
      return `moved slide ${op.slide} after slide ${op.after}`;
    case "design_all":
      return `design on all slides: ${Object.entries(op.design).filter(([, v]) => v !== "keep").map(([k, v]) => `${k} ${v}`).join(", ")}`;
    case "design_slide":
      return `design on slide ${op.slide}: ${Object.entries(op.design).filter(([, v]) => v !== "keep").map(([k, v]) => `${k} ${v}`).join(", ")}`;
    case "retitle_deck":
      return `deck title → "${op.title}"`;
    case "restyle":
      return `restyled with ${op.styleId}`;
    case "add_element": {
      const el = op.element ?? {};
      const what = el.kind === "text" ? `text "${String(el.text ?? "").slice(0, 40)}"` : String(el.kind ?? "element");
      return `added ${what} on ${op.slides.length ? `slides ${op.slides.join(", ")}` : "every slide"}`;
    }
    case "remove_element":
      return `removed element "${op.target}" from ${op.slides.length ? `slides ${op.slides.join(", ")}` : "every slide"}`;
    case "hide_part":
      return `deleted ${op.target} on ${op.slides.length ? `slides ${op.slides.join(", ")}` : "every slide"}`;
    case "show_part":
      return `brought back ${op.target} on ${op.slides.length ? `slides ${op.slides.join(", ")}` : "every slide"}`;
  }
}

export async function applyWholeDeckComments(deckId: string, opts: { commentIds?: string[]; model?: string } = {}): Promise<DeckCommentResult> {
  return runDeckJob(deckId, "deck-comments", async () => {
    let ctx = await loadContext(deckId, opts.model);
    const wanted = opts.commentIds?.length ? new Set(opts.commentIds) : null;
    const comments = ctx.deck.comments.filter((c) => c.status === "open" && (!wanted || wanted.has(c.id)));
    if (!comments.length) throw new Error("No open deck comments to apply");
    const labels = attachmentLabels(comments);
    const byLabel = new Map([...labels].map(([path, label]) => [label, path]));
    const result: DeckCommentResult = { summary: "", done: [], failed: [], warnings: [] };
    try {
      emitDeckEvent(deckId, { type: "progress", stage: "deck", done: 0, total: 1, message: "Planning" });
      const { plan, issues } = await planDeck(ctx, comments, labels);
      result.summary = plan.summary;
      result.failed.push(...issues);
      const original = ctx.deck.slides.map((s) => s.id);
      const idOf = (n: number) => (n >= 1 && n <= original.length ? original[n - 1]! : null);
      const total = plan.operations.length;
      let step = 0;
      const tick = () => emitDeckEvent(deckId, { type: "progress", stage: "deck", done: ++step, total });
      emitDeckEvent(deckId, { type: "progress", stage: "deck", done: 0, total });

      const edits: { op: DeckOperation; id: string }[] = [];
      const inserted: { op: DeckOperation; id: string }[] = [];

      for (const op of plan.operations.filter((o) => o.type === "restyle")) {
        try {
          await restyleDeck(deckId, op.styleId, { insideJob: true });
          ctx = await loadContext(deckId, opts.model);
          result.done.push(describeOp(op, new Map()));
        } catch (e) {
          result.failed.push(`${describeOp(op, new Map())}: ${(e as Error).message}`);
        }
        tick();
      }

      await mutateDeck(deckId, (d) => {
        for (const op of plan.operations) {
          if (op.type === "retitle_deck") {
            d.title = op.title;
            result.done.push(describeOp(op, new Map()));
          } else if (op.type === "delete") {
            const id = idOf(op.slide);
            const s = d.slides.find((x) => x.id === id);
            if (!s) continue;
            if (s.locked) {
              result.failed.push(`slide ${op.slide} is locked, not deleted`);
              continue;
            }
            d.slides = d.slides.filter((x) => x.id !== id);
            result.done.push(describeOp(op, new Map()));
          } else if (op.type === "move") {
            const id = idOf(op.slide);
            const from = d.slides.findIndex((x) => x.id === id);
            if (from < 0) continue;
            const [s] = d.slides.splice(from, 1);
            const anchor = op.after === 0 ? -1 : d.slides.findIndex((x) => x.id === idOf(op.after));
            d.slides.splice(anchor + 1, 0, s!);
            result.done.push(describeOp(op, new Map()));
          } else if (op.type === "insert") {
            const layout: LayoutId = op.layout === "keep" ? "bullets" : op.layout;
            const s = blankSlideFor(layout, d.aspect);
            s.title = op.instruction.slice(0, 60);
            const anchor = op.after === 0 ? -1 : d.slides.findIndex((x) => x.id === idOf(op.after));
            d.slides.splice(anchor < 0 && op.after !== 0 ? d.slides.length : anchor + 1, 0, s);
            inserted.push({ op, id: s.id });
          } else if (op.type === "edit") {
            const id = idOf(op.slide);
            if (id && d.slides.some((x) => x.id === id)) edits.push({ op, id });
          }
        }
        syncOutline(d);
      });
      for (const op of plan.operations) if (op.type === "retitle_deck" || op.type === "delete" || op.type === "move") tick();

      for (const op of plan.operations.filter((o) => o.type === "design_all" || o.type === "design_slide")) {
        const deck = await requireDeck(deckId);
        const target = op.type === "design_slide" ? idOf(op.slide) : null;
        const designs = new Map<string, Awaited<ReturnType<typeof mergeDesign>>>();
        for (const s of deck.slides) if (!s.locked && (!target || s.id === target)) designs.set(s.id, await mergeDesign(deckId, s.design ?? null, op.design, new Map(), new Map(), ""));
        if (target && !designs.size) {
          result.failed.push(`${describeOp(op, new Map())}: slide is locked or gone`);
          tick();
          continue;
        }
        await mutateDeck(deckId, (d) => {
          for (const s of d.slides) {
            if (!designs.has(s.id)) continue;
            const before = structuredClone(s);
            const design = designs.get(s.id) ?? null;
            if (design) s.design = design;
            else delete s.design;
            s.fit = undefined;
            const ids = logDeckEntry(s, describeOp(op, new Map()), null, []);
            s.comments = s.comments.map((c) => (ids.includes(c.id) ? { ...c, diff: describeSlideDiff(before, s) } : c));
          }
        });
        result.done.push(describeOp(op, new Map()));
        tick();
      }

      for (const op of plan.operations.filter((o) => o.type === "add_element" || o.type === "remove_element" || o.type === "hide_part" || o.type === "show_part")) {
        const targetIds = new Set((op.slides.length ? op.slides : original.map((_, i) => i + 1)).map(idOf).filter((x): x is string => Boolean(x)));
        let element: FreeElement | null = null;
        if (op.type === "add_element" && op.element) {
          const raw: Record<string, unknown> = { ...op.element, id: "" };
          const label = String(op.element.attachment ?? "").trim().toUpperCase();
          const path = label ? byLabel.get(label) : raw.kind === "image" && labels.size === 1 ? [...labels.keys()][0] : undefined;
          if (path) raw.file = await copyIntoImages(deckId, join(deckDir(deckId), path));
          element = normalizeElement(raw);
          if (!element) {
            result.failed.push(`${describeOp(op, new Map())}: the element is incomplete (an image needs an attached file)`);
            tick();
            continue;
          }
        }
        let touchedSlides = 0;
        await mutateDeck(deckId, (d) => {
          for (const s of d.slides) {
            if (!targetIds.has(s.id) || s.locked) continue;
            const before = structuredClone(s);
            if (op.type === "add_element" && element) {
              s.elements = [...(s.elements ?? []), { ...element, id: crypto.randomUUID().replace(/-/g, "").slice(0, 10) }];
            } else if (op.type === "remove_element") {
              const t = op.target.toLowerCase();
              s.elements = (s.elements ?? []).filter((e) => e.id !== op.target && !(t && e.text.toLowerCase().includes(t)));
              if (!s.elements.length) delete s.elements;
            } else {
              const hidden = new Set(s.design?.hidden ?? []);
              if (op.type === "hide_part") hidden.add(op.target);
              else hidden.delete(op.target);
              const design = normalizeDesign({ ...(s.design ?? emptyDesign()), hidden: [...hidden] });
              if (design) s.design = design;
              else delete s.design;
            }
            const diff = describeSlideDiff(before, s);
            if (diff === "no visible change") continue;
            touchedSlides++;
            const ids = logDeckEntry(s, describeOp(op, new Map()), null, []);
            s.comments = s.comments.map((c) => (ids.includes(c.id) ? { ...c, diff } : c));
          }
        });
        if (touchedSlides) result.done.push(`${describeOp(op, new Map())} (${touchedSlides} slide${touchedSlides > 1 ? "s" : ""})`);
        else result.warnings.push(`${describeOp(op, new Map())}: nothing matched`);
        tick();
      }

      const material = edits.length || inserted.length ? await sourceMaterial(ctx) : "";
      const work = [...inserted.map((w) => ({ ...w, isNew: true })), ...edits.map((w) => ({ ...w, isNew: false }))];
      let next = 0;
      let outOfCredits = false;
      const lanes = Array.from({ length: Math.min(2, work.length) }, async () => {
        while (next < work.length) {
          const w = work[next++]!;
          if (outOfCredits) {
            result.failed.push(`${describeOp(w.op, new Map())}: skipped, out of AI credits`);
            if (w.isNew) await mutateDeck(deckId, (d) => void (d.slides = d.slides.filter((s) => s.id !== w.id)));
            tick();
            continue;
          }
          const attachments = w.op.attachments.map((l) => byLabel.get(l)).filter((p): p is string => Boolean(p));
          const text = w.isNew ? `Write this new slide from scratch (replace the placeholder title): ${w.op.instruction}` : w.op.instruction;
          const synthetic: SlideComment = { id: `deck-${crypto.randomUUID().slice(0, 8)}`, text, status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments, changes: null, diff: null, kind: "deck" };
          try {
            const live = (await requireDeck(deckId)).slides.find((s) => s.id === w.id);
            if (!live) throw new Error("slide no longer exists");
            if (live.locked) throw new Error("slide is locked");
            const before = structuredClone(live);
            const after = await rewriteSlide(ctx, w.id, material, { instruction: "", comments: [synthetic], after: (s, changes) => logDeckEntry(s, w.op.instruction, changes, attachments) });
            const slideNo = new Map((await requireDeck(deckId)).slides.map((s, i) => [s.id, i + 1]));
            const diff = describeSlideDiff(before, after);
            if (!w.isNew && (diff === "no visible change" || diff === "notes updated")) result.warnings.push(`slide ${w.op.slide}: unchanged, it most likely already matched the request. If something still looks wrong there, describe exactly what and apply again. (Asked: ${w.op.instruction})`);
            else result.done.push(`${describeOp(w.op, slideNo, w.id)} → ${diff}`);
          } catch (e) {
            if (isCreditsError(e)) outOfCredits = true;
            result.failed.push(`${describeOp(w.op, new Map())}: ${(e as Error).message}`);
            if (w.isNew) await mutateDeck(deckId, (d) => void (d.slides = d.slides.filter((s) => s.id !== w.id || s.title !== w.op.instruction.slice(0, 60))));
          }
          tick();
        }
      });
      await Promise.all(lanes);
    } finally {
      await flushUsage(ctx).catch(() => {});
      const at = new Date().toISOString();
      const ids = new Set(comments.map((c) => c.id));
      const diff = [...result.done.map((d) => `✓ ${d}`), ...result.warnings.map((w) => `⚠ ${w}`), ...result.failed.map((f) => `✗ ${f}`)].join("\n") || null;
      await mutateDeck(deckId, (d) => {
        syncOutline(d);
        d.comments = d.comments.map((c) => (ids.has(c.id) ? { ...c, status: "applied", appliedAt: at, changes: result.summary || null, diff } : c));
        d.error = result.failed.length ? `${result.failed.length} deck change(s) failed: ${result.failed[0]!.slice(0, 300)}` : result.warnings.length ? `${result.warnings.length} slide(s) were left unchanged because they already matched your deck comment; see its history for details` : null;
      });
    }
    return result;
  });
}

export function openDeckComments(deck: Deck): SlideComment[] {
  return deck.comments.filter((c) => c.status === "open");
}
