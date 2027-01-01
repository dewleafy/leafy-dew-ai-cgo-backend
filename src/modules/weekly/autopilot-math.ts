// Pure rules for automatic mode, tested without a database.
export type Entry = { at: string; kind: string; text: string; ref?: string };

export const TITLES_PER_DAY = 2;
export const FIRST_TITLE_WATCH_HOURS = 48;
const HOUR = 3600000;
const indiaDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

// One product first. Only after it has stayed live for two days do more follow, at most two a day.
export function titleAllowance(log: Entry[], now: Date): number {
  const sent = log.filter((e) => e.kind === "TITLE_SENT");
  if (!sent.length) return 1;
  if (!sent.some((e) => now.getTime() - Date.parse(e.at) >= FIRST_TITLE_WATCH_HOURS * HOUR)) return 0;
  return Math.max(0, TITLES_PER_DAY - sent.filter((e) => indiaDay(new Date(e.at)) === indiaDay(now)).length);
}

// A failed item is not tried again; the owner sees it in the list.
export function failedBefore(log: Entry[], ref: string): boolean {
  return log.some((e) => e.kind === "FAILED" && e.ref === ref);
}
