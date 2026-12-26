// Which old backups to remove (P16-03, ADR-134): keep the newest backup of each of the last
// 7 days, 4 ISO weeks and 6 months that have one (in UTC), and always the newest of all.
// Pure: the caller decides what counts as a backup it may remove (complete, recognised,
// made by the same installation) and passes only those.

export const RETENTION = { daily: 7, weekly: 4, monthly: 6 } as const;

export interface RetentionCandidate {
  name: string;
  createdAt: Date;
}

export interface RetentionPlan {
  keep: string[];
  remove: string[];
}

export function planRetention(
  candidates: readonly RetentionCandidate[],
  policy: { daily: number; weekly: number; monthly: number } = RETENTION,
  /** Every backup this close to the newest is kept too (several a day, ADR-159). */
  recentHours = 0,
): RetentionPlan {
  const sorted = [...candidates].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.name.localeCompare(a.name),
  );
  const keep = new Set<string>();
  const newest = sorted[0];
  if (newest) {
    const since = newest.createdAt.getTime() - recentHours * 3_600_000;
    for (const each of sorted)
      if (each === newest || (recentHours > 0 && each.createdAt.getTime() >= since))
        keep.add(each.name);
  }
  for (const [limit, key] of [
    [policy.daily, dayKey],
    [policy.weekly, weekKey],
    [policy.monthly, monthKey],
  ] as const) {
    const seen = new Set<string>();
    for (const candidate of sorted) {
      const k = key(candidate.createdAt);
      if (seen.has(k)) continue;
      if (seen.size >= limit) break;
      seen.add(k);
      keep.add(candidate.name);
    }
  }
  return {
    keep: sorted.filter((c) => keep.has(c.name)).map((c) => c.name),
    remove: sorted.filter((c) => !keep.has(c.name)).map((c) => c.name),
  };
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** ISO 8601 week, e.g. "2026-W51" (weeks start on Monday; week 1 holds the first Thursday). */
export function weekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${String(d.getUTCFullYear())}-W${String(week).padStart(2, "0")}`;
}
