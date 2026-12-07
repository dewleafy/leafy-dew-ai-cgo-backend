import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { generateAiVisionResponse } from "../ai-gateway/ai-gateway.service";
import { analyseImageBuffer, type ExactImageChecks } from "./image-exact";
import { buildImageAuditPrompt, parseImageAudit, type ImageSetJudgement } from "./image-vision";

// Your limit: Rs 100 a day for image AI work. The gateway counts in dollars (about Rs 87 each, rounded up here).
export const IMAGE_STUDIO_DAILY_LIMIT_USD = 1.2;
const MAX_IMAGES = 9;

export async function spentTodayUsd(sellerId: string): Promise<number> {
  const startOfDay = new Date(Date.now() + 5.5 * 3600 * 1000);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const sinceIso = new Date(startOfDay.getTime() - 5.5 * 3600 * 1000).toISOString();
  const { data } = await supabase.from("ai_cost_ledger").select("estimated_cost").eq("seller_id", sellerId).eq("module_name", "IMAGE_STUDIO").gte("created_at", sinceIso);
  return ((data ?? []) as Array<{ estimated_cost: number | string }>).reduce((s, r) => s + Number(r.estimated_cost ?? 0), 0);
}

export async function fetchImage(url: string): Promise<Buffer | null> {
  if (!/^https:\/\/(m\.media-amazon\.com|images-na\.ssl-images-amazon\.com|images-eu\.ssl-images-amazon\.com)\//.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length < 12 * 1024 * 1024 ? buf : null;
  } catch {
    return null;
  }
}

export type ProductImageAudit = {
  sku: string;
  name: string;
  aiStatus: string;
  summary: ImageSetJudgement | null;
  images: Array<{ slot: number; url: string; exact: ExactImageChecks | null; ai: ImageSetJudgement["images"][number] | null }>;
  spentTodayUsd: number;
};

export async function auditProductImages(sellerId: string, sku: string): Promise<ProductImageAudit> {
  const { data: detail } = await supabase.from("amazon_listing_details").select("image_urls, title").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ image_urls: unknown; title: string | null }>();
  const { data: listing } = await supabase.from("amazon_sp_listings").select("product_name").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ product_name: string | null }>();
  const urls = (Array.isArray(detail?.image_urls) ? (detail?.image_urls as unknown[]) : []).filter((u): u is string => typeof u === "string").slice(0, MAX_IMAGES);
  const name = listing?.product_name ?? detail?.title ?? sku;
  if (urls.length === 0) throw new Error("This product has no images saved yet.");

  // 1. exact checks by code
  const exact: Array<ExactImageChecks | null> = [];
  for (let i = 0; i < urls.length; i++) {
    const buf = await fetchImage(urls[i]);
    try {
      exact.push(buf ? await analyseImageBuffer(buf, i === 0) : null);
    } catch (error) {
      logger.warn("Exact image check failed.", { sku, slot: i + 1, message: error instanceof Error ? error.message : "unknown" });
      exact.push(null);
    }
  }

  // 2. AI vision, inside your daily limit
  let aiStatus = "OK";
  let judged: ImageSetJudgement | null = null;
  const spent = await spentTodayUsd(sellerId);
  if (spent >= IMAGE_STUDIO_DAILY_LIMIT_USD) {
    aiStatus = "DAILY_LIMIT_REACHED";
  } else {
    const result = await generateAiVisionResponse({
      sellerId,
      moduleName: "IMAGE_STUDIO",
      purpose: "image_audit",
      prompt: buildImageAuditPrompt(name.slice(0, 120), urls.length),
      imageUrls: urls,
      maxOutputTokens: 3500,
      requestId: `image-audit:${sku}:${Date.now()}`,
      actor: "founder",
      metadata: { sku, imageCount: urls.length }
    });
    if (!result.ok || !result.output) {
      aiStatus = result.blockedReason ?? "AI_NO_OUTPUT";
    } else {
      judged = parseImageAudit(result.output, urls.length);
      if (!judged) aiStatus = "AI_UNPARSEABLE";
    }
  }

  // 3. save
  const now = new Date().toISOString();
  const rows = urls.map((url, i) => ({
    seller_id: sellerId, sku, image_slot: i + 1, image_url: url, exact: exact[i] ?? {},
    ai: judged?.images.find((x) => x.slot === i + 1) ?? {}, ai_status: aiStatus, updated_at: now
  }));
  const { error } = await supabase.from("image_audits").upsert(rows, { onConflict: "seller_id,sku,image_slot" });
  if (error) logger.warn("Could not save image audit rows.", { message: error.message });
  await supabase.from("image_audit_summaries").upsert({ seller_id: sellerId, sku, summary: judged ? { missing: judged.missing, summary: judged.summary } : {}, ai_status: aiStatus, updated_at: now }, { onConflict: "seller_id,sku" });

  return {
    sku, name, aiStatus,
    summary: judged,
    images: urls.map((url, i) => ({ slot: i + 1, url, exact: exact[i] ?? null, ai: judged?.images.find((x) => x.slot === i + 1) ?? null })),
    spentTodayUsd: await spentTodayUsd(sellerId)
  };
}

export async function getProductImageAudit(sellerId: string, sku: string): Promise<ProductImageAudit | null> {
  const { data: rows } = await supabase.from("image_audits").select("image_slot, image_url, exact, ai, ai_status").eq("seller_id", sellerId).eq("sku", sku).order("image_slot", { ascending: true });
  if (!rows || rows.length === 0) return null;
  const { data: sum } = await supabase.from("image_audit_summaries").select("summary, ai_status").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ summary: { missing?: string[]; summary?: string }; ai_status: string }>();
  const { data: listing } = await supabase.from("amazon_sp_listings").select("product_name").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ product_name: string | null }>();
  type Row = { image_slot: number; image_url: string; exact: ExactImageChecks | Record<string, never>; ai: ImageSetJudgement["images"][number] | Record<string, never>; ai_status: string };
  const list = rows as Row[];
  const images = list.map((r) => ({ slot: r.image_slot, url: r.image_url, exact: "width" in r.exact ? (r.exact as ExactImageChecks) : null, ai: "type" in r.ai ? (r.ai as ImageSetJudgement["images"][number]) : null }));
  return {
    sku, name: listing?.product_name ?? sku, aiStatus: sum?.ai_status ?? list[0].ai_status,
    summary: sum?.summary && (sum.summary.summary || sum.summary.missing) ? { images: images.flatMap((i) => (i.ai ? [i.ai] : [])), missing: sum.summary.missing ?? [], summary: sum.summary.summary ?? "" } : null,
    images, spentTodayUsd: await spentTodayUsd(sellerId)
  };
}
