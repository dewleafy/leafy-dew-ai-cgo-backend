// Rules for the only automatic step: LOWER an ad bid. It never raises a bid, never spends more,
// and does nothing unless every lock is open.
import { MIN_CLICKS_TO_JUDGE, safeBid } from "../scorecard/scorecard-math";

export const LIMITS = { maxStep: 0.3, minBid: 1, minClicks: MIN_CLICKS_TO_JUDGE, restDays: 7, perDay: 3, days: 30 };

export type Locks = { trialFinished: boolean; reviewed: boolean; switchedOn: boolean; ppcLiveOn: boolean };
export const allOpen = (l: Locks) => l.trialFinished && l.reviewed && l.switchedOn && l.ppcLiveOn;

export type TargetStats = { bid: number; clicks: number; orders: number; spend: number; sales: number; profitPerOrder: number; price: number; adLimit?: number | null };

// The new, lower bid, or null when nothing should change.
export function lowerBid(t: TargetStats): number | null {
  if (t.clicks < LIMITS.minClicks || t.price <= 0 || t.profitPerOrder <= 0 || !(t.bid > LIMITS.minBid)) return null;
  // The margin rule's limit per order when known, otherwise break-even.
  const allowed = t.adLimit ?? t.profitPerOrder;
  const losing = t.sales > 0 ? t.spend / t.sales > allowed / t.price : t.spend > allowed;
  if (!losing) return null;
  const safe = safeBid(Math.min(t.orders, t.clicks), t.clicks, allowed);
  if (!safe || safe.bid >= t.bid) return null;
  const next = Math.ceil(Math.max(safe.bid, t.bid * (1 - LIMITS.maxStep), LIMITS.minBid) * 100) / 100;
  return next < t.bid ? next : null;
}
