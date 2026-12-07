import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { generateAiVisionResponse } from "../ai-gateway/ai-gateway.service";
import { IMAGE_STUDIO_DAILY_LIMIT_USD, getProductImageAudit, spentTodayUsd } from "./image-studio.service";
import { IMAGE_TYPES } from "./image-vision";

const PER_COMPETITOR = 7;
const MAX_COMPETITORS = 2;

// Amazon's catalog lists each picture in several sizes. Keep one per picture: the smallest one that is at least 400 px.
export function pickImageLinks(payload: unknown, limit = PER_COMPETITOR): string[] {
  const sets = (payload as { images?: Array<{ images?: Array<{ link?: string; width?: number; variant?: string }> }> } | null)?.images;
  const list = Array.isArray(sets) && sets[0] && Array.isArray(sets[0].images) ? sets[0].images : [];
  const byVariant = new Map<string, Array<{ link: string; width: number }>>();
  const order: string[] = [];
  for (const it of list) {
    if (!it || typeof it.link !== "string" || typeof it.variant !== "string" || !it.link.startsWith("https://")) continue;
    if (!byVariant.has(it.variant)) { byVariant.set(it.variant, []); order.push(it.variant); }
    byVariant.get(it.variant)!.push({ link: it.link, width: Number(it.width) || 0 });
  }
  order.sort((a, b) => (a === "MAIN" ? -1 : b === "MAIN" ? 1 : a.localeCompare(b)));
  const out: string[] = [];
  for (const v of order) {
    const sizes = byVariant.get(v)!.sort((x, y) => x.width - y.width);
    const pick = sizes.find((s) => s.width >= 400) ?? sizes[sizes.length - 1];
    out.push(pick.link);
    if (out.length >= limit) break;
  }
  return out;
}

export type CompetitorGap = { gap: string; seenIn: string; why: string };
export type CompetitorImageReport = {
  competitors: Array<{ asin: string; title: string; rank: number | null; reviews: number | null; types: string[] }>;
  gaps: CompetitorGap[];
  weTheyDont: string[];
  summary: string;
};

export function buildCompetitorPrompt(productLabel: string, ownTypes: string[], ownMissing: string[], groups: Array<{ asin: string; count: number }>): string {
  const lines = groups.map((g, i) => `Competitor ${i + 1} (${g.asin}): ${g.count} pictures`);
  return [
    `You are comparing the pictures of better-selling competitors with our own Amazon.in listing for: ${productLabel}.`,
    `The pictures that follow are the competitors', in order: ${lines.join("; ")}. Slot 1 of each is its main image.`,
    `Our own set has these picture types: ${ownTypes.join(", ") || "unknown"}. Gaps already known in our set: ${ownMissing.join("; ") || "none"}.`,
    "Find what the competitors show that our set lacks and that helps a buyer decide: trust and proof, size and scale, use at home, the look it gives a room, clear benefits, what is included. Also note what we show that they do not. Never suggest changing the product itself.",
    "Reply with JSON only, in this exact shape:",
    `{"competitors":[{"types":["one type per picture from ${IMAGE_TYPES.join("|")}"]}],"gaps":[{"gap":"short, specific","seenIn":"which competitor(s)","why":"buyer reason"}],"weTheyDont":["short"],"summary":"two short sentences"}`
  ].join("\n");
}

export function parseCompetitorReport(text: string, groups: Array<{ asin: string; title: string; rank: number | null; reviews: number | null }>): CompetitorImageReport | null {
  try {
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    const raw = JSON.parse(text.slice(a, b + 1)) as { competitors?: unknown; gaps?: unknown; weTheyDont?: unknown; summary?: unknown };
    const s = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    const gaps: CompetitorGap[] = Array.isArray(raw.gaps) ? (raw.gaps as Array<Record<string, unknown>>).map((g) => ({ gap: s(g.gap, 200), seenIn: s(g.seenIn, 80), why: s(g.why, 250) })).filter((g) => g.gap).slice(0, 8) : [];
    if (gaps.length === 0 && !s(raw.summary, 10)) return null;
    const comps = Array.isArray(raw.competitors) ? (raw.competitors as Array<{ types?: unknown }>) : [];
    return {
      competitors: groups.map((g, i) => ({ ...g, types: Array.isArray(comps[i]?.types) ? (comps[i].types as unknown[]).filter((t): t is string => typeof t === "string").map((t) => (IMAGE_TYPES as readonly string[]).includes(t.toUpperCase()) ? t.toUpperCase() : "OTHER").slice(0, PER_COMPETITOR) : [] })),
      gaps,
      weTheyDont: Array.isArray(raw.weTheyDont) ? (raw.weTheyDont as unknown[]).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 160)).slice(0, 5) : [],
      summary: s(raw.summary, 500)
    };
  } catch {
    return null;
  }
}

type Cand = { id: string; asin: string; title: string | null; confirmed: boolean; run_id: string };
type Data = { candidate_id: string; review_count: number | null; category_sales_rank: number | null; price: number | null; raw_catalog_payload: unknown };

export type CompetitorStatus = {
  state: "NO_RUN" | "WAITING_FOR_APPROVAL" | "NO_DATA" | "READY";
  runId: string | null;
  approved: number;
  competitors: Array<{ asin: string; title: string; rank: number | null; reviews: number | null; price: number | null; pictures: number }>;
};

async function loadCompetitors(sellerId: string, sku: string): Promise<{ status: CompetitorStatus; picks: Array<{ asin: string; title: string; rank: number | null; reviews: number | null; links: string[] }> }> {
  const { data: cands } = await supabase.from("competitor_benchmark_candidates").select("id, asin, title, confirmed, run_id, created_at").eq("seller_id", sellerId).eq("own_sku", sku).order("created_at", { ascending: false }).limit(400);
  const all = (cands ?? []) as Array<Cand & { created_at: string }>;
  if (all.length === 0) return { status: { state: "NO_RUN", runId: null, approved: 0, competitors: [] }, picks: [] };
  const runId = all[0].run_id;
  const mine = all.filter((c) => c.run_id === runId);
  const approved = mine.filter((c) => c.confirmed);
  if (approved.length === 0) return { status: { state: "WAITING_FOR_APPROVAL", runId, approved: 0, competitors: [] }, picks: [] };
  const { data: rows } = await supabase.from("competitor_benchmark_data").select("candidate_id, review_count, category_sales_rank, price, raw_catalog_payload").in("candidate_id", approved.map((c) => c.id));
  const data = (rows ?? []) as Data[];
  const ranked = approved.map((c) => {
    const d = data.find((x) => x.candidate_id === c.id);
    return { c, d, links: d ? pickImageLinks(d.raw_catalog_payload) : [] };
  }).filter((x) => x.d && x.links.length >= 3)
    .sort((x, y) => (x.d!.category_sales_rank ?? 1e12) - (y.d!.category_sales_rank ?? 1e12) || (y.d!.review_count ?? 0) - (x.d!.review_count ?? 0))
    .slice(0, MAX_COMPETITORS);
  if (ranked.length === 0) return { status: { state: "NO_DATA", runId, approved: approved.length, competitors: [] }, picks: [] };
  const picks = ranked.map((x) => ({ asin: x.c.asin, title: x.c.title ?? x.c.asin, rank: x.d!.category_sales_rank, reviews: x.d!.review_count, links: x.links }));
  return {
    status: { state: "READY", runId, approved: approved.length, competitors: ranked.map((x) => ({ asin: x.c.asin, title: (x.c.title ?? x.c.asin).slice(0, 120), rank: x.d!.category_sales_rank, reviews: x.d!.review_count, price: x.d!.price, pictures: x.links.length })) },
    picks
  };
}

export async function getCompetitorImageStatus(sellerId: string, sku: string): Promise<{ status: CompetitorStatus; report: CompetitorImageReport | null; aiStatus: string | null }> {
  const { status } = await loadCompetitors(sellerId, sku);
  const { data } = await supabase.from("competitor_image_audits").select("report, ai_status").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ report: CompetitorImageReport | null; ai_status: string }>();
  return { status, report: data?.report && (data.report as CompetitorImageReport).summary !== undefined ? data.report : null, aiStatus: data?.ai_status ?? null };
}

export async function compareCompetitorImages(sellerId: string, sku: string): Promise<{ status: CompetitorStatus; report: CompetitorImageReport | null; aiStatus: string; needsOwnCheck?: boolean }> {
  const { status, picks } = await loadCompetitors(sellerId, sku);
  if (status.state !== "READY") return { status, report: null, aiStatus: status.state };
  const own = await getProductImageAudit(sellerId, sku);
  if (!own || !own.summary) return { status, report: null, aiStatus: "OWN_CHECK_FIRST", needsOwnCheck: true };
  if ((await spentTodayUsd(sellerId)) >= IMAGE_STUDIO_DAILY_LIMIT_USD) return { status, report: null, aiStatus: "DAILY_LIMIT_REACHED" };
  const urls = picks.flatMap((p) => p.links);
  const result = await generateAiVisionResponse({
    sellerId, moduleName: "IMAGE_STUDIO", purpose: "competitor_image_compare",
    prompt: buildCompetitorPrompt(own.name.slice(0, 120), own.images.map((i) => i.ai?.type ?? "OTHER"), own.summary.missing, picks.map((p) => ({ asin: p.asin, count: p.links.length }))),
    imageUrls: urls, maxOutputTokens: 3500, requestId: `competitor-images:${sku}:${Date.now()}`, actor: "founder",
    metadata: { sku, competitors: picks.map((p) => p.asin), imageCount: urls.length }
  });
  let aiStatus = "OK";
  let report: CompetitorImageReport | null = null;
  if (!result.ok || !result.output) aiStatus = result.blockedReason ?? "AI_NO_OUTPUT";
  else {
    report = parseCompetitorReport(result.output, picks.map((p) => ({ asin: p.asin, title: p.title.slice(0, 120), rank: p.rank, reviews: p.reviews })));
    if (!report) aiStatus = "AI_UNPARSEABLE";
  }
  if (report) {
    const { error } = await supabase.from("competitor_image_audits").upsert({ seller_id: sellerId, sku, run_id: status.runId, report, ai_status: aiStatus, updated_at: new Date().toISOString() }, { onConflict: "seller_id,sku" });
    if (error) logger.warn("Could not save competitor image report.", { message: error.message });
  }
  return { status, report, aiStatus };
}
