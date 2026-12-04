import { hostname } from "node:os";
import { db } from "../db/client.ts";

export const WORKER_HEARTBEAT_STALE_MS = 15_000;
const HEARTBEAT_RETENTION_MS = 24 * 60 * 60 * 1000;

const workerId = `${hostname()}:${process.pid}`;

export function currentWorkerId(): string {
  return workerId;
}

export async function beatWorker(): Promise<void> {
  const cutoff = new Date(Date.now() - HEARTBEAT_RETENTION_MS);
  await db()`
    insert into worker_heartbeats (id, heard_at) values (${workerId}, now())
    on conflict (id) do update set heard_at = now()`;
  await db()`delete from worker_heartbeats where heard_at < ${cutoff}`;
}

export async function retireWorker(): Promise<void> {
  await db()`delete from worker_heartbeats where id = ${workerId}`.catch(() => {});
}

let cached: { alive: boolean; at: number } | null = null;
const CACHE_MS = 2_000;

export async function workerAlive(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.alive;
  const cutoff = new Date(Date.now() - WORKER_HEARTBEAT_STALE_MS);
  const rows = await db()`select 1 from worker_heartbeats where heard_at > ${cutoff} limit 1`;
  cached = { alive: rows.length > 0, at: Date.now() };
  return cached.alive;
}

export function forgetWorkerCache(): void {
  cached = null;
}
