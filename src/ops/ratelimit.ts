type Bucket = { hits: number[] };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 50_000;

export type LimitResult = { ok: boolean; retryAfterSeconds: number; remaining: number };

let enabled = process.env.NODE_ENV !== "test";

export function setLimitsEnabled(on: boolean) {
  enabled = on;
}

export function hit(key: string, max: number, windowMs: number, now = Date.now()): LimitResult {
  if (!enabled) return { ok: true, retryAfterSeconds: 0, remaining: max };
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) prune(now, windowMs);
    bucket = { hits: [] };
    buckets.set(key, bucket);
  }
  const floor = now - windowMs;
  while (bucket.hits.length && bucket.hits[0]! <= floor) bucket.hits.shift();
  if (bucket.hits.length >= max) {
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.hits[0]! + windowMs - now) / 1000));
    return { ok: false, retryAfterSeconds, remaining: 0 };
  }
  bucket.hits.push(now);
  return { ok: true, retryAfterSeconds: 0, remaining: max - bucket.hits.length };
}

function prune(now: number, windowMs: number) {
  for (const [key, bucket] of buckets) {
    if (!bucket.hits.length || bucket.hits[bucket.hits.length - 1]! <= now - windowMs) buckets.delete(key);
  }
  if (buckets.size >= MAX_BUCKETS) buckets.clear();
}

export function resetLimits() {
  buckets.clear();
}

export function clientIp(req: Request, socketIp: string | null, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return socketIp ?? "unknown";
}
