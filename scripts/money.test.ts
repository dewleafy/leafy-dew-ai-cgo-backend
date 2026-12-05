import { buildMoneySummaryFromLines, brandOf, computeCancelRate, summariseReturns, returnReasonLabel, buildMoneyActions, summariseAds, evaluateAdLimits, proposalCandidates, buildWeeklyRows, buildMorningSnapshot, brandMatches, validateAdRules, buildContentQueue } from "../src/modules/money/money.service";

let failed = 0;
const t = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  " + extra}`); if (!ok) failed++; };
const near = (a: number | null | undefined, b: number) => a !== null && a !== undefined && Math.abs(a - b) < 0.011;

type L = { amazon_order_id: string | null; transaction_type: string; amount_type: string | null; amount_description: string; amount: number; sku: string | null; quantity_purchased: number | null; posted_date: string };
const d = "2026-10-01T00:00:00Z";
const l = (o: string | null, type: string, at: string | null, desc: string, amount: number, sku: string | null = null, q: number | null = null): L =>
  ({ amazon_order_id: o, transaction_type: type, amount_type: at, amount_description: desc, amount, sku, quantity_purchased: q, posted_date: d });

const TT = "Ziro kart_LD25TTP002_New";
const BUDH = "LD-26-BUDH-04-001";
const lines: L[] = [
  // A: order refunded (real pattern from the settlement)
  l("A", "Order", "ItemPrice", "Principal", 211.02, BUDH, 1), l("A", "Order", "ItemFees", "Fixed closing fee", -2, BUDH, 1), l("A", "Order", "ItemFees", "Fixed closing fee IGST", -0.36, BUDH, 1),
  l("A", "Order", "ItemPrice", "Product Tax", 37.98, BUDH, 1), l("A", "Order", "ItemTCS", "TCS-IGST", -1.05, BUDH, 1),
  l("A", "Refund", "ItemPrice", "Principal", -211.02, BUDH), l("A", "Refund", "ItemFees", "Refund commission", -50, BUDH), l("A", "Refund", "ItemFees", "Refund commission IGST", -9, BUDH),
  l("A", "other-transaction", "other-transaction", "Amazon Easy Ship Charges", -59), l("A", "other-transaction", "other-transaction", "MFNPostagePurchaseCompleteIGST", -10.62),
  // B: two units, one order
  l("B", "Order", "ItemPrice", "Principal", 845.76, TT, 2), l("B", "Order", "ItemFees", "Fixed closing fee", -44, TT, 2), l("B", "Order", "ItemFees", "Fixed closing fee IGST", -7.92, TT, 2),
  l("B", "other-transaction", "other-transaction", "Amazon Easy Ship Charges", -79), l("B", "other-transaction", "other-transaction", "MFNPostagePurchaseCompleteIGST", -14.22),
  // C: promo, then refunded
  l("C", "Order", "ItemPrice", "Principal", 422.88, TT, 1), l("C", "Order", "ItemFees", "Fixed closing fee", -23, TT, 1), l("C", "Order", "ItemFees", "Fixed closing fee IGST", -4.14, TT, 1), l("C", "Order", "Promotion", "Promo rebates", -42.29, TT, 1),
  l("C", "Refund", "ItemPrice", "Principal", -422.88, TT), l("C", "Refund", "ItemFees", "Refund commission", -75, TT), l("C", "Refund", "ItemFees", "Refund commission IGST", -13.5, TT), l("C", "Refund", "Promotion", "Promo rebates", 42.29, TT),
  l("C", "other-transaction", "other-transaction", "Amazon Easy Ship Charges", -79), l("C", "other-transaction", "other-transaction", "MFNPostagePurchaseCompleteIGST", -14.22),
  // account level
  l(null, "ServiceFee", "Cost of Advertising", "TransactionTotalAmount", -2371.1),
  l(null, "other-transaction", "other-transaction", "Fee Adjustment", 65.31),
  l(null, "other-transaction", "other-transaction", "Payable to Amazon", -1747.3)
];
const noCostLines: L[] = [l("D", "Order", "ItemPrice", "Principal", 100, "NOCOST", 1), l("D", "Order", "ItemFees", "Fixed closing fee", -10, "NOCOST", 1)];
const costs = new Map([[TT, { name: "Test Tube Planter", cost: 90, packaging: 15, repack: 10 }], [BUDH, { name: "Buddha set", cost: 40, packaging: 10, repack: 10 }]]);
const base = { costs, names: new Map<string, string>(), brand: "BOTH" as const, window: { startDate: "2026-09-17", endDate: "2026-10-07" }, available: { earliest: "2026-09-05", latest: "2026-10-07" }, today: "2026-12-04" };

const r = buildMoneySummaryFromLines({ ...base, lines });
const tt = r.products.find((p) => p.sku === TT)!;
const bu = r.products.find((p) => p.sku === BUDH)!;
t("test tube revenue (promo and refund cancel out on C)", near(tt.revenue, 845.76), String(tt.revenue));
t("test tube fees = B 145.14 + C 208.86", near(tt.amazonFees, 354), String(tt.amazonFees));
t("test tube units sold 3, returned 1", tt.unitsSold === 3 && tt.unitsReturned === 1);
t("test tube cost = 2 kept x 105 + 1 returned x 10", near(tt.productAndPackagingCost, 220), String(tt.productAndPackagingCost));
t("test tube profit 271.76", near(tt.profitBeforeAds, 271.76), String(tt.profitBeforeAds));
t("buddha refunded order loses 140.98", near(bu.profitBeforeAds, -140.98) && bu.status === "LOSS", String(bu.profitBeforeAds));
t("GST on sale and TCS are not income", near(bu.revenue, 0));
t("ad spend 2371.10", near(r.totals.adSpend, 2371.1), String(r.totals.adSpend));
t("profit before ads includes fee adjustment 65.31", near(r.totals.profitBeforeAds, 271.76 - 140.98 + 65.31), String(r.totals.profitBeforeAds));
t("profit after ads", near(r.totals.profitAfterAds, 271.76 - 140.98 + 65.31 - 2371.1), String(r.totals.profitAfterAds));
t("payable to Amazon is not a cost", near(r.totals.amazonFees, 354 + 130.98 - 65.31), String(r.totals.amazonFees));
t("cash movement counts every line", near(r.totals.cashMovement, lines.reduce((a, x) => a + x.amount, 0)), String(r.totals.cashMovement));
const s = r.perRs100!;
t("per Rs 100 adds up to 100", s && near(s.productCost + s.packagingCost + s.amazonFees + s.shipping + s.returnsAndOther + s.profitBeforeAds, 100), JSON.stringify(s));

const rc = buildMoneySummaryFromLines({ ...base, lines: [...lines, ...noCostLines] });
const nc = rc.products.find((p) => p.sku === "NOCOST")!;
t("product without cost shows NEEDS_COST_DATA, no guessed profit", nc.status === "NEEDS_COST_DATA" && nc.profitBeforeAds === null);
t("missing cost is counted and per Rs 100 is hidden", rc.totals.productsNeedingCost === 1 && rc.perRs100 === null);

const rz = buildMoneySummaryFromLines({ ...base, lines, brand: "ZIRO_KART" });
t("Ziro Kart view hides Leafy Dew product and account-level ads", rz.products.length === 1 && rz.totals.adSpend === 0);
const rl = buildMoneySummaryFromLines({ ...base, lines, brand: "LEAFY_DEW" });
t("Leafy Dew view shows only the Buddha set", rl.products.length === 1 && rl.products[0].sku === BUDH);
t("brand detection", brandOf("Ziro Kart_LD25GP002WS_New", null) === "Ziro Kart" && brandOf("WR-JQYD-GFQE", "Leafy Dew Test Tube") === "Leafy Dew");
t("stale data is flagged", r.availableData.isStale === true);
// Ad spend counted by spend day from the Ads reports (instead of the settlement invoice lines)
const ads = { total: 300, bySku: new Map([[TT, 180], [BUDH, 50]]) };
const ra = buildMoneySummaryFromLines({ ...base, lines, ads });
t("ads reports replace the settlement invoice lines", near(ra.totals.adSpend, 300) && ra.adSpendSource === "ADS_REPORTS", String(ra.totals.adSpend));
t("profit after ads uses the ads-report total", near(ra.totals.profitAfterAds, ra.totals.profitBeforeAds - 300));
t("each product shows its own ad spend", near(ra.products.find((p) => p.sku === TT)?.adSpend, 180) && near(ra.products.find((p) => p.sku === BUDH)?.adSpend, 50));
const rza = buildMoneySummaryFromLines({ ...base, lines, brand: "ZIRO_KART", ads });
t("brand view counts only that brand's ads", near(rza.totals.adSpend, 180), String(rza.totals.adSpend));
const rfb = buildMoneySummaryFromLines({ ...base, lines, ads: null });
t("no ads reports falls back to the settlement lines", near(rfb.totals.adSpend, 2371.1) && rfb.adSpendSource === "SETTLEMENT");
const cr = computeCancelRate(["Shipped", "Shipped", "Canceled", "Cancelled", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped", "Shipped"]);
t("cancel rate 2 of 18 = 11.11% and at risk", cr.cancelled === 2 && near(cr.ratePercent, 11.11) && cr.level === "AT_RISK", JSON.stringify(cr));
t("no orders gives 0% and OK", computeCancelRate([]).level === "OK");
const rr = summariseReturns([
  { sku: "A", product_name: "Tube A", reason: "CR-DEFECTIVE", quantity: 1 },
  { sku: "A", product_name: "Tube A", reason: "CR-DEFECTIVE", quantity: 1 },
  { sku: "A", product_name: "Tube A", reason: "UND-UNKNOWN", quantity: 1 },
  { sku: "B", product_name: "Pot B", reason: "CR-NOT_COMPATIBLE", quantity: null }
]);
t("returns total and top reason", rr.totalUnits === 4 && rr.reasons[0].label === "Defective or does not work" && rr.reasons[0].units === 2 && near(rr.reasons[0].percent, 50));
t("returns grouped per product, worst first", rr.products[0].sku === "A" && rr.products[0].units === 3 && rr.products[0].topReason === "Defective or does not work" && rr.products[1].units === 1);
t("unknown reason code is made readable", returnReasonLabel("CR-SOME_NEW_THING") === "Some new thing" && returnReasonLabel(null) === "No reason given");
const okCancel = computeCancelRate(["Shipped", "Shipped"]);
const acts = buildMoneyActions({ cancel: cr, returns: rr, products: [{ sku: "A", productName: "Tube A", unitsSold: 3, profitBeforeAds: -50 }], productsNeedingCost: 2, profitBeforeAds: 100, adSpend: 80 });
t("actions: cancel and returns come first, as HIGH", acts[0].level === "HIGH" && acts.slice(0, 2).map((a) => a.id).sort().join() === "cancel-rate,returns-hotspot", acts.map((a) => a.id).join());
t("actions: cost, losing product and heavy ads are included", ["needs-cost", "losing-product", "ads-heavy"].every((id) => acts.some((a) => a.id === id)));
t("actions: nothing to do when all is fine", buildMoneyActions({ cancel: okCancel, returns: summariseReturns([]), products: [], productsNeedingCost: 0, profitBeforeAds: 100, adSpend: 10 }).length === 0);
const cancelLine = { amazon_order_id: "CANC-1", transaction_type: "Order", amount_type: "Amazon Fees", amount_description: "Order Cancellation Charge", amount: -100, sku: null, quantity_purchased: null, posted_date: "2026-11-10" };
const rcn = buildMoneySummaryFromLines({ ...base, lines: [...lines, cancelLine as never] });
const rcz2 = buildMoneySummaryFromLines({ ...base, lines: [...lines, cancelLine as never], brand: "ZIRO_KART" });
t("charges with no product are listed separately", rcn.accountLevel.items.some((i) => i.label.includes("cancellation") && near(i.amount, 100)) && near(rcn.accountLevel.total, 100 + (buildMoneySummaryFromLines({ ...base, lines }).accountLevel.total)), JSON.stringify(rcn.accountLevel));
t("brand views do not show account-level charges", rcz2.accountLevel.total === 0 && rcz2.accountLevel.items.length === 0);
const actsC = buildMoneyActions({ cancel: cr, returns: summariseReturns([]), products: [], productsNeedingCost: 0, profitBeforeAds: 100, adSpend: 10, cancellationCharges: 1566.22, windowLabel: "31 Oct to 29 Nov" });
t("cancel suggestion shows the rupees charged", actsC[0].detail.includes("1,566") && actsC[0].detail.includes("31 Oct to 29 Nov"), actsC[0].detail);
const ad = summariseAds([{ day: "2026-12-01", cost: 100, sales: 0, orders: 0, clicks: 50 }, { day: "2026-12-02", cost: 150, sales: 300, orders: 1, clicks: 80 }], [{ sku: "A", name: "A", spend: 10, sales: 0, orders: 0 }, { sku: "B", name: "B", spend: 240, sales: 300, orders: 1 }], 14);
t("ads totals, ACOS and cost per order", near(ad.totals.spend, 250) && near(ad.totals.acosPercent, 83.33) && near(ad.totals.costPerOrder, 250) && ad.latestDay === "2026-12-02", JSON.stringify(ad.totals));
t("ads: no sales gives no ACOS; products sorted by spend", summariseAds([{ day: "d", cost: 5, sales: 0, orders: 0, clicks: 1 }], [], 7).totals.acosPercent === null && ad.products[0].sku === "B");
const actsAd = buildMoneyActions({ cancel: okCancel, returns: summariseReturns([]), products: [], productsNeedingCost: 0, profitBeforeAds: 100, adSpend: 10, recentAds: { days: 7, spend: 658, sales: 313, orders: 1 } });
t("ads spending more than they sell is flagged HIGH", actsAd.length === 1 && actsAd[0].id === "ads-not-paying" && actsAd[0].level === "HIGH" && actsAd[0].title.includes("658"), JSON.stringify(actsAd));
t("small or paying ad spend is not flagged", buildMoneyActions({ cancel: okCancel, returns: summariseReturns([]), products: [], productsNeedingCost: 0, profitBeforeAds: 1000, adSpend: 10, recentAds: { days: 7, spend: 200, sales: 100, orders: 1 } }).length === 0);
const lim = evaluateAdLimits(
  [{ sku: "S", name: "Seller", spend: 467, orders: 4 }, { sku: "N", name: "NoOrders", spend: 91, orders: 0 }, { sku: "T", name: "Tiny", spend: 40, orders: 0 }, { sku: "G", name: "Good", spend: 100, orders: 0 }, { sku: "Z", name: "Zero", spend: 0, orders: 0 }],
  new Map([["S", 8], ["G", 2]])
);
const byS = (k: string) => lim.find((r) => r.sku === k);
t("selling product: Rs 30 limit, 467/8 = 58 is over", byS("S")?.selling === true && byS("S")?.limitPerOrder === 30 && byS("S")?.status === "OVER");
t("non-selling product: Rs 60 limit; 100/2 = 50 is watch", byS("G")?.selling === false && byS("G")?.limitPerOrder === 60 && byS("G")?.status === "WATCH", JSON.stringify(byS("G")));
t("no orders: over after one order's allowance, watch below it", byS("N")?.status === "OVER" && byS("T")?.status === "WATCH" && !byS("Z"));
t("over-limit rows sort first", lim[0].status === "OVER");
const actsLim = buildMoneyActions({ cancel: okCancel, returns: summariseReturns([]), products: [], productsNeedingCost: 0, profitBeforeAds: 1000, adSpend: 10, adLimits: lim });
t("over-limit ads produce a suggestion", actsLim.some((a) => a.id === "ads-over-limit" && a.title.startsWith("2 ad products")), JSON.stringify(actsLim.map((a) => a.title)));
t("only over-limit products with no orders become proposals", proposalCandidates(lim).map((r) => r.sku).join() === "N", proposalCandidates(lim).map((r) => r.sku).join());
const wk = buildWeeklyRows(
  { orders: 6, sales: 2400, cancelled: 0, adSpend: 400, adOrders: 4, adSales: 1600, returns: 2 },
  { orders: 4, sales: 1800, cancelled: 2, adSpend: 500, adOrders: 2, adSales: 600, returns: 5 }
);
const wv = (k: string) => wk.find((r) => r.key === k)?.verdict;
t("weekly: more orders and sales are better", wv("orders") === "BETTER" && wv("sales") === "BETTER");
t("weekly: less ad spend, returns and cancellations are better", wv("adSpend") === "BETTER" && wv("returns") === "BETTER" && wv("cancelled") === "BETTER");
t("weekly: ad cost per order 100 vs 250 is better", wk.find((r) => r.key === "adCostPerOrder")?.thisWeek === 100 && wk.find((r) => r.key === "adCostPerOrder")?.lastWeek === 250 && wv("adCostPerOrder") === "BETTER");
t("weekly: spend with no ad orders is worse, equal is same", buildWeeklyRows({ orders: 1, sales: 1, cancelled: 0, adSpend: 100, adOrders: 0, adSales: 0, returns: 0 }, { orders: 1, sales: 1, cancelled: 0, adSpend: 100, adOrders: 2, adSales: 100, returns: 0 }).filter((r) => ["adCostPerOrder", "orders"].includes(r.key)).map((r) => r.verdict).join() === "SAME,WORSE");
const mm = new Map([["2026-12-03", { orders: 2, sales: 900.4, adSpend: 194, adOrders: 0 }], ["2026-12-02", { orders: 3, sales: 1200, adSpend: 157.15, adOrders: 1 }]]);
const ms = buildMorningSnapshot(mm, "2026-12-03", ["2026-12-03", "2026-12-02", "2026-12-01"]);
t("morning: yesterday and 7-day totals", ms.yesterday.orders === 2 && ms.yesterday.sales === 900 && ms.last7.orders === 5 && ms.last7.adSpend === 351 && buildMorningSnapshot(new Map(), "x", ["x"]).yesterday.orders === 0);
t("brand matching: Ziro by sku or name, otherwise Leafy Dew", brandMatches("ZIRO_KART", "Ziro kart_LD25TTP002_New", null) && !brandMatches("LEAFY_DEW", "Ziro kart_LD25TTP002_New", null) && brandMatches("LEAFY_DEW", "ABC-123", "Leafy Dew Buddha") && brandMatches("ZIRO_KART", "ABC-123", "Ziro Kart Pot") && brandMatches("BOTH", null, null));
const okRules = validateAdRules({ adLimitSelling: 25, adLimitOther: 50, sellingOrders: 4 });
t("rules: valid numbers accepted", okRules.ok && okRules.rules.adLimitOther === 50);
t("rules: selling limit above the other limit is refused", !validateAdRules({ adLimitSelling: 70, adLimitOther: 60, sellingOrders: 5 }).ok);
t("rules: nonsense is refused", !validateAdRules({ adLimitSelling: "abc", adLimitOther: 60, sellingOrders: 5 }).ok && !validateAdRules({ adLimitSelling: 30, adLimitOther: 5000, sellingOrders: 5 }).ok && !validateAdRules({ adLimitSelling: 30, adLimitOther: 60, sellingOrders: 2.5 }).ok);
const custom = evaluateAdLimits([{ sku: "S", name: "Seller", spend: 200, orders: 4 }], new Map([["S", 4]]), { adLimitSelling: 40, adLimitOther: 90, sellingOrders: 4 });
t("rules: custom limits are used (4 orders counts as selling, 200/4 = 50 vs limit 40)", custom[0].selling === true && custom[0].limitPerOrder === 40 && custom[0].status === "OVER", JSON.stringify(custom[0]));
const cq = buildContentQueue(
  [{ id: "1", sku: "Ziro kart_A", product_name: "Ziro bag", draft_type: "TITLE", reason: "short", status: "DRAFTED" }, { id: "2", sku: "LD1", product_name: "Leafy mat", draft_type: "BULLETS", reason: null, status: "DRAFTED" }, { id: "3", sku: "LD2", product_name: "x", draft_type: "T", reason: null, status: "REJECTED" }],
  [{ id: "a", planned_date: "2026-12-01", platform: "INSTAGRAM", format: "REEL", caption: "old approved", status: "APPROVED", product_asin: null }, { id: "b", planned_date: "2026-12-10", platform: "INSTAGRAM", format: "REEL", caption: "later approved", status: "APPROVED", product_asin: null }, { id: "c", planned_date: "2026-12-06", platform: "FACEBOOK", format: "POST", caption: "needs review", status: "PENDING_APPROVAL", product_asin: null }],
  "2026-12-04");
t("content: counts waiting listing, waiting social, upcoming approved", cq.waitingListing === 2 && cq.waitingSocial === 1 && cq.approvedUpcomingSocial === 1, JSON.stringify(cq));
t("content: past approved posts are skipped and waiting items come first", cq.items.length === 4 && cq.items[0].waiting && !cq.items[cq.items.length - 1].waiting);
t("content: brand filter limits listing drafts", buildContentQueue([{ id: "1", sku: "Ziro kart_A", product_name: "Ziro bag", draft_type: "T", reason: null, status: "DRAFTED" }, { id: "2", sku: "LD1", product_name: "Leafy mat", draft_type: "T", reason: null, status: "DRAFTED" }], [], "2026-12-04", "ZIRO_KART").items[0]?.title.includes("Ziro") === true);
import("../src/modules/money/recovery").then((r) => {
  const base = { sku: "S", name: "Test", asin: null, quantity: 20, price: 399, completeness: 95, errorIssues: 0, imageCount: 7, ordersLast14: 0, orders15to60: 0, ordersEver: 0, returns60: 0, orders60: 0, adImpr7: 0, adClicks7: 0, adCost7: 0, adOrders7: 0 };
  t("recovery: never-sold product is a new-product case", r.classifyCase(base) === "NEW_NO_SALES");
  t("recovery: sold before then stopped", r.classifyCase({ ...base, ordersEver: 5, orders15to60: 5 }) === "STOPPED_SELLING");
  t("recovery: big drop is slowing down", r.classifyCase({ ...base, ordersEver: 12, orders15to60: 10, ordersLast14: 1 }) === "SLOWING_DOWN");
  t("recovery: steady seller is left alone", r.classifyCase({ ...base, ordersEver: 12, orders15to60: 10, ordersLast14: 3 }) === null);
  const bad = r.judgeFactors({ ...base, quantity: 0, imageCount: 2, adImpr7: 20 });
  t("recovery: out of stock, thin listing and low views are flagged", ["stock", "listing", "seen"].every((k) => bad.find((x) => x.key === k)?.status === "PROBLEM"));
  const clicks = r.judgeFactors({ ...base, adImpr7: 2000, adClicks7: 40, adCost7: 120 });
  t("recovery: clicks without orders points at price or listing page", clicks.find((x) => x.key === "buys")?.status === "PROBLEM" && clicks.find((x) => x.key === "seen")?.status === "OK");
  const plan = r.buildRecoveryPlans([{ ...base, quantity: 0, imageCount: 2 }])[0];
  t("recovery: restock comes first and checkpoints are day 2, 4, 7", plan.steps[0].action.startsWith("Restock") && plan.checkpoints.map((c) => c.day).join() === "2,4,7");
  t("recovery: day 2 moves to the next step instead of waiting", plan.checkpoints[0].ifNotWorking.includes("step 2"));
  const calm = r.buildRecoveryPlans([{ ...base, adImpr7: 2000, adClicks7: 10 }])[0];
  t("recovery: when nothing measurable is wrong, it says so", calm.steps[0].action.startsWith("Nothing obviously wrong"));
  const order = r.buildRecoveryPlans([{ ...base, sku: "A", name: "Never sold thin stock", quantity: 2 }, { ...base, sku: "B", name: "Got clicks", adImpr7: 2000, adClicks7: 30 }, { ...base, sku: "C", name: "Stopped", ordersEver: 6, orders15to60: 6 }]).map((p) => p.sku).join("");
  t("recovery: products with buyer interest are listed before never-sold thin stock", order === "CBA", order);
  import("../src/modules/money/recovery-engine").then((e) => {
    const rules = { adLimitSelling: 30, adLimitOther: 60, sellingOrders: 5 };
    const base = { adImprPerDay: 10, adClicksPerDay: 0.5, adCostPerDay: 2 };
    const none = { days: 2, orders: 0, adImpr: 20, adClicks: 0, adCost: 5 };
    t("engine: checkpoints are day 2, 4 and 7", e.checkpointFor(1) === 0 && e.checkpointFor(2) === 2 && e.checkpointFor(5) === 4 && e.checkpointFor(9) === 7);
    t("engine: an order means success", e.decideCheck(2, base, { ...none, orders: 1 }, 0, 3, rules).decision === "SUCCESS");
    t("engine: spend past the stop rule with no order stops spending", e.decideCheck(2, base, { ...none, adCost: 70 }, 0, 3, rules).decision === "STOP_SPEND");
    t("engine: no movement on day 2 moves to the next step", e.decideCheck(2, base, none, 0, 3, rules).decision === "NEXT_STEP");
    t("engine: rising views keep the plan going", e.decideCheck(2, base, { ...none, adImpr: 120 }, 0, 3, rules).decision === "KEEP");
    t("engine: no movement and no steps left keeps waiting for day 7", e.decideCheck(4, base, { ...none, days: 4 }, 2, 3, rules).decision === "KEEP");
    t("engine: day 7 with no order fails the plan", e.decideCheck(7, base, { ...none, days: 7 }, 1, 3, rules).decision === "FAIL");
    console.log(failed ? "FAILED" : "ALL PASSED");
    process.exit(failed ? 1 : 0);
  });
});

