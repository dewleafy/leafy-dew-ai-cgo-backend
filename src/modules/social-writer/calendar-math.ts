// Keeps the post calendar from running out: new days copy an ordinary (not festival) day from
// whole weeks earlier, so the weekday, format and posting time stay the same.
export type CalendarRow = { planned_date: string | null; content_type: string | null; title: string | null };

export const WANTED_AHEAD_DAYS = 35;
export const REFILL_BELOW_DAYS = 21;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const ordinary = (r: CalendarRow) => r.title === "Evergreen" && !/greeting/i.test(r.content_type ?? "");

export function planExtension<T extends CalendarRow>(rows: T[], today: string): T[] {
  const byDay = new Map<string, T[]>();
  for (const r of rows) if (r.planned_date) byDay.set(r.planned_date, [...(byDay.get(r.planned_date) ?? []), r]);
  const last = [...byDay.keys()].sort().pop();
  if (!last || last >= addDays(today, REFILL_BELOW_DAYS)) return [];
  const added: T[] = [];
  const first = last >= today ? addDays(last, 1) : today;
  for (let day = first; day <= addDays(today, WANTED_AHEAD_DAYS); day = addDays(day, 1)) {
    for (const weeks of [4, 3, 2, 1, 5, 6, 7, 8]) {
      const source = (byDay.get(addDays(day, -7 * weeks)) ?? []).find(ordinary);
      if (!source) continue;
      const copy = { ...source, planned_date: day };
      added.push(copy);
      byDay.set(day, [copy]);
      break;
    }
  }
  return added;
}
