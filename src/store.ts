import { basename, extname, join, normalize, sep } from "node:path";
import { mkdir, readdir, rm } from "node:fs/promises";
import { config } from "./config.ts";
import { classify, ingestFiles, SUPPORTED_EXTENSIONS } from "./ingest/index.ts";
import { usageOf } from "./ai/openrouter.ts";
import { analyzeStyle, draftProfileFromFacts } from "./style/analyze.ts";
import { validateProfile } from "./style/schema.ts";
import type { IngestedFile, StyleMeta, StyleProfile } from "./types.ts";

const stylesRoot = join(config.dataDir, "styles");
const running = new Set<string>();

export type Upload = { name: string; data: Blob | Uint8Array | ArrayBuffer } | { name: string; path: string };

export type StyleRecord = { meta: StyleMeta; profile: StyleProfile | null; ingest: IngestedFile[] | null };

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "style"
  );
}

function safeFileName(name: string): string {
  const ext = extname(name).toLowerCase();
  const stem = basename(name, extname(name)).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80) || "file";
  return `${stem}${ext}`;
}

export function styleDir(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid style id");
  return join(stylesRoot, id);
}

async function readJson<T>(path: string): Promise<T | null> {
  const f = Bun.file(path);
  return (await f.exists()) ? ((await f.json()) as T) : null;
}

async function writeJson(path: string, value: unknown) {
  await Bun.write(path, JSON.stringify(value, null, 2));
}

async function updateMeta(id: string, patch: Partial<StyleMeta>): Promise<StyleMeta> {
  const path = join(styleDir(id), "meta.json");
  const meta = (await readJson<StyleMeta>(path))!;
  const next = { ...meta, ...patch, updatedAt: new Date().toISOString() };
  await writeJson(path, next);
  return next;
}

export async function createStyleFromPreset(preset: { id: string; name: string; profile: StyleProfile }): Promise<StyleMeta> {
  const id = `${slug(preset.name)}-${crypto.randomUUID().slice(0, 6)}`;
  const dir = styleDir(id);
  await mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  const meta: StyleMeta = { id, name: preset.name, status: "analyzed", error: null, sources: [], createdAt: now, updatedAt: now, warnings: [], preset: preset.id };
  await writeJson(join(dir, "profile.json"), { ...preset.profile, provenance: { ...preset.profile.provenance, analyzedAt: now } });
  await writeJson(join(dir, "meta.json"), meta);
  return meta;
}

export async function createStyle(name: string, uploads: Upload[]): Promise<StyleMeta> {
  if (!uploads.length) throw new Error("Add at least one reference file");
  for (const u of uploads) {
    if (!classify(u.name)) throw new Error(`Unsupported file: ${u.name}. Use ${SUPPORTED_EXTENSIONS.join(", ")}`);
  }
  const id = `${slug(name)}-${crypto.randomUUID().slice(0, 6)}`;
  const dir = styleDir(id);
  await mkdir(join(dir, "sources"), { recursive: true });

  const sources: string[] = [];
  for (const u of uploads) {
    let fileName = safeFileName(u.name);
    while (sources.includes(fileName)) fileName = `${basename(fileName, extname(fileName))}_${sources.length}${extname(fileName)}`;
    const target = join(dir, "sources", fileName);
    if ("path" in u) await Bun.write(target, Bun.file(u.path));
    else await Bun.write(target, u.data);
    sources.push(fileName);
  }

  const now = new Date().toISOString();
  const meta: StyleMeta = { id, name: name.trim() || "Untitled style", status: "processing", error: null, sources, createdAt: now, updatedAt: now, warnings: [] };
  await writeJson(join(dir, "meta.json"), meta);
  return meta;
}

export async function processStyle(id: string, opts: { ai: boolean; model?: string; reingest?: boolean }): Promise<StyleMeta> {
  if (running.has(id)) throw new Error("This style is already being processed");
  running.add(id);
  const dir = styleDir(id);
  try {
    let meta = await updateMeta(id, { status: "processing", error: null });
    let ingest = opts.reingest ? null : await readJson<IngestedFile[]>(join(dir, "ingest.json"));
    if (ingest && !hasPageGeometry(ingest)) ingest = null;
    if (!ingest) {
      await rm(join(dir, "pages"), { recursive: true, force: true });
      await rm(join(dir, "media"), { recursive: true, force: true });
      ingest = await ingestFiles(dir, meta.sources.map((s) => join(dir, "sources", s)));
      await writeJson(join(dir, "ingest.json"), ingest);
    }
    const warnings = ingest.flatMap((f) => f.warnings.map((w) => `${f.file}: ${w}`));

    if (!opts.ai) {
      await writeJson(join(dir, "profile.json"), draftProfileFromFacts(meta.name, ingest));
      return await updateMeta(id, { status: "ingested", warnings });
    }

    const { profile, issues, usage } = await analyzeStyle(dir, meta.name, ingest, opts.model);
    await writeJson(join(dir, "profile.json"), profile);
    meta = await updateMeta(id, { status: "analyzed", warnings: [...warnings, ...issues.map((i) => `analysis: ${i}`)], analysisCost: usageOf(usage).cost });
    return meta;
  } catch (e) {
    return await updateMeta(id, { status: "failed", error: (e as Error).message });
  } finally {
    running.delete(id);
  }
}

export async function interruptProcessingStyles(): Promise<number> {
  let count = 0;
  for (const meta of await listStyles()) {
    if (meta.status !== "processing" || running.has(meta.id)) continue;
    await updateMeta(meta.id, { status: "failed", error: "The server restarted while this style was being analyzed. Run the analysis again." });
    count++;
  }
  return count;
}

export async function listStyles(): Promise<StyleMeta[]> {
  let ids: string[] = [];
  try {
    ids = await readdir(stylesRoot);
  } catch {
    return [];
  }
  const metas: StyleMeta[] = [];
  for (const id of ids) {
    const m = await readJson<StyleMeta>(join(stylesRoot, id, "meta.json")).catch(() => null);
    if (m) metas.push(m);
  }
  return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function hasPageGeometry(ingest: IngestedFile[]): boolean {
  return ingest.every((f) => !f.facts || f.facts.pageLayouts?.length);
}

function normalizeStoredProfile(raw: StyleProfile | null): StyleProfile | null {
  if (!raw) return null;
  if (raw.rules) return raw;
  return { ...validateProfile(raw).profile, name: raw.name } as StyleProfile;
}

export async function getStyle(id: string): Promise<StyleRecord | null> {
  const dir = styleDir(id);
  const meta = await readJson<StyleMeta>(join(dir, "meta.json"));
  if (!meta) return null;
  return {
    meta,
    profile: normalizeStoredProfile(await readJson<StyleProfile>(join(dir, "profile.json"))),
    ingest: await readJson<IngestedFile[]>(join(dir, "ingest.json")),
  };
}

export async function saveProfile(id: string, raw: unknown): Promise<{ profile: StyleProfile; errors: string[] }> {
  const dir = styleDir(id);
  if (!(await Bun.file(join(dir, "meta.json")).exists())) throw new Error("Style not found");
  const { profile, errors } = validateProfile(raw);
  if (!profile) throw new Error(errors.join("; "));
  profile.provenance.model = profile.provenance.model.includes("edited") ? profile.provenance.model : `${profile.provenance.model} + edited`;
  await writeJson(join(dir, "profile.json"), profile);
  await updateMeta(id, { name: profile.name });
  return { profile, errors };
}

export async function deleteStyle(id: string) {
  if (running.has(id)) throw new Error("Style is being processed");
  await rm(styleDir(id), { recursive: true, force: true });
}

export function resolveStyleFile(id: string, rel: string): string | null {
  const dir = styleDir(id);
  const full = normalize(join(dir, rel));
  if (!full.startsWith(dir + sep)) return null;
  if (!/^(pages|media|sources|image-refs)[\\/]/.test(rel)) return null;
  return full;
}

const IMAGE_UPLOAD = /\.(png|jpe?g|webp|svg)$/i;

async function requireStyle(id: string): Promise<string> {
  const dir = styleDir(id);
  if (!(await Bun.file(join(dir, "meta.json")).exists())) throw new Error("Style not found");
  return dir;
}

async function uniqueName(dir: string, name: string): Promise<string> {
  let fileName = safeFileName(name);
  let i = 1;
  while (await Bun.file(join(dir, fileName)).exists()) fileName = `${basename(safeFileName(name), extname(name))}_${i++}${extname(name).toLowerCase()}`;
  return fileName;
}

export async function addStyleMedia(id: string, upload: { name: string; data: Blob }): Promise<string> {
  if (!IMAGE_UPLOAD.test(upload.name)) throw new Error("Logo must be a png, jpg, webp or svg image");
  const dir = join(await requireStyle(id), "media");
  await mkdir(dir, { recursive: true });
  const fileName = await uniqueName(dir, upload.name);
  await Bun.write(join(dir, fileName), upload.data);
  return `media/${fileName}`;
}

export async function listStyleImageRefs(id: string): Promise<string[]> {
  const dir = join(styleDir(id), "image-refs");
  try {
    return (await readdir(dir)).filter((f) => IMAGE_UPLOAD.test(f) && !f.endsWith(".svg")).sort().map((f) => `image-refs/${f}`);
  } catch {
    return [];
  }
}

export async function addStyleImageRef(id: string, upload: { name: string; data: Blob }): Promise<string> {
  if (!/\.(png|jpe?g|webp)$/i.test(upload.name)) throw new Error("Image references must be png, jpg or webp");
  const dir = join(await requireStyle(id), "image-refs");
  await mkdir(dir, { recursive: true });
  const fileName = await uniqueName(dir, upload.name);
  await Bun.write(join(dir, fileName), upload.data);
  return `image-refs/${fileName}`;
}

export async function deleteStyleImageRef(id: string, name: string) {
  const path = resolveStyleFile(id, `image-refs/${basename(name)}`);
  if (path) await rm(path, { force: true });
}

export function isRunning(id: string) {
  return running.has(id);
}
