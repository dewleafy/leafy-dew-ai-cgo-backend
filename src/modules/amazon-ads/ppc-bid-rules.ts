// PPC bid and negative-keyword rules, kept as pure functions (no database) so they can be tested
// and tuned in one place.
//
// Why these rules exist (from the Helium 10 Ads Academy study and the 17 Dec 2026 account review):
//   - A "lower the bid" card must say by how much. The new bid is worked out as
//       average click cost x target ACOS / actual ACOS
//     but each step is capped, because one big cut can stop the ad being shown at all.
//   - A search term with clicks and no sale is NOT proof of a bad term at a low conversion rate.
//     At 1.2% conversion, 8 clicks with no sale happens about 9 times in 10 by chance and 20 clicks
//     about 8 times in 10. So the old "8 clicks or Rs 25" negative rule was far too quick.
//     The negative limit is now 20 clicks, or spend that has already cost more than the product
//     can afford for one sale.

/** Biggest cut a single suggestion may ask for (30% = bid goes to 70% of today's average click cost). */
export const BID_STEP_CAP_PERCENT = 30;

/** A zero-sale term becomes a negative candidate at this many clicks... */
export const NEGATIVE_MIN_CLICKS = 20;

/** ...or once its spend passes this limit (Rs). The limit is the most the product can afford to spend
 *  to win one sale (price x break-even ACOS), kept between the floor and ceiling below. */
export const NEGATIVE_COST_FLOOR = 50;
export const NEGATIVE_COST_CEILING = 300;
export const NEGATIVE_COST_DEFAULT = 100;

export type BidSuggestion = {
  /** What the numbers are based on. We only know the average click cost, not the bid set in Amazon. */
  basis: "AVERAGE_CLICK_COST";
  currentAverageCpc: number;
  /** Suggested new maximum bid for this term (Rs), after the step cap. */
  suggestedMaxBid: number;
  /** Negative number: how far the suggestion is below the current average click cost. */
  changePercent: number;
  /** The bid that would reach the target ACOS in one go (before the cap). */
  fullFixBid: number;
  /** True when one step reaches the target; false when more steps will probably be needed. */
  reachesTargetInOneStep: boolean;
  /** Highest average click cost at which this term would just break even, at the same conversion and order value. */
  breakEvenCpc: number | null;
  stepCapPercent: number;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Suggested bid for a term that sells but costs too much per sale.
 * Returns null when there is nothing sensible to suggest (no clicks, no sales, or already within target).
 */
export function computeBidSuggestion(input: {
  /** Average click cost actually paid over the period (Rs). */
  cpc: number;
  /** Actual ACOS in percent, null when there were no sales. */
  acos: number | null;
  /** The ACOS to aim for, in percent. */
  targetAcos: number;
  /** Product break-even ACOS in percent, when known. */
  breakEvenAcos: number | null;
}): BidSuggestion | null {
  const { cpc, acos, targetAcos, breakEvenAcos } = input;

  if (!(cpc > 0) || acos === null || !(acos > 0) || !(targetAcos > 0) || acos <= targetAcos) {
    return null;
  }

  const fullFixBid = (cpc * targetAcos) / acos;
  const cappedBid = cpc * (1 - BID_STEP_CAP_PERCENT / 100);
  const suggestedMaxBid = round2(Math.max(fullFixBid, cappedBid));

  return {
    basis: "AVERAGE_CLICK_COST",
    currentAverageCpc: round2(cpc),
    suggestedMaxBid,
    changePercent: round2((suggestedMaxBid / cpc - 1) * 100),
    fullFixBid: round2(fullFixBid),
    reachesTargetInOneStep: fullFixBid >= cappedBid,
    breakEvenCpc: breakEvenAcos !== null && breakEvenAcos > 0 ? round2((cpc * breakEvenAcos) / acos) : null,
    stepCapPercent: BID_STEP_CAP_PERCENT
  };
}

/** Spend (Rs) at which a term with no sales becomes a negative candidate even before the click limit. */
export function negativeCostLimit(input: { sellingPrice: number | null; breakEvenAcos: number | null }): number {
  const { sellingPrice, breakEvenAcos } = input;

  if (sellingPrice === null || breakEvenAcos === null || !(sellingPrice > 0) || !(breakEvenAcos > 0)) {
    return NEGATIVE_COST_DEFAULT;
  }

  const affordableSpendForOneSale = (sellingPrice * breakEvenAcos) / 100;
  return round2(Math.min(Math.max(affordableSpendForOneSale, NEGATIVE_COST_FLOOR), NEGATIVE_COST_CEILING));
}

/** A term with no sales is a negative candidate at the click limit, or once its spend passes the cost limit. */
export function isNegativeCandidate(input: { clicks: number; cost: number; sales: number; costLimit: number }): boolean {
  return input.sales === 0 && (input.clicks >= NEGATIVE_MIN_CLICKS || input.cost >= input.costLimit);
}
