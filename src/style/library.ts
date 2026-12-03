import { db } from "../db/client.ts";
import { createStyleFromPreset, listStyles } from "../store.ts";
import type { StyleMeta } from "../types.ts";
import { registerStyle, styleIdsFor } from "../workspace/access.ts";
import { DEFAULT_PRESET_ID, findPreset } from "./presets.ts";

export async function importPreset(workspaceId: string, userId: string | null, presetId: string): Promise<StyleMeta | null> {
  const preset = findPreset(presetId);
  if (!preset) return null;
  const meta = await createStyleFromPreset(preset);
  await registerStyle({ id: meta.id, workspaceId, userId, name: meta.name });
  return meta;
}

export async function brandStyleCount(workspaceId: string): Promise<number> {
  const owned = await styleIdsFor(workspaceId);
  if (!owned.size) return 0;
  return (await listStyles()).filter((meta) => owned.has(meta.id) && !meta.preset).length;
}

let starterStyles = process.env.NODE_ENV !== "test";

export function setStarterStylesEnabled(on: boolean) {
  starterStyles = on;
}

export async function addStarterStyle(workspaceId: string, userId: string): Promise<void> {
  if (!starterStyles) return;
  try {
    if ((await styleIdsFor(workspaceId)).size) return;
    const [user] = await db()`select created_at > now() - interval '15 minutes' as fresh from users where id = ${userId}`;
    if (!user?.fresh) return;
    await importPreset(workspaceId, userId, DEFAULT_PRESET_ID);
  } catch (e) {
    console.error(`[styles] could not add the starter style: ${(e as Error).message}`);
  }
}
