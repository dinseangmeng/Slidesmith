import { basename } from "node:path";
import { config } from "./config.ts";
import { createStyle, getStyle, listStyles, processStyle } from "./store.ts";
import { deckCommand } from "./deck/cli.ts";

const VALUE_FLAGS = ["name", "model", "style", "title", "lang", "slides", "audience", "goal", "instructions", "text", "notes", "aspect", "format", "slide", "instruction", "layout", "image"];

export function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--") && VALUE_FLAGS.includes(key)) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { flags, positional };
}

const usage = `Usage:
  bun src/cli.ts ingest --name "My style" file1.pdf file2.pptx [--no-ai] [--model deepseek/deepseek-v4.1-flash]
  bun src/cli.ts analyze <style-id> [--reingest] [--model ...]
  bun src/cli.ts list
  bun src/cli.ts show <style-id>
  bun src/cli.ts deck new --style <style-id> --title "..." [--lang km+en] [--slides 10] [--aspect 16:9] [--audience ...] [--goal ...] [--instructions ...] [--text "..."] [--notes summary.md] [--no-outline] [source files...]
  bun src/cli.ts deck outline <deck-id> [--instructions ...]
  bun src/cli.ts deck write <deck-id>
  bun src/cli.ts deck images <deck-id> [--force]
  bun src/cli.ts deck comment <deck-id> [--slide <number>] --text "what to change" [--image photo.jpg]  (no --slide: whole deck)
  bun src/cli.ts deck apply-comments <deck-id>
  bun src/cli.ts deck export <deck-id> [--pptx | --pdf]
  bun src/cli.ts deck list | show <deck-id>`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  const ai = !flags["no-ai"] && Boolean(config.openrouter.apiKey);
  const model = typeof flags.model === "string" ? flags.model : undefined;

  if (cmd === "ingest") {
    if (!positional.length) throw new Error(usage);
    const name = typeof flags.name === "string" ? flags.name : basename(positional[0]!).replace(/\.[^.]+$/, "");
    const meta = await createStyle(name, positional.map((p) => ({ name: basename(p), path: p })));
    console.log(`Created ${meta.id}, processing ${meta.sources.length} file(s) ${ai ? `with ${model ?? config.openrouter.styleModel}` : "without AI"}...`);
    const done = await processStyle(meta.id, { ai, model });
    await report(done.id);
    return;
  }

  if (cmd === "analyze") {
    const id = positional[0];
    if (!id) throw new Error(usage);
    const done = await processStyle(id, { ai, model, reingest: Boolean(flags.reingest) });
    await report(done.id);
    return;
  }

  if (cmd === "deck") {
    await deckCommand(positional, flags, model);
    return;
  }

  if (cmd === "list") {
    for (const s of await listStyles()) console.log(`${s.id}\t${s.status}\t${s.name}\t${s.sources.join(", ")}`);
    return;
  }

  if (cmd === "show") {
    const rec = positional[0] ? await getStyle(positional[0]) : null;
    if (!rec) throw new Error("Style not found");
    console.log(JSON.stringify(rec.profile ?? rec.meta, null, 2));
    return;
  }

  console.log(usage);
}

async function report(id: string) {
  const rec = await getStyle(id);
  if (!rec) return;
  const { meta, profile } = rec;
  console.log(`\nStatus: ${meta.status}${meta.error ? ` - ${meta.error}` : ""}`);
  for (const w of meta.warnings) console.log(`Warning: ${w}`);
  if (profile) {
    console.log(`Palette: ${Object.entries(profile.palette).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    console.log(`Fonts: ${profile.fonts.heading} / ${profile.fonts.body}${profile.fonts.khmerHeading ? `, Khmer ${profile.fonts.khmerHeading} / ${profile.fonts.khmerBody}` : ""}`);
    console.log(`Layouts: ${profile.layouts.map((l) => l.id).join(", ")}`);
    if (profile.logo.file) console.log(`Logo: ${profile.logo.file} (${profile.logo.position})`);
    console.log(`Profile: ${config.dataDir}/styles/${id}/profile.json`);
  }
  if (meta.status === "failed") process.exitCode = 1;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
