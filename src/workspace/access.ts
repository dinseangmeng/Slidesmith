import { currentContext } from "../workspace/context.ts";
import { db } from "../db/client.ts";

export async function deckInWorkspace(workspaceId: string, deckId: string): Promise<boolean> {
  const rows = await db()`select 1 from decks where id = ${deckId} and workspace_id = ${workspaceId}`;
  return rows.length > 0;
}

export async function styleInWorkspace(workspaceId: string, styleId: string): Promise<boolean> {
  const rows = await db()`select 1 from brand_styles where id = ${styleId} and workspace_id = ${workspaceId}`;
  return rows.length > 0;
}

export async function registerDeck(input: { id: string; workspaceId: string; userId: string | null; title: string; styleId: string }) {
  await db()`insert into decks (id, workspace_id, created_by, title, style_id) values (${input.id}, ${input.workspaceId}, ${input.userId}, ${input.title}, ${input.styleId}) on conflict (id) do nothing`;
}

export async function registerStyle(input: { id: string; workspaceId: string; userId: string | null; name: string }) {
  await db()`insert into brand_styles (id, workspace_id, created_by, name) values (${input.id}, ${input.workspaceId}, ${input.userId}, ${input.name}) on conflict (id) do nothing`;
}

export async function unregisterDeck(deckId: string) {
  await db()`delete from decks where id = ${deckId}`;
}

export async function unregisterStyle(styleId: string) {
  await db()`delete from brand_styles where id = ${styleId}`;
}

export async function syncDeckRecord(deckId: string, fields: { title?: string; styleId?: string }) {
  await db()`update decks set title = coalesce(${fields.title ?? null}, title), style_id = coalesce(${fields.styleId ?? null}, style_id) where id = ${deckId}`;
}

export async function deckIdsFor(workspaceId: string): Promise<Set<string>> {
  const rows = await db()`select id from decks where workspace_id = ${workspaceId}`;
  return new Set(rows.map((r: { id: string }) => r.id));
}

export async function styleIdsFor(workspaceId: string): Promise<Set<string>> {
  const rows = await db()`select id from brand_styles where workspace_id = ${workspaceId}`;
  return new Set(rows.map((r: { id: string }) => r.id));
}

export async function assertStyleAccess(styleId: string) {
  const context = currentContext();
  if (!context) return;
  if (!(await styleInWorkspace(context.workspaceId, styleId))) throw new Error("Style not found");
}
