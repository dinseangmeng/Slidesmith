import { db } from "../db/client.ts";
import { fail, json, type AuthedContext } from "../http.ts";

export async function onboardingRoute({ parts, method: m, identity }: AuthedContext): Promise<Response | null> {
  if (parts[1] !== "onboarding") return null;
  const sql = db();

  if (parts.length === 2 && m === "GET") {
    const [row] = await sql`
      select
        (select count(*) from brand_styles where workspace_id = ${identity.workspace.id})::int as styles,
        (select count(*) from decks where workspace_id = ${identity.workspace.id})::int as decks,
        (select count(*) from jobs where workspace_id = ${identity.workspace.id} and type = 'export' and status = 'succeeded')::int as exports,
        (select id from decks where workspace_id = ${identity.workspace.id} order by created_at asc limit 1) as first_deck_id,
        (select onboarding_done_at is not null from users where id = ${identity.user.id}) as dismissed`;
    return json({
      emailConfirmed: identity.user.emailVerified,
      hasStyle: row.styles > 0,
      hasDeck: row.decks > 0,
      hasExport: row.exports > 0,
      firstDeckId: row.first_deck_id ?? null,
      dismissed: Boolean(row.dismissed),
    });
  }

  if (parts.length === 2 && m === "POST") {
    await sql`update users set onboarding_done_at = coalesce(onboarding_done_at, now()) where id = ${identity.user.id}`;
    return json({ ok: true });
  }

  return fail("Method not allowed", 405);
}
