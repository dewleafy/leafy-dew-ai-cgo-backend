// Numbers worked out from your own orders: why sales moved, how good a simple forecast is,
// and whether the mix of products sold has shifted.
export type Order = { id: string; day: string; amount: number };
export type Line = { orderId: string; sku: string; units: number };

export const MIN_ORDERS = 10;
export const MIN_UNITS = 20;
const r2 = (v: number) => Math.round(v * 100) / 100;
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
// days in [from, to)
const between = <T extends { day: string }>(rows: T[], from: string, to: string) => rows.filter((r) => r.day >= from && r.day < to);

// Sales change split into number of orders and value per order (the log split adds up exactly).
export function salesSplit(orders: Order[], today: string) {
  orders = orders.filter((o) => o.amount > 0);
  const sum = (rows: Order[]) => ({ orders: rows.length, sales: r2(rows.reduce((a, o) => a + o.amount, 0)) });
  const now = sum(between(orders, addDays(today, -30), today));
  const before = sum(between(orders, addDays(today, -60), addDays(today, -30)));
  if (now.orders < MIN_ORDERS || before.orders < MIN_ORDERS || !now.sales || !before.sales) return { now, before, driver: null };
  const count = Math.log(now.orders / before.orders);
  const value = Math.log(now.sales / now.orders / (before.sales / before.orders));
  const driver = Math.abs(count) >= Math.abs(value) ? "NUMBER_OF_ORDERS" : "VALUE_PER_ORDER";
  return { now, before, driver };
}

function unitsBySku(rows: Array<{ sku: string; units: number }>) {
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.sku, (map.get(r.sku) ?? 0) + r.units);
  return map;
}

// F19: forecast each product's week as the average of the four weeks before; error over the last four weeks.
export function forecastError(lines: Array<Line & { day: string }>, today: string) {
  const week = (back: number) => unitsBySku(between(lines, addDays(today, -7 * (back + 1)), addDays(today, -7 * back)));
  const weeks = Array.from({ length: 8 }, (_, i) => week(i));
  let error = 0;
  let actual = 0;
  for (let w = 0; w < 4; w++) {
    const past = weeks.slice(w + 1, w + 5);
    const skus = new Set([...weeks[w].keys(), ...past.flatMap((m) => [...m.keys()])]);
    for (const sku of skus) {
      const real = weeks[w].get(sku) ?? 0;
      error += Math.abs(real - past.reduce((a, m) => a + (m.get(sku) ?? 0), 0) / 4);
      actual += real;
    }
  }
  return { units: actual, wape: actual >= MIN_UNITS ? r2(error / actual) : null };
}

// F21: how much the mix of products sold has moved (population stability index).
export function mixDrift(lines: Array<Line & { day: string }>, today: string) {
  const now = unitsBySku(between(lines, addDays(today, -30), today));
  const before = unitsBySku(between(lines, addDays(today, -60), addDays(today, -30)));
  const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  if (total(now) < MIN_UNITS || total(before) < MIN_UNITS) return { psi: null };
  const skus = [...new Set([...now.keys(), ...before.keys()])];
  const part = (m: Map<string, number>, sku: string) => ((m.get(sku) ?? 0) + 0.5) / (total(m) + 0.5 * skus.length);
  return { psi: r2(skus.reduce((a, sku) => a + (part(now, sku) - part(before, sku)) * Math.log(part(now, sku) / part(before, sku)), 0)) };
}
