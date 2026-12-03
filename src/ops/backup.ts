import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../db/client.ts";
import { sendMail } from "../mail/mailer.ts";
import { decryptBytes, encryptBytes, importBackupKey, newBackupKey } from "./backupCrypto.ts";
import { backupStamp, compareCounts, COUNTED_TABLES, nextRunAt, stampsToKeep } from "./backupPlan.ts";

const BACKUP_DIR = process.env.BACKUP_DIR ?? "/backups";
const DATA_DIR = process.env.DATA_DIR ?? "/data";
const OFFSITE_INDEX = "index.json";

type Manifest = { stamp: string; createdAt: string; files: { name: string; size: number; sha256: string }[]; rowCounts: Record<string, number> };

function databaseUrl(): string {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

function urlForDatabase(name: string): string {
  const url = new URL(databaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

async function run(command: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${command[0]} failed (${code}): ${stderr.trim().slice(-400)}`);
  return stderr;
}

async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.update(value);
  }
  return hasher.digest("hex");
}

async function countRows(sql: ReturnType<typeof db>): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    const [row] = await sql.unsafe(`select count(*)::int as count from ${table}`);
    counts[table] = row.count;
  }
  return counts;
}

function offsite() {
  const endpoint = process.env.BACKUP_S3_ENDPOINT ?? "";
  const bucket = process.env.BACKUP_S3_BUCKET ?? "";
  const accessKeyId = process.env.BACKUP_S3_ACCESS_KEY_ID ?? "";
  const secretAccessKey = process.env.BACKUP_S3_SECRET_ACCESS_KEY ?? "";
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  const prefix = (process.env.BACKUP_S3_PREFIX ?? "slidesmith/").replace(/^\/+/, "");
  return { client: new Bun.S3Client({ endpoint, bucket, accessKeyId, secretAccessKey }), prefix };
}

async function startRun(kind: "backup" | "restore_test"): Promise<number> {
  const [row] = await db()`insert into backup_runs (kind) values (${kind}) returning id`;
  return Number(row.id);
}

async function finishRun(id: number, fields: { ok: boolean; name?: string; sizeBytes?: number; offsite?: string; detail?: unknown; error?: string }) {
  await db()`update backup_runs set finished_at = now(), ok = ${fields.ok}, name = ${fields.name ?? null}, size_bytes = ${fields.sizeBytes ?? null},
    offsite = ${fields.offsite ?? "not_configured"}, detail = ${JSON.stringify(fields.detail ?? {})}::text::jsonb, error = ${fields.error ?? null} where id = ${id}`;
}

async function alert(subject: string, text: string) {
  const recipients = [...new Set((process.env.BACKUP_ALERT_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean))];
  for (const to of recipients) await sendMail({ to, subject: `[Slidesmith] ${subject}`, text });
  console.error(`[backup] ${subject}: ${text}`);
}

async function localStamps(): Promise<string[]> {
  const names = await readdir(BACKUP_DIR).catch(() => [] as string[]);
  return names.filter((n) => /^manifest-\d{8}T\d{6}Z\.json$/.test(n)).map((n) => n.slice(9, -5));
}

async function pruneLocal(): Promise<string[]> {
  const stamps = await localStamps();
  const keep = stampsToKeep(stamps);
  const removed = stamps.filter((s) => !keep.has(s));
  for (const stamp of removed) {
    for (const name of [`pg-${stamp}.dump`, `data-${stamp}.tar.gz`, `manifest-${stamp}.json`]) await rm(join(BACKUP_DIR, name), { force: true });
  }
  return removed;
}

async function uploadOffsite(manifest: Manifest): Promise<{ status: string; pruned: string[] }> {
  const target = offsite();
  if (!target) return { status: "not_configured", pruned: [] };
  const keyText = process.env.BACKUP_ENCRYPTION_KEY ?? "";
  if (!keyText) throw new Error("BACKUP_ENCRYPTION_KEY is required before backups can leave the server");
  const key = await importBackupKey(keyText);
  for (const file of manifest.files) {
    const sealed = await encryptBytes(new Uint8Array(await Bun.file(join(BACKUP_DIR, file.name)).arrayBuffer()), key);
    await target.client.write(`${target.prefix}${manifest.stamp}/${file.name}.enc`, sealed);
  }
  await target.client.write(`${target.prefix}${manifest.stamp}/manifest.json`, JSON.stringify(manifest, null, 1));
  const indexFile = target.client.file(`${target.prefix}${OFFSITE_INDEX}`);
  const known: string[] = (await indexFile.exists()) ? ((await indexFile.json()) as string[]) : [];
  const stamps = [...new Set([...known, manifest.stamp])];
  const keep = stampsToKeep(stamps);
  const pruned = stamps.filter((s) => !keep.has(s));
  for (const stamp of pruned) {
    for (const name of [`pg-${stamp}.dump.enc`, `data-${stamp}.tar.gz.enc`, "manifest.json"]) await target.client.delete(`${target.prefix}${stamp}/${name}`).catch(() => {});
  }
  await indexFile.write(JSON.stringify(stamps.filter((s) => keep.has(s))));
  return { status: "uploaded", pruned };
}

export async function runBackup(now = new Date()): Promise<Manifest> {
  const stamp = backupStamp(now);
  let runId: number | null = null;
  try {
    runId = await startRun("backup");
    await mkdir(BACKUP_DIR, { recursive: true });
    const dumpName = `pg-${stamp}.dump`;
    const dumpPath = join(BACKUP_DIR, dumpName);
    let rowCounts: Record<string, number> = {};
    await db().begin(async (tx) => {
      await tx`set transaction isolation level repeatable read, read only`;
      const [snapshot] = await tx`select pg_export_snapshot() as id`;
      rowCounts = await countRows(tx);
      await run(["pg_dump", "--format=custom", "--compress=6", "--no-owner", "--no-privileges", `--snapshot=${snapshot.id}`, `--file=${dumpPath}.partial`, `--dbname=${databaseUrl()}`]);
    });
    await rename(`${dumpPath}.partial`, dumpPath);
    const dataName = `data-${stamp}.tar.gz`;
    await run(["tar", "--create", "--gzip", `--file=${join(BACKUP_DIR, dataName)}.partial`, `--directory=${DATA_DIR}`, "."]);
    await rename(`${join(BACKUP_DIR, dataName)}.partial`, join(BACKUP_DIR, dataName));
    const files = [];
    for (const name of [dumpName, dataName]) files.push({ name, size: (await stat(join(BACKUP_DIR, name))).size, sha256: await sha256File(join(BACKUP_DIR, name)) });
    const manifest: Manifest = { stamp, createdAt: now.toISOString(), files, rowCounts };
    await Bun.write(join(BACKUP_DIR, `manifest-${stamp}.json`), JSON.stringify(manifest, null, 1));
    const sent = await uploadOffsite(manifest);
    const prunedLocal = await pruneLocal();
    const sizeBytes = files.reduce((n, f) => n + f.size, 0);
    await finishRun(runId!, { ok: true, name: stamp, sizeBytes, offsite: sent.status, detail: { files, rowCounts, prunedLocal, prunedOffsite: sent.pruned } });
    console.log(`[backup] ${stamp} done: ${(sizeBytes / 1024 / 1024).toFixed(1)} MB, offsite ${sent.status}`);
    return manifest;
  } catch (e) {
    const message = (e as Error).message;
    if (runId !== null) await finishRun(runId, { ok: false, name: stamp, error: message.slice(0, 1000) }).catch(() => {});
    await alert("Backup failed", `The nightly backup ${stamp} failed: ${message}`);
    throw e;
  }
}

export async function restoreTest(): Promise<{ matches: boolean }> {
  const scratch = "slidesmith_restore_test";
  let runId: number | null = null;
  try {
    runId = await startRun("restore_test");
    const stamps = (await localStamps()).sort();
    const stamp = stamps[stamps.length - 1];
    if (!stamp) throw new Error("there is no local backup to test");
    const manifest = (await Bun.file(join(BACKUP_DIR, `manifest-${stamp}.json`)).json()) as Manifest;
    for (const file of manifest.files) {
      if ((await sha256File(join(BACKUP_DIR, file.name))) !== file.sha256) throw new Error(`${file.name} does not match its checksum`);
    }
    await db().unsafe(`drop database if exists ${scratch}`);
    await db().unsafe(`create database ${scratch}`);
    try {
      await run(["pg_restore", "--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${urlForDatabase(scratch)}`, join(BACKUP_DIR, `pg-${stamp}.dump`)]);
      const scratchDb = new Bun.SQL(urlForDatabase(scratch));
      let restored: Record<string, number>;
      try {
        restored = await countRows(scratchDb);
      } finally {
        await scratchDb.close();
      }
      const listing = await run(["sh", "-c", `tar --list --gzip --file='${join(BACKUP_DIR, `data-${stamp}.tar.gz`)}' > /dev/null && echo ok >&2`]);
      const result = { ...compareCounts(manifest.rowCounts, restored), archive: listing.includes("ok") ? "readable" : "unreadable", stamp };
      const ok = result.matches && result.archive === "readable";
      await finishRun(runId!, { ok, name: stamp, detail: result, error: ok ? undefined : "row counts differ or the file archive is unreadable" });
      if (!ok) await alert("Restore test failed", `The weekly restore test of ${stamp} did not match: ${JSON.stringify(result)}`);
      console.log(`[backup] restore test of ${stamp}: ${ok ? "ok" : "FAILED"}`);
      return { matches: ok };
    } finally {
      await db().unsafe(`drop database if exists ${scratch}`).catch(() => {});
    }
  } catch (e) {
    const message = (e as Error).message;
    if (runId !== null) await finishRun(runId, { ok: false, error: message.slice(0, 1000) }).catch(() => {});
    await alert("Restore test failed", `The weekly restore test failed: ${message}`);
    throw e;
  }
}

async function lastSuccessfulBackup(): Promise<Date | null> {
  const [row] = await db()`select finished_at from backup_runs where kind = 'backup' and ok order by finished_at desc limit 1`;
  return row?.finished_at ? new Date(row.finished_at) : null;
}

async function waitForDatabase(): Promise<Date | null | undefined> {
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      return await lastSuccessfulBackup();
    } catch (e) {
      console.warn(`[backup] database not ready (${(e as Error).message}), retrying in 30 seconds`);
      await Bun.sleep(30_000);
    }
  }
  await alert("Backups are not running", "The backup service could not reach the database for 10 minutes after starting.");
  return undefined;
}

async function loop() {
  console.log(`[backup] started; backups at ${nextRunAt(new Date()).toISOString()} and every day after`);
  const last = await waitForDatabase();
  if (last !== undefined && (!last || Date.now() - last.getTime() > 26 * 3_600_000)) await runBackup().catch(() => {});
  for (;;) {
    const next = nextRunAt(new Date());
    await Bun.sleep(next.getTime() - Date.now());
    await runBackup().catch(() => {});
    if (new Date().getUTCDay() === 0) await restoreTest().catch(() => {});
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "--new-key") console.log(newBackupKey());
  else if (command === "--once") await runBackup();
  else if (command === "--restore-test") await restoreTest();
  else if (command === "--decrypt") {
    const [source, target] = rest;
    if (!source || !target) throw new Error("usage: bun src/ops/backup.ts --decrypt <file.enc> <output>");
    const key = await importBackupKey(process.env.BACKUP_ENCRYPTION_KEY ?? "");
    await Bun.write(target, await decryptBytes(new Uint8Array(await Bun.file(source).arrayBuffer()), key));
    console.log(`decrypted ${source} -> ${target}`);
  } else if (command === "--loop") await loop();
  else {
    console.log("usage: bun src/ops/backup.ts --once | --restore-test | --loop | --new-key | --decrypt <file.enc> <output>");
    process.exit(1);
  }
  if (command !== "--loop") process.exit(0);
}
