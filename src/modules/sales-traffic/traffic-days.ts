// Decides which days of the Sales & Traffic report to ask Amazon for again.
// Amazon publishes sales for a day before its visitor counts, so "we have rows" is not enough.

const DAY_MS = 86400000;
// Figures can still be restated for a couple of days, so a day is final only if fetched this long after it began.
const SETTLED_AFTER_DAYS = 3;
const RETRY_AFTER_HOURS = 20;
const MAX_PER_RUN = 6;

export function pickTrafficDaysToRequest(input: {
  wanted: string[];
  rows: Array<{ snapshot_date: string; sessions: number | null }>;
  jobs: Array<{ data_end_time: string | null; created_at: string | null }>;
  nowMs: number;
}): string[] {
  const withVisits = new Set(input.rows.filter((r) => Number(r.sessions) > 0).map((r) => r.snapshot_date));
  const lastAsked = new Map<string, number>();
  for (const job of input.jobs) {
    const day = (job.data_end_time ?? "").slice(0, 10);
    const at = job.created_at ? Date.parse(job.created_at) : NaN;
    if (day && Number.isFinite(at)) lastAsked.set(day, Math.max(at, lastAsked.get(day) ?? 0));
  }

  const noVisits: string[] = [];
  const notFinal: string[] = [];
  for (const day of input.wanted) {
    const asked = lastAsked.get(day);
    if (asked !== undefined && input.nowMs - asked < RETRY_AFTER_HOURS * 3600000) continue;
    const dayStart = Date.parse(`${day}T00:00:00Z`);
    if (!withVisits.has(day)) noVisits.push(day);
    else if (input.nowMs - dayStart >= SETTLED_AFTER_DAYS * DAY_MS && (asked === undefined || asked - dayStart < SETTLED_AFTER_DAYS * DAY_MS)) notFinal.push(day);
  }
  // Amazon accepts only a few requests at a time, so the days waiting longest go first.
  noVisits.sort((a, b) => (lastAsked.get(a) ?? 0) - (lastAsked.get(b) ?? 0));
  return [...noVisits, ...notFinal].slice(0, MAX_PER_RUN);
}
