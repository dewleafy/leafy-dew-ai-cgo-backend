// Sponsored Products changes. Blocking a search or product page and pausing an ad only reduce spend and
// may run automatically. createProductAd can add spend, so it runs only after the owner approves. Request shapes are Amazon Ads API v3.
import { logger } from "../../utils/logger";
import { adsSession } from "./amazon-ads-bids.client";

const NEG_KEYWORD = "application/vnd.spNegativeKeyword.v3+json";
const NEG_TARGET = "application/vnd.spNegativeTargetingClause.v3+json";
const PRODUCT_AD = "application/vnd.spProductAd.v3+json";

type Result = { success?: Array<Record<string, unknown>>; error?: unknown[] };

// Amazon answers 207 with a success and an error list; only a success counts.
export function firstSuccess(data: Record<string, unknown>, key: string): Record<string, unknown> {
  const result = (data[key] ?? {}) as Result;
  const done = result.success?.[0];
  if (!done) {
    logger.warn("Amazon did not accept an ad change.", { key, errors: JSON.stringify(result.error ?? []).slice(0, 500) });
    throw new Error(`Amazon did not accept the change: ${JSON.stringify(result.error ?? []).slice(0, 200)}`);
  }
  return done;
}

export async function addNegativeKeyword(sellerId: string, input: { campaignId: string; adGroupId: string; keywordText: string }): Promise<string> {
  const call = await adsSession(sellerId);
  const data = await call("post", "/sp/negativeKeywords", NEG_KEYWORD, { negativeKeywords: [{ ...input, matchType: "NEGATIVE_EXACT", state: "ENABLED" }] });
  return String(firstSuccess(data, "negativeKeywords").negativeKeywordId ?? "");
}

export async function removeNegativeKeyword(sellerId: string, id: string): Promise<void> {
  const call = await adsSession(sellerId);
  firstSuccess(await call("post", "/sp/negativeKeywords/delete", NEG_KEYWORD, { negativeKeywordIdFilter: { include: [id] } }), "negativeKeywords");
}

export async function addNegativeProduct(sellerId: string, input: { campaignId: string; adGroupId: string; asin: string }): Promise<string> {
  const call = await adsSession(sellerId);
  const data = await call("post", "/sp/negativeTargets", NEG_TARGET, {
    negativeTargetingClauses: [{ campaignId: input.campaignId, adGroupId: input.adGroupId, expression: [{ type: "ASIN_SAME_AS", value: input.asin.toUpperCase() }], state: "ENABLED" }]
  });
  const done = firstSuccess(data, "negativeTargetingClauses");
  return String(done.targetId ?? done.negativeTargetId ?? "");
}

export async function removeNegativeProduct(sellerId: string, id: string): Promise<void> {
  const call = await adsSession(sellerId);
  firstSuccess(await call("post", "/sp/negativeTargets/delete", NEG_TARGET, { negativeTargetIdFilter: { include: [id] } }), "negativeTargetingClauses");
}

export async function productAdEnabled(sellerId: string, adId: string): Promise<boolean> {
  const call = await adsSession(sellerId);
  const data = await call("post", "/sp/productAds/list", PRODUCT_AD, { adIdFilter: { include: [adId] }, maxResults: 1 });
  return ((data.productAds ?? []) as Array<{ state?: string }>)[0]?.state === "ENABLED";
}

export async function setProductAdState(sellerId: string, adId: string, state: "ENABLED" | "PAUSED"): Promise<void> {
  const call = await adsSession(sellerId);
  firstSuccess(await call("put", "/sp/productAds", PRODUCT_AD, { productAds: [{ adId, state }] }), "productAds");
}

export async function createProductAd(sellerId: string, input: { campaignId: string; adGroupId: string; sku: string }): Promise<string> {
  const call = await adsSession(sellerId);
  const data = await call("post", "/sp/productAds", PRODUCT_AD, { productAds: [{ ...input, state: "ENABLED" }] });
  return String(firstSuccess(data, "productAds").adId ?? "");
}
