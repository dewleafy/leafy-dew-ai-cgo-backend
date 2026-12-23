import { supabase } from "../../db/supabase";
import { amazonSpGet, amazonSpPost } from "../amazon-sp/amazon-sp-client.service";
import { getAmazonSpAccessTokenFor, loadAmazonSpReportDocument, requireConnectedConnection } from "../amazon-sp/amazon-sp.service";
import { asinList, lastFullMonth, lastFullWeek, readQueries, readRepeat } from "./brand-analytics-math";

/*
  Asks Amazon for two Brand Analytics reports: repeat buyers (last full month) and the searches
  that show your products (last full week). Reading only; nothing on the account changes.
  Kept in the experiments table under this key.
*/
const KEY = "BA_DATA";
type Kind = "REPEAT" | "QUERIES";
type Saved = { kind: Kind; reportId: string | null; start: string; end: string; state: "WAITING" | "READY" | "FAILED"; note: string; rows: unknown[] };

const REPORTS: Record<Kind, { type: string; period: "MONTH" | "WEEK" }> = {
  REPEAT: { type: "GET_BRAND_ANALYTICS_REPEAT_PURCHASE_REPORT", period: "MONTH" },
  QUERIES: { type: "GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT", period: "WEEK" }
};

async function rows(sellerId: string) {
  const { data, error } = await supabase.from("experiments").select("id, created_at, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: false }).limit(20);
  if (error) throw new Error("Could not load the Amazon reports.");
  return (data ?? []) as Array<{ id: string; created_at: string; before_metrics: Saved }>;
}

async function save(id: string, saved: Saved) {
  const { error } = await supabase.from("experiments").update({ before_metrics: saved, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error("Could not save the Amazon report.");
}

async function topAsins(sellerId: string): Promise<string[]> {
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const { data, error } = await supabase.from("amazon_sp_sales_traffic").select("child_asin, sessions").eq("seller_id", sellerId).gte("snapshot_date", since).limit(5000);
  if (error) throw new Error("Could not load your products.");
  const visits = new Map<string, number>();
  for (const r of data ?? []) visits.set(String(r.child_asin), (visits.get(String(r.child_asin)) ?? 0) + Number(r.sessions ?? 0));
  return [...visits].sort((a, b) => b[1] - a[1]).map(([asin]) => asin);
}

export async function requestAmazonReports(sellerId: string) {
  const connection = await requireConnectedConnection(sellerId);
  const accessToken = await getAmazonSpAccessTokenFor(connection.id);
  const existing = await rows(sellerId);
  const asins = asinList(await topAsins(sellerId));
  for (const kind of Object.keys(REPORTS) as Kind[]) {
    const period = REPORTS[kind].period === "MONTH" ? lastFullMonth(Date.now()) : lastFullWeek(Date.now());
    // Do not ask twice for a period that is already here or on its way.
    if (existing.some((r) => r.before_metrics.kind === kind && r.before_metrics.start === period.start && r.before_metrics.state !== "FAILED")) continue;
    const saved: Saved = { kind, reportId: null, ...period, state: "WAITING", note: "", rows: [] };
    try {
      if (kind === "QUERIES" && !asins) throw new Error("No products with visitors yet.");
      const made = await amazonSpPost<{ reportId?: string }>({
        path: "/reports/2021-06-30/reports", accessToken, region: connection.region, stage: `CREATE_BRAND_${kind}`,
        body: {
          reportType: REPORTS[kind].type, marketplaceIds: [connection.marketplace_id],
          dataStartTime: `${period.start}T00:00:00Z`, dataEndTime: `${period.end}T23:59:59Z`,
          reportOptions: kind === "QUERIES" ? { reportPeriod: REPORTS[kind].period, asin: asins } : { reportPeriod: REPORTS[kind].period }
        }
      });
      if (!made.reportId) throw new Error("Amazon gave no report number.");
      saved.reportId = made.reportId;
    } catch (error) {
      saved.state = "FAILED";
      saved.note = `Amazon did not accept the request: ${error instanceof Error ? error.message : "unknown reason"}`.slice(0, 400);
    }
    const name = `Amazon ${kind === "REPEAT" ? "repeat buyers" : "searches"} ${period.start}`;
    const { error } = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name, experiment_name: name, status: "PAUSED", before_metrics: saved });
    if (error) throw new Error("Could not save the request.");
  }
  return getAmazonReports(sellerId);
}

// Collects any report that Amazon has finished, then returns the newest of each kind.
export async function getAmazonReports(sellerId: string) {
  const all = await rows(sellerId);
  const waiting = all.filter((r) => r.before_metrics.state === "WAITING" && r.before_metrics.reportId);
  if (waiting.length) {
    const connection = await requireConnectedConnection(sellerId);
    const accessToken = await getAmazonSpAccessTokenFor(connection.id);
    for (const row of waiting) {
      const saved = row.before_metrics;
      try {
        const report = await amazonSpGet<{ processingStatus?: string; reportDocumentId?: string }>({ path: `/reports/2021-06-30/reports/${encodeURIComponent(saved.reportId as string)}`, accessToken, region: connection.region, stage: "GET_BRAND_REPORT" });
        if (report.processingStatus === "DONE" && report.reportDocumentId) {
          const doc = JSON.parse(await loadAmazonSpReportDocument({ accessToken, region: connection.region, reportDocumentId: report.reportDocumentId, stage: "GET_BRAND_DOCUMENT" }));
          saved.rows = saved.kind === "REPEAT" ? readRepeat(doc) : readQueries(doc);
          saved.state = "READY";
        } else if (report.processingStatus === "CANCELLED" || report.processingStatus === "FATAL") {
          saved.state = "FAILED";
          saved.note = "Amazon could not make this report. This usually means there is no data for the period, or the account lacks Brand Analytics access.";
        } else continue;
        await save(row.id, saved);
      } catch (error) {
        saved.note = `Not collected yet: ${error instanceof Error ? error.message : "unknown reason"}`.slice(0, 400);
      }
    }
  }
  const newest = (kind: Kind) => {
    const row = all.find((r) => r.before_metrics.kind === kind);
    if (!row) return null;
    const { reportId: _id, ...rest } = row.before_metrics;
    return rest;
  };
  const names = await supabase.from("amazon_sp_listings").select("asin, product_name").eq("seller_id", sellerId).limit(1000);
  return { repeat: newest("REPEAT"), queries: newest("QUERIES"), titles: Object.fromEntries((names.data ?? []).map((l) => [String(l.asin), String(l.product_name ?? "").slice(0, 60)])) };
}
