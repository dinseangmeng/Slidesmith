import { db } from "../db/client.ts";
import { currentContext } from "../workspace/context.ts";

type Fields = Record<string, unknown>;

export function logLine(level: "info" | "warn" | "error", message: string, fields: Fields = {}) {
  if (process.env.NODE_ENV === "test" && level !== "error") return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

let recentErrors: number[] = [];

export async function recordError(error: unknown, extra: { source?: string; path?: string; requestId?: string } = {}) {
  const err = error instanceof Error ? error : new Error(String(error));
  logLine("error", err.message, { source: extra.source ?? "server", path: extra.path, requestId: extra.requestId, stack: err.stack?.split("\n").slice(0, 6).join("\n") });
  const now = Date.now();
  recentErrors = recentErrors.filter((t) => now - t < 60_000);
  if (recentErrors.length >= 30) return;
  recentErrors.push(now);
  try {
    const ctx = currentContext();
    await db()`insert into error_events (source, message, stack, path, request_id, user_id, workspace_id)
      values (${extra.source ?? "server"}, ${err.message.slice(0, 2000)}, ${(err.stack ?? "").slice(0, 6000)}, ${extra.path ?? ""}, ${extra.requestId ?? ""}, ${ctx?.userId ?? null}, ${ctx?.workspaceId ?? null})`;
  } catch {}
}
