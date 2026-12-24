// Reads and lowers Sponsored Products target bids. Also holds the signed-in session for the other ad changes.
import axios from "axios";
import { logger } from "../../utils/logger";
import { getAmazonAdsAccessToken } from "./amazon-ads-token.service";
import { loadAmazonAdsCampaignContext } from "./amazon-ads.controller";

const HOSTS: Record<string, string> = { NA: "https://advertising-api.amazon.com", EU: "https://advertising-api-eu.amazon.com", FE: "https://advertising-api-fe.amazon.com" };

export async function adsSession(sellerId: string) {
  const context = await loadAmazonAdsCampaignContext(sellerId);
  if (!context.ok) throw new Error(context.message);
  const token = await getAmazonAdsAccessToken(context.connection.id);
  const host = HOSTS[context.connection.region];
  if (!host) throw new Error("Unknown Amazon Ads region.");
  return async (method: "post" | "put", path: string, type: string, body: unknown): Promise<Record<string, unknown>> => {
    const response = await axios({
      method, url: `${host}${path}`, data: body, timeout: 30000,
      headers: {
        Authorization: `Bearer ${token}`,
        "Amazon-Advertising-API-ClientId": process.env.AMAZON_ADS_CLIENT_ID ?? "",
        "Amazon-Advertising-API-Scope": context.profile.profile_id,
        "Content-Type": type, Accept: type
      }
    });
    return response.data as Record<string, unknown>;
  };
}

export type LiveTarget = { targetId: string; bid: number; enabled: boolean };
type Clause = { targetId?: string; bid?: number; state?: string; adGroupId?: string };

// Current bid of each target; a target with no bid of its own uses its ad group's default bid.
export async function readTargetBids(sellerId: string, targetIds: string[]): Promise<LiveTarget[]> {
  if (!targetIds.length) return [];
  const call = await adsSession(sellerId);
  const data = await call("post", "/sp/targets/list", "application/vnd.spTargetingClause.v3+json", { maxResults: 100, targetIdFilter: { include: targetIds.slice(0, 100) } });
  const clauses = (data.targetingClauses ?? []) as Clause[];
  const needDefault = [...new Set(clauses.filter((c) => !c.bid && c.adGroupId).map((c) => String(c.adGroupId)))];
  const defaults = new Map<string, number>();
  if (needDefault.length) {
    const groups = await call("post", "/sp/adGroups/list", "application/vnd.spAdGroup.v3+json", { maxResults: 100, adGroupIdFilter: { include: needDefault } });
    for (const g of (groups.adGroups ?? []) as Array<{ adGroupId?: string; defaultBid?: number }>) defaults.set(String(g.adGroupId), Number(g.defaultBid ?? 0));
  }
  return clauses.map((c) => ({ targetId: String(c.targetId), bid: Number(c.bid || defaults.get(String(c.adGroupId)) || 0), enabled: c.state === "ENABLED" }));
}

export async function writeTargetBid(sellerId: string, targetId: string, bid: number): Promise<void> {
  const call = await adsSession(sellerId);
  const data = await call("put", "/sp/targets", "application/vnd.spTargetingClause.v3+json", { targetingClauses: [{ targetId, bid }] });
  const result = (data.targetingClauses ?? {}) as { success?: unknown[] };
  if (!result.success?.length) {
    logger.warn("Amazon did not accept a bid change.", { targetId });
    throw new Error("Amazon did not accept the bid change.");
  }
}
