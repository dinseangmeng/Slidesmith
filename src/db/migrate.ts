import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { db } from "./client.ts";

const migrationsDir = join(import.meta.dir, "migrations");

export async function migrate(): Promise<string[]> {
  const sql = db();
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql`select name from schema_migrations`).map((r: { name: string }) => r.name));
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const text = await Bun.file(join(migrationsDir, file)).text();
    let applying = false;
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(7312001)`;
      if ((await tx`select 1 from schema_migrations where name = ${file}`).length) return;
      applying = true;
      await tx.unsafe(text);
      await tx`insert into schema_migrations (name) values (${file})`;
    });
    if (!applying) continue;
    ran.push(file);
  }
  return ran;
}

if (import.meta.main) {
  const ran = await migrate();
  console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Database is up to date");
  process.exit(0);
}
