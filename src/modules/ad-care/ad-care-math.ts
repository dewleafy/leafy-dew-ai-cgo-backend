// Rules for automatic ad care. Every change only reduces spend.
export const RULES = { days: 30, protectDays: 90, minClicks: 30, spendWithoutProfit: 150, minSpend: 60, perDay: 3, retryDays: 7, maxDataAgeDays: 4 };

export type SearchRow = { campaign_id: string | null; ad_group_id: string | null; campaign_name: string | null; search_term: string | null; clicks: number | null; cost: number | string | null; sales: number | string | null; orders: number | null };
export type AdRow = { ad_id: string | null; ad_group_id: string | null; campaign_name: string | null; advertised_asin: string | null; advertised_sku: string | null; clicks: number | null; cost: number | string | null; sales: number | string | null; orders: number | null };

type Common = { key: string; label: string; evidence: string; spend: number };
export type BlockChange = Common & { kind: "NEGATIVE_KEYWORD" | "NEGATIVE_PRODUCT"; campaignId: string; adGroupId: string; value: string };
export type PauseChange = Common & { kind: "PAUSE_AD"; adId: string; sku: string | null; asin: string | null };
export type Change = BlockChange | PauseChange;

const num = (v: unknown) => Number(v ?? 0) || 0;
const clean = (v: unknown) => String(v ?? "").trim().toLowerCase();
const OWN_BRAND = /leafy\s*dew|ziro\s*kart|zirokart|leafydew/i;
const isAsin = (v: string) => /^b0[a-z0-9]{8}$/.test(v);

// What one order may cost in ads (margin rule) for the product(s) of an ad group; the fixed limit when
// unknown. Never below minSpend, so nothing is stopped on a few rupees.
export function spendLimit(asins: Iterable<string>, profitByAsin: Map<string, number>): number {
  const known = [...asins].map((a) => profitByAsin.get(a)).filter((p): p is number => p !== undefined);
  return known.length ? Math.max(...known, RULES.minSpend) : RULES.spendWithoutProfit;
}

const evidence = (clicks: number, spend: number) => `${clicks} clicks, ₹${Math.round(spend)} spent, no order in ${RULES.days} days`;

export function planChanges(input: { searches: SearchRow[]; ads: AdRow[]; profitByAsin: Map<string, number>; soldTerms: Set<string>; soldAds: Set<string>; startedAds?: Set<string> }): Change[] {
  const groupAsins = new Map<string, Set<string>>();
  for (const a of input.ads) {
    if (!a.ad_group_id || !a.advertised_asin) continue;
    const set = groupAsins.get(a.ad_group_id) ?? new Set<string>();
    set.add(a.advertised_asin);
    groupAsins.set(a.ad_group_id, set);
  }

  const terms = new Map<string, { row: SearchRow; term: string; clicks: number; spend: number; sales: number; orders: number }>();
  for (const s of input.searches) {
    const term = clean(s.search_term);
    if (!term || !s.campaign_id || !s.ad_group_id) continue;
    const key = `${s.ad_group_id}|${term}`;
    const t = terms.get(key) ?? { row: s, term, clicks: 0, spend: 0, sales: 0, orders: 0 };
    t.clicks += num(s.clicks); t.spend += num(s.cost); t.sales += num(s.sales); t.orders += num(s.orders);
    terms.set(key, t);
  }

  const ads = new Map<string, { row: AdRow; clicks: number; spend: number; sales: number; orders: number }>();
  for (const a of input.ads) {
    if (!a.ad_id) continue;
    const t = ads.get(a.ad_id) ?? { row: a, clicks: 0, spend: 0, sales: 0, orders: 0 };
    t.clicks += num(a.clicks); t.spend += num(a.cost); t.sales += num(a.sales); t.orders += num(a.orders);
    ads.set(a.ad_id, t);
  }

  const changes: Change[] = [];
  for (const [key, t] of terms) {
    if (t.orders > 0 || t.sales > 0 || t.clicks < RULES.minClicks) continue;
    if (input.soldTerms.has(t.term) || OWN_BRAND.test(t.term)) continue;
    if (t.spend < spendLimit(groupAsins.get(t.row.ad_group_id as string) ?? [], input.profitByAsin)) continue;
    const product = isAsin(t.term);
    changes.push({
      kind: product ? "NEGATIVE_PRODUCT" : "NEGATIVE_KEYWORD", key: `neg|${key}`, spend: t.spend,
      campaignId: t.row.campaign_id as string, adGroupId: t.row.ad_group_id as string, value: t.term,
      label: `Block ${product ? "the product page" : "the search"} "${product ? t.term.toUpperCase() : t.term}" in ${t.row.campaign_name ?? "campaign"}`,
      evidence: evidence(t.clicks, t.spend)
    });
  }
  for (const [adId, t] of ads) {
    if (t.orders > 0 || t.sales > 0 || input.soldAds.has(adId)) continue;
    // An ad the owner started from the weekly list stops at the small limit, without waiting for clicks.
    const trial = input.startedAds?.has(adId) === true;
    if (!trial && t.clicks < RULES.minClicks) continue;
    if (t.spend < (trial ? RULES.minSpend : spendLimit(t.row.advertised_asin ? [t.row.advertised_asin] : [], input.profitByAsin))) continue;
    changes.push({
      kind: "PAUSE_AD", key: `ad|${adId}`, adId, sku: t.row.advertised_sku, asin: t.row.advertised_asin, spend: t.spend,
      label: `Pause the ad for ${t.row.advertised_sku ?? t.row.advertised_asin} in ${t.row.campaign_name ?? "campaign"}`,
      evidence: evidence(t.clicks, t.spend)
    });
  }
  return changes.sort((a, b) => b.spend - a.spend);
}
