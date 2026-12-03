import { SQL } from "bun";
import { config } from "../config.ts";

let client: SQL | null = null;
let clientUrl = "";

export function db(): SQL {
  const url = process.env.DATABASE_URL ?? config.databaseUrl;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!client || clientUrl !== url) {
    client = new SQL(url);
    clientUrl = url;
  }
  return client;
}

export async function closeDb() {
  const current = client;
  client = null;
  clientUrl = "";
  await current?.close();
}

export function isUniqueViolation(e: unknown): boolean {
  const error = e as { code?: string; errno?: string };
  return error?.errno === "23505" || error?.code === "23505";
}
