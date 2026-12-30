// Which products get a "start a small ad" card: listed, in stock, not selling, not being shown in ads,
// no listing errors, and still earning the owner's minimum profit. Pure, so it can be tested.
export type AdStartInput = { sku: string; asin: string | null; name: string; quantity: number | null; errorIssues: number; imageCount: number | null; ordersLast14: number; orders60: number; ageDays?: number | null };

export function pickAdStarts(all: AdStartInput[], passesProfit: Set<string>, excluded: Set<string>, max: number): AdStartInput[] {
  const seen = new Set<string>();
  return all
    .filter((i) => i.asin && (i.quantity ?? 0) >= 2 && i.errorIssues === 0 && (i.imageCount ?? 1) > 0 && i.ordersLast14 === 0 && !(i.ageDays != null && i.ageDays < 3))
    .filter((i) => passesProfit.has(i.sku) && !excluded.has(i.sku))
    .sort((a, b) => b.orders60 - a.orders60 || a.sku.localeCompare(b.sku))
    .filter((i) => !seen.has(i.asin as string) && Boolean(seen.add(i.asin as string)))
    .slice(0, Math.max(0, max));
}

export type GroupRow = { campaign_id: string | null; ad_group_id: string | null; campaign_name: string | null; orders: number | null };

// The automatic-targeting ad group that brought the most orders is where a new product is added.
export function bestAutoGroup(rows: GroupRow[], autoCampaigns: Set<string>): { campaignId: string; adGroupId: string; name: string } | null {
  const groups = new Map<string, { campaignId: string; adGroupId: string; name: string; orders: number }>();
  for (const r of rows) {
    if (!r.campaign_id || !r.ad_group_id || !autoCampaigns.has(r.campaign_id)) continue;
    const g = groups.get(r.ad_group_id) ?? { campaignId: r.campaign_id, adGroupId: r.ad_group_id, name: r.campaign_name ?? "your automatic campaign", orders: 0 };
    g.orders += Number(r.orders ?? 0);
    groups.set(r.ad_group_id, g);
  }
  const best = [...groups.values()].sort((a, b) => b.orders - a.orders)[0];
  return best ? { campaignId: best.campaignId, adGroupId: best.adGroupId, name: best.name } : null;
}
