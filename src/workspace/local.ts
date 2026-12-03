import { db } from "../db/client.ts";
import { listDecks } from "../deck/store.ts";
import { listStyles } from "../store.ts";
import { deckIdsFor, registerDeck, registerStyle, styleIdsFor } from "./access.ts";

export const LOCAL_USER_ID = "00000000-0000-4000-8000-000000000001";
export const LOCAL_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

export type Identity = { user: { id: string; displayName: string }; workspace: { id: string; name: string } };

export const LOCAL_IDENTITY: Identity = { user: { id: LOCAL_USER_ID, displayName: "You" }, workspace: { id: LOCAL_WORKSPACE_ID, name: "Local workspace" } };

export async function ensureLocalWorkspace() {
  const sql = db();
  await sql`insert into workspaces (id, name, kind) values (${LOCAL_WORKSPACE_ID}, 'Local workspace', 'personal') on conflict (id) do nothing`;
  await sql`insert into users (id, email, email_canonical, display_name, email_verified_at) values (${LOCAL_USER_ID}, 'local@slidesmith.invalid', 'local@slidesmith.invalid', 'You', now()) on conflict (id) do nothing`;
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${LOCAL_WORKSPACE_ID}, ${LOCAL_USER_ID}, 'owner') on conflict do nothing`;
}

export async function claimFilesOnDisk(): Promise<{ decks: number; styles: number }> {
  const knownStyles = await styleIdsFor(LOCAL_WORKSPACE_ID);
  const knownDecks = await deckIdsFor(LOCAL_WORKSPACE_ID);
  const styles = (await listStyles()).filter((s) => !knownStyles.has(s.id));
  for (const s of styles) await registerStyle({ id: s.id, workspaceId: LOCAL_WORKSPACE_ID, userId: LOCAL_USER_ID, name: s.name });
  const decks = (await listDecks()).filter((d) => !knownDecks.has(d.id));
  for (const d of decks) await registerDeck({ id: d.id, workspaceId: LOCAL_WORKSPACE_ID, userId: LOCAL_USER_ID, title: d.title, styleId: d.styleId });
  return { decks: decks.length, styles: styles.length };
}

export function requestedModel(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 200) : undefined;
}
