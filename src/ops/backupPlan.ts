export const BACKUP_HOUR_UTC = 19;
export const BACKUP_MINUTE_UTC = 30;
export const KEEP_DAILY = 7;
export const KEEP_WEEKLY = 4;
export const COUNTED_TABLES = ["users", "workspaces", "decks", "brand_styles", "jobs"] as const;

export function backupStamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export function stampTime(stamp: string): Date {
  const m = stamp.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return new Date(NaN);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
}

function isoWeek(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  return `${day.getUTCFullYear()}-${Math.ceil(((day.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)}`;
}

export function stampsToKeep(stamps: string[], keepDaily = KEEP_DAILY, keepWeekly = KEEP_WEEKLY): Set<string> {
  const ordered = [...stamps].filter((s) => !Number.isNaN(stampTime(s).getTime())).sort().reverse();
  const keep = new Set<string>();
  const days: string[] = [];
  const weeks: string[] = [];
  for (const stamp of ordered) {
    const moment = stampTime(stamp);
    const day = moment.toISOString().slice(0, 10);
    const week = isoWeek(moment);
    if (!days.includes(day) && days.length < keepDaily) {
      days.push(day);
      keep.add(stamp);
    }
    if (!weeks.includes(week) && weeks.length < keepWeekly) {
      weeks.push(week);
      keep.add(stamp);
    }
  }
  return keep;
}

export function nextRunAt(now: Date, hour = BACKUP_HOUR_UTC, minute = BACKUP_MINUTE_UTC): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

export function compareCounts(expected: Record<string, number>, restored: Record<string, number>): { matches: boolean; differences: Record<string, { expected: number; restored: number | null }> } {
  const differences: Record<string, { expected: number; restored: number | null }> = {};
  for (const [table, count] of Object.entries(expected)) {
    if (restored[table] !== count) differences[table] = { expected: count, restored: restored[table] ?? null };
  }
  return { matches: Object.keys(differences).length === 0, differences };
}
