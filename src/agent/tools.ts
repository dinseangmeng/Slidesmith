import { join } from "node:path";
import type { ToolSpec } from "../ai/openrouter.ts";
import { exportDeck } from "../export/index.ts";
import { listStyles } from "../store.ts";
import { LAYOUT_IDS, type LayoutId } from "../types.ts";
import { describeSlideDiff } from "../deck/diff.ts";
import { loadContext, measurements, mergeDesign, rewriteSlide, sourceMaterial, type Ctx } from "../deck/generate.ts";
import { copyIntoImages, generateImagesCore, reviseImageCore } from "../deck/images.ts";
import { compactSlideForPlan, historyBlock, rulesBrief, slideForPrompt, slideProblems, styleBrief } from "../deck/prompts.ts";
import { blankSlideFor, emptyDesign, HIDEABLE, normalizeDesign, normalizeElement } from "../deck/schema.ts";
import { deckDir, mutateDeck, requireDeck, restyleDeck } from "../deck/store.ts";
import type { Deck, OutlineItem, Slide, SlideComment } from "../deck/types.ts";
import { renderSlidePng } from "./render.ts";

export type ToolResult = { text: string; image?: { label: string; dataUrl: string } };

export type AgentRun = {
  deckId: string;
  ctx: Ctx;
  material: string | null;
  attachments: Map<string, string>;
  origin: string;
  changedSlides: Set<string>;
};

const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: "object", additionalProperties: false, properties, required });
const int = { type: "integer" };
const str = { type: "string" };
const slideList = { type: "array", items: int, description: "Slide numbers; empty array = every slide" };

const DESIGN_DESCRIPTION =
  "Design values, each optional: textPosition/textAlign (left|center|right|default), overlay (none|dark-scrim|light-scrim|side-panel|default), titleColor/textColor/background/decorColor (primary|secondary|accent|text|mutedText|white|black|default), decor (hide|show), pageNumber (top-left|top-right|bottom-left|bottom-right|none), styleLogo (hide|show), sizes {fontScales:[{element,scale}], cardColumns (-1 auto), cardHeight (px, -1 fill), boxes:[{element,x,y,w,h}] in canvas px (-1 keeps a value), reset (fonts|boxes|all)}.";

export const TOOL_SPECS: ToolSpec[] = [
  { type: "function", function: { name: "deck_overview", description: "Compact view of the whole deck: every slide's layout, title, content, design, free elements, pictures and detected problems. Call it first, and again after structural changes (slide numbers change when slides are added, deleted or moved).", parameters: obj({}) } },
  { type: "function", function: { name: "read_sources", description: "Read the author's source documents for this deck (uploaded files, pasted text, Meeting Notes; long sources are summarized). Use it before building or rewriting slides from the sources, so you can give the writer concrete facts and decide the slide structure.", parameters: obj({}) } },
  { type: "function", function: { name: "read_slide", description: "Full detail of one slide: content, exact element boxes in px, font sizes, free elements, deleted parts, picture state, detected problems and the slide's revision history.", parameters: obj({ slide: int }) } },
  { type: "function", function: { name: "view_slide", description: "Render the slide exactly as the author sees it and look at the screenshot. Use it to check the result of visual changes (overlaps, overflow, wrong logos, empty areas). Costs time, so only view slides you changed or need to inspect.", parameters: obj({ slide: int }) } },
  {
    type: "function",
    function: {
      name: "edit_slide",
      description:
        "Send one slide to the writer agent (the text model). It rewrites the slide following your instruction and can change text, layout (any of: " +
        LAYOUT_IDS.join(", ") +
        "), cards and card icons, charts, tables, the picture (regenerate, edit the current one, use an attachment), design, sizes and positions, free elements and deleted parts. Write a complete, precise, self-contained instruction: the writer sees only this slide and your instruction. Returns what actually changed and remaining problems.",
      parameters: obj({ slide: int, instruction: str, attachments: { type: "array", items: str, description: "Attachment labels like A1 the writer needs" } }),
    },
  },
  { type: "function", function: { name: "set_design", description: "Apply design values directly to slides without rewriting them (instant, no AI cost). " + DESIGN_DESCRIPTION, parameters: obj({ slides: slideList, design: { type: "object", description: DESIGN_DESCRIPTION } }) } },
  {
    type: "function",
    function: {
      name: "add_element",
      description: "Add a free element on slides: kind text|image|shape; x,y,w,h in canvas px (1280×720, or 960×720 for 4:3); text, fontSize (pt), color, bold, align; shape rect|rounded|ellipse|line, fill, stroke, strokeWidth, opacity, behind (true = behind the layout content); attachment label for an image.",
      parameters: obj({ slides: slideList, element: { type: "object" } }),
    },
  },
  { type: "function", function: { name: "remove_element", description: "Remove free elements from slides by element id or by text they contain.", parameters: obj({ slides: slideList, target: str }) } },
  { type: "function", function: { name: "hide_parts", description: "Delete layout parts on slides (title, subtitle, kicker, body, bullets, colA, colB, number, numberLabel, numberCaption, quote, quoteAuthor, chart, table, timeline, image). show=true brings them back.", parameters: obj({ slides: slideList, parts: { type: "array", items: str }, show: { type: "boolean" } }) } },
  { type: "function", function: { name: "insert_slide", description: "Insert a new slide after slide number `after` (0 = first) with a layout, then the writer fills it following the instruction.", parameters: obj({ after: int, layout: { type: "string", enum: [...LAYOUT_IDS] }, instruction: str }) } },
  { type: "function", function: { name: "delete_slide", description: "Delete one slide.", parameters: obj({ slide: int }) } },
  { type: "function", function: { name: "move_slide", description: "Move a slide so it comes right after slide number `after` (0 = first).", parameters: obj({ slide: int, after: int }) } },
  {
    type: "function",
    function: {
      name: "edit_image",
      description: "Send an image job to the image agent. card = card number (1-based) for a card icon, 0 for the slide's main picture. mode edit = start from the current image and change only what the instruction says; new = a fresh image from the instruction. Card icons that are brand logos come from the official logo library automatically when the card's icon says '<Brand> logo'.",
      parameters: obj({ slide: int, card: int, instruction: str, mode: { type: "string", enum: ["edit", "new"] } }),
    },
  },
  { type: "function", function: { name: "generate_missing_images", description: "Generate every missing picture and card icon on the given slides.", parameters: obj({ slides: slideList }) } },
  { type: "function", function: { name: "list_styles", description: "List the learned styles the deck can switch to.", parameters: obj({}) } },
  { type: "function", function: { name: "restyle_deck", description: "Switch the whole deck to another learned style.", parameters: obj({ styleId: str }) } },
  { type: "function", function: { name: "rename_deck", description: "Change the deck title.", parameters: obj({ title: str }) } },
  { type: "function", function: { name: "export_deck", description: "Export the deck as pptx or pdf and return the download link.", parameters: obj({ format: { type: "string", enum: ["pptx", "pdf"] } }) } },
];

const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

function slideAt(deck: Deck, n: number): Slide {
  const s = deck.slides[n - 1];
  if (!s) throw new Error(`Slide ${n} does not exist (the deck has ${deck.slides.length} slides)`);
  return s;
}

function targets(deck: Deck, slides: unknown): Slide[] {
  const list = Array.isArray(slides) ? slides.map(Number).filter((n) => Number.isInteger(n)) : [];
  return list.length ? list.map((n) => slideAt(deck, n)) : deck.slides;
}

function syncOutline(d: Deck) {
  const existing = new Map(d.outline.map((o) => [o.id, o]));
  d.outline = d.slides.map<OutlineItem>((s) => existing.get(s.id) ?? { id: s.id, layout: s.layout, title: s.title, keyPoints: s.bullets.slice(0, 5), needsImage: Boolean(s.image) });
}

function logEntry(slide: Slide, text: string, changes: string | null, diff: string | null): void {
  const at = new Date().toISOString();
  slide.comments = [...slide.comments, { id: newId(), text: `Assistant: ${text}`, status: "applied", createdAt: at, appliedAt: at, attachments: [], changes, diff, kind: "instruction" }];
}

async function material(run: AgentRun): Promise<string> {
  if (run.material === null) run.material = await sourceMaterial(run.ctx);
  return run.material;
}

function report(n: number, before: Slide, after: Slide): string {
  const problems = slideProblems(after);
  return `slide ${n}: ${describeSlideDiff(before, after)}${problems.length ? `\nProblems now: ${problems.join(" ")}` : "\nNo detected problems."}`;
}

export async function runTool(run: AgentRun, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const deck = await requireDeck(run.deckId);
  switch (name) {
    case "deck_overview": {
      const lines = deck.slides.map((s, i) => JSON.stringify(compactSlideForPlan(s, i + 1)));
      return {
        text: [
          `Deck "${deck.title}" · ${deck.slides.length} slides · language ${deck.language} · aspect ${deck.aspect} · style ${deck.styleId}`,
          `Style: ${JSON.stringify(styleBrief(run.ctx.profile))}`,
          ...(rulesBrief(run.ctx.profile) ? [`Design rules: ${JSON.stringify(rulesBrief(run.ctx.profile))}`] : []),
          `Palette: ${JSON.stringify(run.ctx.profile.palette)}`,
          `Sources: ${deck.sources.length ? deck.sources.map((x) => `${x.file} (${x.kind}, ${x.chars} chars)`).join("; ") : "none"}`,
          deck.audience || deck.goal || deck.instructions ? `Brief: ${[deck.audience && `audience ${deck.audience}`, deck.goal && `goal ${deck.goal}`, deck.instructions && `instructions ${deck.instructions}`].filter(Boolean).join(" · ")}` : "Brief: none",
          `Attachments from the author: ${run.attachments.size ? [...run.attachments.keys()].join(", ") : "none"}`,
          "Slides:",
          ...lines,
        ].join("\n"),
      };
    }
    case "read_sources": {
      const text = await material(run);
      return { text: text.slice(0, 60000) };
    }
    case "read_slide": {
      const n = Number(args.slide);
      const s = slideAt(deck, n);
      const m = measurements(s, run.ctx.profile, deck.aspect);
      const image = s.image ? `Picture: ${s.image.file ? "present" : "missing"} (${s.image.status}), prompt "${s.image.prompt}", ${s.image.history.length} earlier version(s)` : "Picture: this layout has no picture slot";
      const cardImages = s.cards.map((c, i) => `card ${i + 1} icon "${c.icon ?? ""}": ${c.image?.file ? `present (${c.image.model ?? ""})` : "none"}`);
      const problems = slideProblems(s);
      return {
        text: [
          `Slide ${n} of ${deck.slides.length}: ${JSON.stringify(slideForPrompt(s))}`,
          `Design: ${JSON.stringify(s.design ?? "style default")}`,
          m.text,
          image,
          ...(cardImages.length ? [cardImages.join("; ")] : []),
          problems.length ? `Detected problems: ${problems.join(" ")}` : "Detected problems: none",
          historyBlock(s.comments),
        ].join("\n"),
      };
    }
    case "view_slide": {
      const n = Number(args.slide);
      slideAt(deck, n);
      const png = await renderSlidePng(run.deckId, n, run.origin);
      return { text: `Screenshot of slide ${n} attached below.`, image: { label: `Screenshot of slide ${n}`, dataUrl: `data:image/jpeg;base64,${Buffer.from(png).toString("base64")}` } };
    }
    case "edit_slide": {
      const n = Number(args.slide);
      const s = slideAt(deck, n);
      if (s.locked) return { text: `slide ${n} is locked by the author; not changed` };
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) throw new Error("instruction is required");
      const labels = Array.isArray(args.attachments) ? args.attachments.map((a) => String(a).toUpperCase()) : [];
      const paths = labels.map((l) => run.attachments.get(l)).filter((p): p is string => Boolean(p));
      const before = structuredClone(s);
      const synthetic: SlideComment = { id: `agent-${newId()}`, text: instruction, status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments: paths, changes: null, diff: null, kind: "instruction" };
      let summary: string | null = null;
      const after = await rewriteSlide(run.ctx, s.id, await material(run), {
        instruction: "",
        comments: [synthetic],
        after: (slide, changes) => {
          summary = changes;
          const id = newId();
          const at = new Date().toISOString();
          slide.comments = [...slide.comments, { id, text: `Assistant: ${instruction}`, status: "applied", createdAt: at, appliedAt: at, attachments: paths, changes, diff: null, kind: "instruction" }];
          return [id];
        },
      });
      run.changedSlides.add(s.id);
      return { text: `${report(n, before, after)}\nWriter's own summary (may be inaccurate, trust the facts above): ${summary ?? "none"}` };
    }
    case "set_design": {
      const list = targets(deck, args.slides);
      const patch = (args.design && typeof args.design === "object" ? args.design : {}) as Record<string, unknown>;
      const designs = new Map<string, ReturnType<typeof normalizeDesign>>();
      for (const s of list) {
        if (s.locked) continue;
        const m = measurements(s, run.ctx.profile, deck.aspect);
        designs.set(s.id, await mergeDesign(run.deckId, s.design ?? null, patch, new Map(), new Map(), "", m.boxes));
      }
      const lines: string[] = [];
      await mutateDeck(run.deckId, (d) => {
        d.slides.forEach((s, i) => {
          if (!designs.has(s.id)) return;
          const before = structuredClone(s);
          const design = designs.get(s.id) ?? null;
          if (design) s.design = design;
          else delete s.design;
          s.fit = undefined;
          const diff = describeSlideDiff(before, s);
          if (diff !== "no visible change") {
            logEntry(s, `design ${JSON.stringify(patch)}`, null, diff);
            run.changedSlides.add(s.id);
          }
          lines.push(`slide ${i + 1}: ${diff}`);
        });
      });
      return { text: lines.join("\n") || "no slides changed" };
    }
    case "add_element": {
      const list = targets(deck, args.slides);
      const raw: Record<string, unknown> = { ...((args.element ?? {}) as Record<string, unknown>), id: "" };
      const label = String(raw.attachment ?? "").toUpperCase();
      const path = label ? run.attachments.get(label) : undefined;
      if (path) raw.file = await copyIntoImages(run.deckId, join(deckDir(run.deckId), path));
      const element = normalizeElement(raw);
      if (!element) throw new Error("element is incomplete (an image needs an attachment label)");
      const ids = new Set(list.filter((s) => !s.locked).map((s) => s.id));
      await mutateDeck(run.deckId, (d) => {
        for (const s of d.slides) {
          if (!ids.has(s.id)) continue;
          const before = structuredClone(s);
          s.elements = [...(s.elements ?? []), { ...element, id: newId() }];
          logEntry(s, `add ${element.kind}`, null, describeSlideDiff(before, s));
          run.changedSlides.add(s.id);
        }
      });
      return { text: `added ${element.kind} (${element.x},${element.y} ${element.w}×${element.h}) on ${ids.size} slide(s)` };
    }
    case "remove_element": {
      const target = String(args.target ?? "").trim();
      if (!target) throw new Error("target is required");
      const ids = new Set(targets(deck, args.slides).filter((s) => !s.locked).map((s) => s.id));
      let removed = 0;
      await mutateDeck(run.deckId, (d) => {
        for (const s of d.slides) {
          if (!ids.has(s.id) || !s.elements?.length) continue;
          const before = s.elements.length;
          s.elements = s.elements.filter((e) => e.id !== target && !(e.text && e.text.toLowerCase().includes(target.toLowerCase())));
          if (s.elements.length !== before) {
            removed += before - s.elements.length;
            logEntry(s, `remove element "${target}"`, null, `removed ${before - s.elements.length} element(s)`);
            run.changedSlides.add(s.id);
          }
          if (!s.elements.length) delete s.elements;
        }
      });
      return { text: `removed ${removed} element(s)` };
    }
    case "hide_parts": {
      const parts = (Array.isArray(args.parts) ? args.parts.map(String) : []).filter((p) => HIDEABLE.test(p));
      if (!parts.length) throw new Error("parts must name layout parts");
      const show = args.show === true;
      const ids = new Set(targets(deck, args.slides).filter((s) => !s.locked).map((s) => s.id));
      const lines: string[] = [];
      await mutateDeck(run.deckId, (d) => {
        d.slides.forEach((s, i) => {
          if (!ids.has(s.id)) return;
          const hidden = new Set(s.design?.hidden ?? []);
          for (const p of parts) show ? hidden.delete(p) : hidden.add(p);
          const before = structuredClone(s);
          const design = normalizeDesign({ ...(s.design ?? emptyDesign()), hidden: [...hidden] });
          if (design) s.design = design;
          else delete s.design;
          const diff = describeSlideDiff(before, s);
          if (diff !== "no visible change") {
            logEntry(s, `${show ? "show" : "delete"} ${parts.join(", ")}`, null, diff);
            run.changedSlides.add(s.id);
          }
          lines.push(`slide ${i + 1}: ${diff}`);
        });
      });
      return { text: lines.join("\n") };
    }
    case "insert_slide": {
      const after = Math.max(0, Math.min(deck.slides.length, Number(args.after) || 0));
      const layout = (LAYOUT_IDS as readonly string[]).includes(String(args.layout)) ? (args.layout as LayoutId) : "bullets";
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) throw new Error("instruction is required");
      const blank = blankSlideFor(layout, deck.aspect);
      blank.title = instruction.slice(0, 60);
      await mutateDeck(run.deckId, (d) => {
        d.slides.splice(after, 0, blank);
        syncOutline(d);
      });
      const before = structuredClone(blank);
      const written = await rewriteSlide(run.ctx, blank.id, await material(run), {
        instruction: "",
        comments: [{ id: `agent-${newId()}`, text: `Write this new slide from scratch (replace the placeholder title): ${instruction}`, status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments: [], changes: null, diff: null, kind: "instruction" }],
      });
      run.changedSlides.add(blank.id);
      return { text: `inserted as slide ${after + 1}; ${report(after + 1, before, written)}` };
    }
    case "delete_slide": {
      const n = Number(args.slide);
      const s = slideAt(deck, n);
      if (s.locked) return { text: `slide ${n} is locked by the author; not deleted` };
      await mutateDeck(run.deckId, (d) => {
        d.slides = d.slides.filter((x) => x.id !== s.id);
        syncOutline(d);
      });
      return { text: `deleted slide ${n} ("${s.title}"); the deck now has ${deck.slides.length - 1} slides and later slides moved up by one` };
    }
    case "move_slide": {
      const n = Number(args.slide);
      const s = slideAt(deck, n);
      const afterSlide = Number(args.after) || 0;
      const anchorId = afterSlide ? slideAt(deck, afterSlide).id : null;
      let position = 0;
      await mutateDeck(run.deckId, (d) => {
        const from = d.slides.findIndex((x) => x.id === s.id);
        const [moved] = d.slides.splice(from, 1);
        const anchor = anchorId ? d.slides.findIndex((x) => x.id === anchorId) : -1;
        d.slides.splice(anchor + 1, 0, moved!);
        position = anchor + 2;
        syncOutline(d);
      });
      return { text: `slide "${s.title}" is now slide ${position}` };
    }
    case "edit_image": {
      const n = Number(args.slide);
      const s = slideAt(deck, n);
      const card = Number(args.card) > 0 ? Number(args.card) - 1 : null;
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) throw new Error("instruction is required");
      const outcome = await reviseImageCore(run.deckId, s.id, { instruction, card, mode: args.mode === "new" ? "new" : "edit" });
      run.changedSlides.add(s.id);
      const after = (await requireDeck(run.deckId)).slides.find((x) => x.id === s.id);
      const err = card === null ? after?.image?.error : after?.cards[card]?.image?.error;
      return { text: `image job on slide ${n}${card === null ? "" : ` card ${card + 1}`}: ${outcome}${err ? ` (${err})` : ""}. View the slide to check it.` };
    }
    case "generate_missing_images": {
      const ids = targets(deck, args.slides).map((s) => s.id);
      const r = await generateImagesCore(run.deckId, { slideIds: ids });
      ids.forEach((id) => run.changedSlides.add(id));
      return { text: `generated ${r.generated}, cached ${r.cached}, failed ${r.failed}, skipped ${r.skipped}` };
    }
    case "list_styles": {
      const styles = (await listStyles()).filter((s) => s.status === "analyzed" || s.status === "ingested");
      return { text: styles.map((s) => `${s.id}: ${s.name}${s.id === deck.styleId ? " (current)" : ""}`).join("\n") || "no styles" };
    }
    case "restyle_deck": {
      await restyleDeck(run.deckId, String(args.styleId ?? ""), { insideJob: true });
      run.ctx = await loadContext(run.deckId, run.ctx.model);
      return { text: `deck restyled with ${args.styleId}` };
    }
    case "rename_deck": {
      const title = String(args.title ?? "").trim();
      if (!title) throw new Error("title is required");
      await mutateDeck(run.deckId, (d) => void (d.title = title));
      return { text: `deck renamed to "${title}"` };
    }
    case "export_deck": {
      const format = args.format === "pdf" ? "pdf" : "pptx";
      const res = await exportDeck(run.deckId, format, { origin: run.origin });
      return { text: `exported ${format}: ${res.url}` };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}
