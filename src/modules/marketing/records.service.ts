import { supabase } from "../../db/supabase";
import { runListingExamples } from "../listing-compliance/listing-examples";
import { forecastError, mixDrift, salesSplit, type Order } from "./insights-math";
import { cleanValues, decisionSummary, RECORD_KINDS, RecordError, type Values } from "./records";

// Kept in the experiments table under this key. Removing only hides a record.
const REC = "P5_REC";
export const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

type Row = { id: string; status: string; created_at: string; before_metrics: { kind: string; values: Values } };

async function readRows(sellerId: string): Promise<Row[]> {
  const { data, error } = await supabase.from("experiments").select("id, status, created_at, before_metrics").eq("seller_id", sellerId).eq("engine_key", REC).neq("status", "CANCELLED").order("created_at", { ascending: false }).limit(1000);
  if (error) throw new Error("Could not load your records.");
  return (data ?? []) as Row[];
}

export async function getRecords(sellerId: string) {
  const today = indiaDay();
  const rows = await readRows(sellerId);
  const records = rows.flatMap((row) => {
    const kind = RECORD_KINDS.find((k) => k.key === row.before_metrics.kind);
    if (!kind) return [];
    const values = row.before_metrics.values;
    const due = Boolean(kind.reviewField && !values.outcome && String(values[kind.reviewField] ?? "9") <= today);
    return [{ id: row.id, kind: kind.key, values, results: kind.results(values, today), due }];
  });
  return {
    kinds: RECORD_KINDS.map(({ key, section, title, help, fields }) => ({ key, section, title, help, fields })),
    records,
    decisions: decisionSummary(records.filter((r) => r.kind === "DECISION").map((r) => r.values))
  };
}

export async function saveRecord(sellerId: string, body: Record<string, unknown>, id?: string): Promise<void> {
  const kind = RECORD_KINDS.find((k) => k.key === body.kind);
  if (!kind) throw new RecordError("Unknown kind of record.");
  const values = cleanValues(kind, (body.values ?? {}) as Record<string, unknown>);
  const name = String(values.name ?? values.question ?? kind.title).slice(0, 120);
  const row = { name, experiment_name: name, end_date: kind.reviewField ? String(values[kind.reviewField]) : null, before_metrics: { kind: kind.key, values }, updated_at: new Date().toISOString() };
  const result = id
    ? await supabase.from("experiments").update(row).eq("seller_id", sellerId).eq("engine_key", REC).eq("id", id).select("id")
    : await supabase.from("experiments").insert({ ...row, seller_id: sellerId, engine_key: REC, experiment_type: "OTHER", status: "PLANNED" }).select("id");
  if (result.error) throw new Error("Could not save.");
  if (!result.data?.length) throw new RecordError("That record was not found.");
}

export async function removeRecord(sellerId: string, id: string): Promise<void> {
  const { data, error } = await supabase.from("experiments").update({ status: "CANCELLED", updated_at: new Date().toISOString() }).eq("seller_id", sellerId).eq("engine_key", REC).eq("id", id).select("id");
  if (error) throw new Error("Could not remove.");
  if (!data?.length) throw new RecordError("That record was not found.");
}

async function readSales(sellerId: string) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const { data, error } = await supabase.from("amazon_sp_orders").select("amazon_order_id, purchase_date, order_status, order_total_amount").eq("seller_id", sellerId).gte("purchase_date", since).limit(1000);
  if (error) throw new Error("Could not load orders.");
  const orders: Order[] = (data ?? [])
    .filter((o) => !/cancel/i.test(String(o.order_status)))
    .map((o) => ({ id: String(o.amazon_order_id), day: indiaDay(new Date(String(o.purchase_date))), amount: Number(o.order_total_amount ?? 0) }));
  const day = new Map(orders.map((o) => [o.id, o.day]));
  const lines: Array<{ orderId: string; sku: string; units: number; day: string }> = [];
  const ids = [...day.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const items = await supabase.from("amazon_sp_order_items").select("amazon_order_id, sku, quantity_ordered").eq("seller_id", sellerId).in("amazon_order_id", ids.slice(i, i + 100)).limit(1000);
    if (items.error) throw new Error("Could not load order items.");
    for (const it of items.data ?? []) lines.push({ orderId: String(it.amazon_order_id), sku: String(it.sku ?? ""), units: Number(it.quantity_ordered ?? 0), day: day.get(String(it.amazon_order_id)) as string });
  }
  return { orders, lines };
}

// The weekly loop report and the numbers worked out without any typing.
export async function getInsights(sellerId: string) {
  const today = indiaDay();
  const weekAgo = indiaDay(new Date(Date.now() - 7 * 86400000));
  const [{ orders, lines }, tests, trial, ai] = await Promise.all([
    readSales(sellerId),
    supabase.from("experiments").select("name, status, result_status, result_summary, end_date").eq("seller_id", sellerId).eq("engine_key", "P4_LOOP").limit(500),
    supabase.from("experiments").select("id").eq("seller_id", sellerId).eq("engine_key", "P4_TRIAL").limit(5).then(async (logs) => {
      if (logs.error || !logs.data?.length) return { data: [], error: logs.error };
      return supabase.from("experiment_events").select("metadata").eq("seller_id", sellerId).in("experiment_id", logs.data.map((l) => l.id)).limit(1000);
    }),
    supabase.from("ai_cost_ledger").select("id", { count: "exact", head: true }).eq("seller_id", sellerId).gte("created_at", new Date(Date.now() - 30 * 86400000).toISOString())
  ]);
  if (tests.error || trial.error) throw new Error("Could not load the weekly report.");
  const all = tests.data ?? [];
  const ended = all.filter((t) => t.status === "COMPLETED" && String(t.end_date) >= weekAgo);
  const entries = (trial.data ?? []).map((e) => (e.metadata ?? {}) as { agree?: boolean | null; problem?: string });
  return {
    split: salesSplit(orders, today),
    forecast: forecastError(lines, today),
    drift: mixDrift(lines, today),
    audit: runListingExamples(),
    aiCalls: ai.count ?? 0,
    week: {
      running: all.filter((t) => t.status === "RUNNING").map((t) => `${t.name} (until ${t.end_date})`),
      ended: ended.map((t) => `${t.name}: ${t.result_summary ?? t.result_status ?? "ended"}`),
      trialEntries: entries.filter((e) => e.problem).length,
      agreed: entries.filter((e) => e.agree === true).length,
      disagreed: entries.filter((e) => e.agree === false).length
    }
  };
}
