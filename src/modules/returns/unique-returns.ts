// The same seller-shipped return was saved again on later syncs, because its key included the
// row's position in Amazon's report. Every screen that counts returns passes its rows through here.

export type StoredReturn = {
  amazon_order_id?: string | null;
  sku?: string | null;
  quantity?: number | string | null;
  return_date?: string | null;
  license_plate_number?: string | null;
  raw_payload?: unknown;
};

// The columns uniqueReturns needs, to add to a select.
export const RETURN_KEY_COLUMNS = "amazon_order_id, sku, quantity, return_date, license_plate_number, raw_payload";

function orderedQuantity(raw: unknown): number {
  const value = raw && typeof raw === "object" ? Number((raw as Record<string, unknown>)["order quantity"]) : 0;
  return value > 0 ? value : 0;
}

// One row per real return: same order, product and return number (or day, when Amazon gives no
// number). A product is never counted as returned more times than it was ordered.
export function uniqueReturns<T extends StoredReturn>(rows: T[]): T[] {
  const byReturn = new Map<string, T>();
  const noOrder: T[] = [];
  const ordered = new Map<string, number>();
  for (const row of rows) {
    if (!row.amazon_order_id) {
      noOrder.push(row);
      continue;
    }
    const item = `${row.amazon_order_id}|${row.sku ?? ""}`;
    ordered.set(item, Math.max(ordered.get(item) ?? 0, orderedQuantity(row.raw_payload)));
    const key = `${item}|${row.license_plate_number ?? String(row.return_date ?? "").slice(0, 10)}`;
    const kept = byReturn.get(key);
    if (!kept || (Number(row.quantity) || 1) > (Number(kept.quantity) || 1)) byReturn.set(key, row);
  }

  const counted = new Map<string, number>();
  const out: T[] = [];
  for (const row of byReturn.values()) {
    const item = `${row.amazon_order_id}|${row.sku ?? ""}`;
    const limit = ordered.get(item) || Infinity;
    const used = counted.get(item) ?? 0;
    const units = Math.min(Number(row.quantity) || 1, limit - used);
    if (units <= 0) continue;
    counted.set(item, used + units);
    out.push(units === (Number(row.quantity) || 1) ? row : { ...row, quantity: units });
  }
  return out.concat(noOrder);
}
