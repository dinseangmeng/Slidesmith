import type { Slide, SlideDesign } from "./types.ts";

const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const list = (items: string[]) => items.map((i) => `"${short(i, 30)}"`).join(", ");

function countChange(label: string, beforeAll: string[], afterAll: string[]): string | null {
  const before = beforeAll.filter((x) => x.trim());
  const after = afterAll.filter((x) => x.trim());
  if (before.join("\\u0000") === after.join("\\u0000")) return null;
  const added = after.filter((a) => !before.includes(a));
  const removed = before.filter((b) => !after.includes(b));
  const parts = [before.length === after.length ? `${label} edited (${after.length})` : `${label} ${before.length} → ${after.length}`];
  if (added.length && added.length <= 3) parts.push(`added ${list(added)}`);
  if (removed.length && removed.length <= 3) parts.push(`removed ${list(removed)}`);
  return parts.join(", ");
}

function designChanges(before: SlideDesign | null | undefined, after: SlideDesign | null | undefined): string[] {
  const out: string[] = [];
  for (const key of ["textPosition", "textAlign", "overlay", "titleColor", "textColor", "background", "decorColor"] as const) {
    const a = before?.[key] ?? null;
    const b = after?.[key] ?? null;
    if (a !== b) out.push(`${key} ${a ?? "default"} → ${b ?? "default"}`);
  }
  if ((before?.logo?.file ?? null) !== (after?.logo?.file ?? null)) out.push(after?.logo ? `logo added (${after.logo.position})` : "logo removed");
  else if (before?.logo && after?.logo && before.logo.position !== after.logo.position) out.push(`logo moved to ${after.logo.position}`);
  if (Boolean(before?.hideStyleLogo) !== Boolean(after?.hideStyleLogo)) out.push(after?.hideStyleLogo ? "style logo hidden" : "style logo shown");
  if ((before?.pageNumber ?? null) !== (after?.pageNumber ?? null)) out.push(after?.pageNumber ? `page number ${after.pageNumber}` : "page number removed");
  if (Boolean(before?.hideDecor) !== Boolean(after?.hideDecor)) out.push(after?.hideDecor ? "decorations hidden" : "decorations shown");
  const fa = before?.fontScale ?? {};
  const fb = after?.fontScale ?? {};
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)]) as Set<keyof typeof fb>) {
    if ((fa[key] ?? 1) !== (fb[key] ?? 1)) out.push(`${key} font ${Math.round((fa[key] ?? 1) * 100)}% → ${Math.round((fb[key] ?? 1) * 100)}%`);
  }
  if ((before?.cardColumns ?? null) !== (after?.cardColumns ?? null)) out.push(`card columns ${before?.cardColumns ?? "auto"} → ${after?.cardColumns ?? "auto"}`);
  if ((before?.cardHeight ?? null) !== (after?.cardHeight ?? null)) out.push(`card height ${before?.cardHeight ?? "fill"} → ${after?.cardHeight ?? "fill"}`);
  const ba = before?.boxes ?? {};
  const bb = after?.boxes ?? {};
  const moved = [...new Set([...Object.keys(ba), ...Object.keys(bb)])].filter((k) => JSON.stringify(ba[k]) !== JSON.stringify(bb[k]));
  if (moved.length) out.push(`resized/moved ${moved.join(", ")}`);
  return out;
}

export function describeSlideDiff(before: Slide, after: Slide): string {
  const facts: string[] = [];
  if (before.layout !== after.layout) facts.push(`layout ${before.layout} → ${after.layout}`);
  if (before.title !== after.title) facts.push(`title → "${short(after.title)}"`);
  if ((before.subtitle ?? "") !== (after.subtitle ?? "")) facts.push(after.subtitle ? "subtitle changed" : "subtitle removed");
  if ((before.body ?? "") !== (after.body ?? "")) facts.push(after.body ? "body text changed" : "body text removed");
  const bullets = countChange("bullets", before.bullets, after.bullets);
  if (bullets) facts.push(bullets);
  const cards = countChange("cards", before.cards.map((c) => c.heading), after.cards.map((c) => c.heading));
  if (cards) facts.push(cards);
  else if (before.cards.map((c) => c.text).join("|") !== after.cards.map((c) => c.text).join("|")) facts.push("card texts edited");
  const icons = after.cards.filter((c, i) => c.icon && c.icon !== before.cards[i]?.icon).length;
  if (icons) facts.push(`${icons} card icon(s) set`);
  const cols = countChange("columns", before.columns.map((c) => c.heading), after.columns.map((c) => c.heading));
  if (cols) facts.push(cols);
  before.columns.forEach((col, i) => {
    const next = after.columns[i];
    if (!next || col.heading !== next.heading) return;
    const change = countChange(`column ${i + 1} bullets`, col.bullets, next.bullets);
    if (change) facts.push(change);
  });
  if (JSON.stringify(before.number) !== JSON.stringify(after.number)) facts.push("number changed");
  if (JSON.stringify(before.quote) !== JSON.stringify(after.quote)) facts.push("quote changed");
  if (JSON.stringify(before.chart) !== JSON.stringify(after.chart)) facts.push(after.chart ? `chart ${after.chart.type} updated` : "chart removed");
  if (JSON.stringify(before.table) !== JSON.stringify(after.table)) facts.push(after.table ? `table ${after.table.headers.length}×${after.table.rows.length}` : "table removed");
  const steps = countChange("timeline steps", before.timeline.map((t) => t.label), after.timeline.map((t) => t.label));
  if (steps) facts.push(steps);
  else if (before.timeline.map((t) => t.text).join("|") !== after.timeline.map((t) => t.text).join("|")) facts.push("timeline texts edited");
  if ((before.kicker ?? "") !== (after.kicker ?? "")) facts.push(after.kicker ? "kicker changed" : "kicker removed");
  if ((before.image?.file ?? null) !== (after.image?.file ?? null)) facts.push(after.image?.file ? (before.image?.file ? "picture replaced" : "picture added") : "picture removed");
  else if (before.image && after.image && before.image.prompt !== after.image.prompt) facts.push("picture prompt changed");
  facts.push(...designChanges(before.design, after.design));
  const ea = new Map((before.elements ?? []).map((e) => [e.id, e]));
  const eb = new Map((after.elements ?? []).map((e) => [e.id, e]));
  const added = [...eb.keys()].filter((k) => !ea.has(k));
  const removed = [...ea.keys()].filter((k) => !eb.has(k));
  const changed = [...eb.keys()].filter((k) => ea.has(k) && JSON.stringify(ea.get(k)) !== JSON.stringify(eb.get(k)));
  const label = (e: { kind: string; text: string }) => (e.kind === "text" ? `text "${short(e.text, 24)}"` : e.kind);
  if (added.length) facts.push(`added ${added.map((k) => label(eb.get(k)!)).join(", ")}`);
  if (removed.length) facts.push(`removed ${removed.map((k) => label(ea.get(k)!)).join(", ")}`);
  if (changed.length) facts.push(`edited ${changed.map((k) => label(eb.get(k)!)).join(", ")}`);
  const ha = before.design?.hidden ?? [];
  const hb = after.design?.hidden ?? [];
  const nowHidden = hb.filter((h) => !ha.includes(h));
  const shownAgain = ha.filter((h) => !hb.includes(h));
  if (nowHidden.length) facts.push(`deleted ${nowHidden.join(", ")}`);
  if (shownAgain.length) facts.push(`brought back ${shownAgain.join(", ")}`);
  if (before.notes !== after.notes) facts.push("notes updated");
  return facts.length ? facts.join("; ") : "no visible change";
}
