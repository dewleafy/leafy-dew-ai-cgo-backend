import { supabase } from "../../db/supabase";
import { compareWords, type Query } from "./search-words-math";

type Saved = { kind: string; state: string; start: string; end: string; rows: Array<Query & { asin: string }> };

// The newest finished search report, grouped by product.
export async function latestQueries(sellerId: string): Promise<{ start: string; end: string; byAsin: Map<string, Query[]> } | null> {
  const { data, error } = await supabase.from("experiments").select("before_metrics").eq("seller_id", sellerId).eq("engine_key", "BA_DATA").order("created_at", { ascending: false }).limit(20);
  if (error) throw new Error("Could not load the search report.");
  const saved = (data ?? []).map((r) => r.before_metrics as Saved).find((s) => s.kind === "QUERIES" && s.state === "READY");
  if (!saved) return null;
  const byAsin = new Map<string, Query[]>();
  for (const r of saved.rows) byAsin.set(r.asin, [...(byAsin.get(r.asin) ?? []), r]);
  return { start: saved.start, end: saved.end, byAsin };
}

const text = (v: unknown) => (Array.isArray(v) ? v.map((e) => String((e as { value?: unknown })?.value ?? "")).join(" ") : "");

export async function getSearchWords(sellerId: string, sku: string) {
  const [listing, details, report] = await Promise.all([
    supabase.from("amazon_sp_listings").select("asin, product_name").eq("seller_id", sellerId).eq("sku", sku).limit(1),
    supabase.from("amazon_listing_details").select("bullets:attributes->bullet_point, description:attributes->product_description, keywords:attributes->generic_keyword").eq("seller_id", sellerId).eq("sku", sku).limit(1),
    latestQueries(sellerId)
  ]);
  if (listing.error || details.error) throw new Error("Could not load this listing.");
  if (!report) return { state: "NO_REPORT" as const };
  const asin = String(listing.data?.[0]?.asin ?? "");
  const queries = report.byAsin.get(asin) ?? [];
  if (!queries.length) return { state: "NO_SEARCHES" as const, start: report.start, end: report.end };
  const d = (details.data?.[0] ?? {}) as { bullets?: unknown; description?: unknown; keywords?: unknown };
  const listingText = [listing.data?.[0]?.product_name, text(d.bullets), text(d.description), text(d.keywords)].join(" ");
  return { state: "READY" as const, start: report.start, end: report.end, detailsRead: Boolean(details.data?.length), ...compareWords(listingText, queries) };
}
