import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../src/config.ts";
import { closeDb, db } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";

type Found = { id: string; label: string; styleId?: string };

function parseArgs(argv: string[]) {
  const email = argv[argv.indexOf("--email") + 1];
  if (argv.indexOf("--email") < 0 || !email || email.startsWith("--")) throw new Error("Usage: bun scripts/assign-legacy-data.ts --email <owner-email> [--apply]");
  return { email: email.trim().toLowerCase(), apply: argv.includes("--apply") };
}

async function readJson(path: string): Promise<Record<string, any> | null> {
  const file = Bun.file(path);
  return (await file.exists()) ? ((await file.json()) as Record<string, any>) : null;
}

async function scan(root: string, metaFile: string, labelKey: string): Promise<Found[]> {
  let ids: string[] = [];
  try {
    ids = await readdir(root);
  } catch {
    return [];
  }
  const found: Found[] = [];
  for (const id of ids) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    const meta = await readJson(join(root, id, metaFile));
    if (meta) found.push({ id, label: String(meta[labelKey] ?? id), styleId: typeof meta.styleId === "string" ? meta.styleId : undefined });
  }
  return found;
}

async function main() {
  const { email, apply } = parseArgs(process.argv.slice(2));
  await migrate();
  const sql = db();
  const [owner] = await sql`
    select u.id as user_id, w.id as workspace_id
    from users u
    join workspace_members m on m.user_id = u.id
    join workspaces w on w.id = m.workspace_id and w.kind = 'personal'
    where lower(u.email) = ${email}`;
  if (!owner) throw new Error(`No account for ${email}. Sign up in the app first.`);

  const decks = await scan(join(config.dataDir, "decks"), "deck.json", "title");
  const styles = await scan(join(config.dataDir, "styles"), "meta.json", "name");
  const knownDecks = new Set((await sql`select id from decks`).map((r: { id: string }) => r.id));
  const knownStyles = new Set((await sql`select id from brand_styles`).map((r: { id: string }) => r.id));
  const newDecks = decks.filter((d) => !knownDecks.has(d.id));
  const newStyles = styles.filter((s) => !knownStyles.has(s.id));

  console.log(`${apply ? "Assigning" : "Would assign"} ${newStyles.length} style(s) and ${newDecks.length} deck(s) to ${email} (${decks.length - newDecks.length + styles.length - newStyles.length} already owned, left untouched)`);
  for (const s of newStyles) console.log(`  style ${s.id}  ${s.label}`);
  for (const d of newDecks) console.log(`  deck  ${d.id}  ${d.label}`);

  if (!apply) {
    console.log("Dry run. Add --apply to write the ownership rows. No files are moved or changed.");
    return;
  }
  await sql.begin(async (tx) => {
    for (const s of newStyles) await tx`insert into brand_styles (id, workspace_id, created_by, name) values (${s.id}, ${owner.workspace_id}, ${owner.user_id}, ${s.label}) on conflict (id) do nothing`;
    for (const d of newDecks) await tx`insert into decks (id, workspace_id, created_by, title, style_id) values (${d.id}, ${owner.workspace_id}, ${owner.user_id}, ${d.label}, ${d.styleId ?? null}) on conflict (id) do nothing`;
  });
  console.log("Done.");
}

try {
  await main();
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
