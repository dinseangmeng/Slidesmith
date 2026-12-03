import { basename } from "node:path";
import { config } from "../config.ts";
import { exportDeck } from "../export/index.ts";
import { applyDeckComments, generateOutline, writeSlides } from "./generate.ts";
import { applyWholeDeckComments } from "./deckComments.ts";
import { generateDeckImages, saveAttachment } from "./images.ts";
import { createDeck, getDeck, listDecks, mutateDeck, onDeckEvent } from "./store.ts";
import type { Deck } from "./types.ts";

type Flags = Record<string, string | boolean>;

const text = (flags: Flags, key: string) => (typeof flags[key] === "string" ? (flags[key] as string) : undefined);

function watchProgress(id: string): () => void {
  return onDeckEvent(id, (e) => {
    if (e.type === "progress") process.stdout.write(`\r${e.stage}: ${e.done}/${e.total}   `);
    if (e.type === "image" && e.status === "failed") console.log(`\nimage failed on slide ${e.slideId}: ${e.error}`);
  });
}

function summarize(deck: Deck) {
  console.log(`\n${deck.id}  ${deck.status}${deck.error ? ` - ${deck.error}` : ""}`);
  console.log(`"${deck.title}" · ${deck.language} · ${deck.aspect} · style ${deck.styleId}`);
  if (deck.outline.length && !deck.slides.length) deck.outline.forEach((o, i) => console.log(`  ${String(i + 1).padStart(2)}. [${o.layout}] ${o.title}${o.needsImage ? " (image)" : ""}`));
  deck.slides.forEach((s, i) => {
    const open = s.comments.filter((c) => c.status === "open").length;
    console.log(`  ${String(i + 1).padStart(2)}. [${s.layout}] ${s.title}${s.image ? ` · image ${s.image.status}` : ""}${open ? ` · ${open} open comment(s)` : ""}`);
  });
  for (const issue of deck.issues.slice(0, 20)) console.log(`  issue: ${issue}`);
  if (deck.issues.length > 20) console.log(`  … ${deck.issues.length - 20} more issues`);
  if (deck.usage.calls) console.log(`  usage: ${deck.usage.calls} calls, ${deck.usage.promptTokens + deck.usage.completionTokens} tokens, $${deck.usage.cost.toFixed(4)}`);
  if (deck.status === "failed") process.exitCode = 1;
}

async function must(id: string | undefined): Promise<Deck> {
  if (!id) throw new Error("Deck id required");
  const deck = await getDeck(id);
  if (!deck) throw new Error(`Deck not found: ${id}`);
  return deck;
}

export async function deckCommand(positional: string[], flags: Flags, model: string | undefined) {
  const [sub, ...args] = positional;

  if (sub === "new") {
    const title = text(flags, "title");
    const styleId = text(flags, "style");
    if (!title || !styleId) throw new Error('Usage: deck new --style <id> --title "..." [files...]');
    const deck = await createDeck(
      {
        title,
        styleId,
        language: text(flags, "lang"),
        aspect: text(flags, "aspect"),
        slideCount: text(flags, "slides"),
        audience: text(flags, "audience"),
        goal: text(flags, "goal"),
        instructions: text(flags, "instructions"),
        text: text(flags, "text"),
        sourcePath: text(flags, "notes"),
      },
      args.map((p) => ({ name: basename(p), path: p })),
    );
    console.log(`Created ${deck.id} with ${deck.sources.length} source(s), ${deck.sources.reduce((n, s) => n + s.chars, 0)} characters`);
    if (flags["no-outline"] || !config.openrouter.apiKey) {
      if (!config.openrouter.apiKey) console.log("No AI key, skipping the outline.");
      summarize(deck);
      return;
    }
    const off = watchProgress(deck.id);
    const outlined = await generateOutline(deck.id, { model });
    off();
    summarize(outlined);
    console.log(`\nReview the outline, then run: bun src/cli.ts deck write ${deck.id}`);
    return;
  }

  if (sub === "outline") {
    const deck = await must(args[0]);
    const off = watchProgress(deck.id);
    const result = await generateOutline(deck.id, { model, instructions: text(flags, "instructions") });
    off();
    summarize(result);
    return;
  }

  if (sub === "write") {
    const deck = await must(args[0]);
    const off = watchProgress(deck.id);
    const result = await writeSlides(deck.id, { model });
    off();
    summarize(result);
    return;
  }

  if (sub === "images") {
    const deck = await must(args[0]);
    const off = watchProgress(deck.id);
    const result = await generateDeckImages(deck.id, { force: Boolean(flags.force), model });
    off();
    console.log(`\ngenerated ${result.generated}, cached ${result.cached}, failed ${result.failed}, skipped ${result.skipped}`);
    summarize(await must(deck.id));
    return;
  }

  if (sub === "comment") {
    const deck = await must(args[0]);
    const slideFlag = text(flags, "slide");
    const n = Number(slideFlag);
    const body = text(flags, "text") ?? args.slice(1).join(" ");
    const imagePath = text(flags, "image");
    if ((slideFlag !== undefined && (!Number.isInteger(n) || n < 1 || n > deck.slides.length)) || (!body.trim() && !imagePath)) throw new Error('Usage: deck comment <deck-id> [--slide <number>] --text "what to change" [--image photo.jpg]   (without --slide the comment is about the whole deck)');
    const attachments = imagePath ? [await saveAttachment(deck.id, { name: basename(imagePath), data: Bun.file(imagePath) })] : [];
    if (slideFlag === undefined) {
      await mutateDeck(deck.id, (d) => {
        d.comments.push({ id: crypto.randomUUID().replace(/-/g, "").slice(0, 10), text: body.trim(), status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments, changes: null, diff: null, kind: "comment" });
      });
      console.log(`Deck comment added. Apply with: bun src/cli.ts deck apply-comments ${deck.id}`);
      return;
    }
    await mutateDeck(deck.id, (d) => {
      d.slides[n - 1]!.comments.push({ id: crypto.randomUUID().replace(/-/g, "").slice(0, 10), text: body.trim(), status: "open", createdAt: new Date().toISOString(), appliedAt: null, attachments, changes: null, diff: null, kind: "comment" });
    });
    console.log(`Comment added to slide ${n}. Apply with: bun src/cli.ts deck apply-comments ${deck.id}`);
    return;
  }

  if (sub === "apply-comments") {
    const deck = await must(args[0]);
    const off = watchProgress(deck.id);
    const result = await applyDeckComments(deck.id, { model });
    console.log(`\napplied ${result.applied} slide comment(s)${result.failed.length ? `, ${result.failed.length} slide(s) failed` : ""}`);
    for (const f of result.failed) console.log(`  slide ${f.slideId}: ${f.error}`);
    if ((await must(deck.id)).comments.some((c) => c.status === "open")) {
      const plan = await applyWholeDeckComments(deck.id, { model });
      console.log(`\ndeck plan: ${plan.summary}`);
      for (const d of plan.done) console.log(`  ✓ ${d}`);
      for (const w of plan.warnings) console.log(`  ⚠ ${w}`);
      for (const f of plan.failed) console.log(`  ✗ ${f}`);
    }
    off();
    summarize(await must(deck.id));
    return;
  }

  if (sub === "export") {
    const deck = await must(args[0]);
    const format = flags.pdf || text(flags, "format") === "pdf" ? "pdf" : "pptx";
    const { file } = await exportDeck(deck.id, format);
    console.log(`${config.dataDir}/decks/${deck.id}/${file}`);
    return;
  }

  if (sub === "list") {
    for (const d of await listDecks()) console.log(`${d.id}\t${d.status}\t${d.slides.length || d.outline.length} slides\t${d.title}`);
    return;
  }

  if (sub === "show") {
    summarize(await must(args[0]));
    return;
  }

  throw new Error("Unknown deck command. Use new, outline, write, images, comment, apply-comments, export, list or show.");
}
