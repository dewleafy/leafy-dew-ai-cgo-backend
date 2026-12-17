// Campaign setting checks, kept as pure functions (no database) so they can be tested.
//
// Why: the Helium 10 Ads Academy audit videos show that extra bids set on "rest of search" and
// "product pages" can lift the click cost far above the bid, and that Amazon's "up and down"
// dynamic bidding can raise a bid by up to 100% in real time. Neither shows up in search-term
// reports, so the app warns about them for campaigns that actually spent money.
// Amazon Ads API values: LEGACY_FOR_SALES = dynamic bids, down only; AUTO_FOR_SALES = dynamic
// bids, up and down; MANUAL = fixed bids.

export type DynamicBidding = {
  strategy?: string | null;
  placementBidding?: Array<{ placement?: string | null; percentage?: number | string | null }> | null;
} | null;

export type CampaignSettingsRow = {
  campaignId: string;
  name: string | null;
  dynamicBidding: DynamicBidding;
};

export type PlacementBoosts = {
  topOfSearch: number;
  restOfSearch: number;
  productPage: number;
};

/** Max number of campaign lines added to the warnings, biggest spenders first. */
export const MAX_CAMPAIGN_SETTING_WARNINGS = 5;

function toPercent(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

export function readPlacementBoosts(dynamicBidding: DynamicBidding): PlacementBoosts {
  const boosts: PlacementBoosts = { topOfSearch: 0, restOfSearch: 0, productPage: 0 };

  for (const entry of dynamicBidding?.placementBidding ?? []) {
    const percentage = toPercent(entry?.percentage);
    if (entry?.placement === "PLACEMENT_TOP") boosts.topOfSearch = percentage;
    if (entry?.placement === "PLACEMENT_REST_OF_SEARCH") boosts.restOfSearch = percentage;
    if (entry?.placement === "PLACEMENT_PRODUCT_PAGE") boosts.productPage = percentage;
  }

  return boosts;
}

/**
 * One plain-English warning per campaign that spent money and has a boost on rest of search or product
 * pages, or Amazon's "up and down" bidding switched on. Top-of-search boosts alone are not warned about:
 * the course keeps them where they perform better.
 */
export function buildCampaignSettingWarnings(input: {
  campaigns: CampaignSettingsRow[];
  /** Spend per campaign over the period, in Rs. Campaigns with no spend are skipped. */
  spendByCampaign: Map<string, number>;
}): string[] {
  const lines: Array<{ spend: number; text: string }> = [];

  for (const campaign of input.campaigns) {
    const spend = input.spendByCampaign.get(campaign.campaignId) ?? 0;
    if (!(spend > 0)) continue;

    const boosts = readPlacementBoosts(campaign.dynamicBidding);
    const upAndDown = campaign.dynamicBidding?.strategy === "AUTO_FOR_SALES";
    const parts: string[] = [];

    if (boosts.restOfSearch > 0) parts.push(`+${boosts.restOfSearch}% on rest of search`);
    if (boosts.productPage > 0) parts.push(`+${boosts.productPage}% on product pages`);

    if (parts.length === 0 && !upAndDown) continue;

    const sentences: string[] = [];
    if (parts.length > 0) {
      sentences.push(
        `has ${parts.join(" and ")}. Extra bids there can push the click cost above the bid you set. Check ACOS by placement in the Ads console (campaign, bid adjustments) and keep a boost only where that placement performs better`
      );
    }
    if (upAndDown) {
      sentences.push(
        `${parts.length > 0 ? "It also uses" : "uses"} dynamic bids up and down, so Amazon may raise a bid by up to 100% in real time. Down only is the safer setting when the aim is profit`
      );
    }

    lines.push({ spend, text: `Campaign "${campaign.name ?? campaign.campaignId}" (spent Rs ${Math.round(spend)} in this period) ${sentences.join(". ")}.` });
  }

  return lines
    .sort((a, b) => b.spend - a.spend)
    .slice(0, MAX_CAMPAIGN_SETTING_WARNINGS)
    .map((line) => line.text);
}
