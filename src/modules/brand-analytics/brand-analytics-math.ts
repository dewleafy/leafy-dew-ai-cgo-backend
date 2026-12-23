// Periods and report reading for Amazon Brand Analytics. Pure, so it can be tested.
const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Amazon publishes a few days late, so only periods that ended at least 3 days ago are asked for.
export function lastFullMonth(now: number): { start: string; end: string } {
  const safe = new Date(now - 3 * DAY);
  const end = Date.UTC(safe.getUTCFullYear(), safe.getUTCMonth(), 1) - DAY;
  const e = new Date(end);
  return { start: iso(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1)), end: iso(end) };
}

export function lastFullWeek(now: number): { start: string; end: string } {
  const safe = now - 3 * DAY;
  const day = new Date(safe).getUTCDay();
  const saturday = safe - (day + 1) * DAY;
  return { start: iso(saturday - 6 * DAY), end: iso(saturday) };
}

// Amazon limits the product list to 200 characters.
export function asinList(asins: string[]): string {
  const picked: string[] = [];
  for (const a of asins) if (a && !picked.includes(a) && [...picked, a].join(" ").length <= 200) picked.push(a);
  return picked.join(" ");
}

type Row = Record<string, any>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
// Amazon sends shares as a fraction or a percent depending on the report; show a percent.
const pct = (v: unknown) => Math.round((num(v) <= 1 ? num(v) * 100 : num(v)) * 10) / 10;

export function readRepeat(doc: { dataByAsin?: Row[] }) {
  return (doc.dataByAsin ?? [])
    .map((r) => ({ asin: String(r.asin ?? ""), orders: num(r.orders), buyers: num(r.uniqueCustomers), repeatPct: pct(r.repeatCustomersPctTotal), repeatSales: num(r.repeatPurchaseRevenue?.amount) }))
    .sort((a, b) => b.orders - a.orders);
}

export function readQueries(doc: { dataByAsin?: Row[] }) {
  return (doc.dataByAsin ?? [])
    .map((r) => ({
      asin: String(r.asin ?? ""), query: String(r.searchQueryData?.searchQuery ?? ""), volume: num(r.searchQueryData?.searchQueryVolume),
      seen: num(r.impressionData?.asinImpressionCount), clicks: num(r.clickData?.asinClickCount), bought: num(r.purchaseData?.asinPurchaseCount)
    }))
    .filter((r) => r.query)
    .sort((a, b) => b.bought - a.bought || b.clicks - a.clicks || b.volume - a.volume)
    .slice(0, 100);
}
