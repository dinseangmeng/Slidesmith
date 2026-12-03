import type { Identity } from "./auth/sessions.ts";

export const CORS = {
  "Access-Control-Allow-Origin": process.env.CORS_ORIGIN ?? "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  Vary: "Origin",
};

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { ...CORS, ...headers } });

export const fail = (message: string, status = 400) => json({ error: message }, status);

export async function readJsonBody<T = Record<string, unknown>>(req: Request, fallback: T): Promise<T> {
  const text = await req.text();
  if (!text.trim()) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "Body must be valid JSON");
  }
}

const SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export function fileResponse(file: Blob) {
  const headers: Record<string, string> = { ...CORS, "Cache-Control": "private, max-age=3600" };
  if (file.type.includes("svg")) headers["Content-Security-Policy"] = SVG_POLICY;
  return new Response(file, { headers });
}

export type RouteContext = { req: Request; url: URL; parts: string[]; method: string; ip: string };

export type AuthedContext = RouteContext & { identity: Identity };

export const UPLOAD_LIMITS = { files: 12, fileBytes: 60 * 1024 * 1024, totalBytes: 200 * 1024 * 1024 };

export function collectUploads(form: FormData, keys: string[] = ["files"]): { name: string; data: Blob }[] {
  const out: { name: string; data: Blob }[] = [];
  let total = 0;
  for (const key of keys) {
    for (const v of form.getAll(key)) {
      if (typeof v === "string") continue;
      if (v.size > UPLOAD_LIMITS.fileBytes) throw new HttpError(413, `"${v.name}" is larger than ${UPLOAD_LIMITS.fileBytes / 1024 / 1024} MB. Upload a smaller file.`);
      total += v.size;
      out.push({ name: v.name, data: v });
    }
  }
  if (out.length > UPLOAD_LIMITS.files) throw new HttpError(413, `You can upload at most ${UPLOAD_LIMITS.files} files at a time.`);
  if (total > UPLOAD_LIMITS.totalBytes) throw new HttpError(413, "These files are too large to upload together. Upload fewer at once.");
  return out;
}
