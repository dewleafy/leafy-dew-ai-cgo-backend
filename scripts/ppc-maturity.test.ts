// Dummy values so env validation passes; no real network or database is touched.
for (const [k, v] of Object.entries({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x", APP_BASE_URL: "http://x", ENCRYPTION_KEY: "x", AMAZON_LWA_CLIENT_ID: "x", AMAZON_LWA_CLIENT_SECRET: "x", AMAZON_APP_ID: "x", DB_CACHE_MS: "0" })) process.env[k] ??= v;
let ECONS: Record<string, any> = {}; let ROWS: any[] = []; let CAMPAIGNS: any[] = [];
const ASIN_A = "B0AAAAAAAA";
let ADV: any[] = [{ campaign_id: "C1", ad_group_id: "G1", advertised_asin: ASIN_A, advertised_sku: "SKU-A", cost: 100 }];
const setEcon = (status: string) => { ECONS = { [ASIN_A]: econ(status, ASIN_A) }; };
// Fake PostgREST over fetch: the REAL supabase-js client talks to this, so real query code runs.
(globalThis as any).fetch = async (url: any, init: any = {}) => {
  const u = new URL(String(url)); const table = u.pathname.split("/").pop();
  const accept = String((init.headers && (init.headers["Accept"] || init.headers.accept)) || (init.headers?.get && init.headers.get("accept")) || "");
  const single = accept.includes("vnd.pgrst.object");
  let body: any = [];
  if (table === "amazon_ads_search_term_daily_metrics") body = ROWS;
  else if (table === "amazon_ads_advertised_product_daily_metrics") body = ADV;
  else if (table === "amazon_product_economics") {
    const wanted = (u.searchParams.get("asin") ?? "").replace(/^in\.\(|\)$/g, "").split(",").map((s) => s.replace(/"/g, "").trim()).filter(Boolean);
    body = Object.values(ECONS).filter((r: any) => wanted.includes(r.asin)).sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
  }
  else if (table === "amazon_ads_campaigns") body = CAMPAIGNS;
  else if (table === "amazon_sp_orders") body = SOLD > 0 ? [{ amazon_order_id: "O1" }] : [];
  else if (table === "amazon_sp_order_items") body = SOLD > 0 ? [{ asin: ASIN_A, quantity_ordered: SOLD }] : [];
  else if (table === "amazon_sp_returns") body = RETURNED > 0 ? [{ asin: ASIN_A, quantity: RETURNED }] : [];
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
let SOLD = 0, RETURNED = 0; // units sold / returned for ASIN_A over the last 90 days (fake)
let getAmazonAdsPpcRecommendations: any;

const econ = (status: string, asin = ASIN_A, createdAt = "2026-09-30") => ({ asin, selling_price: 500, landed_cost: 200, amazon_fee_estimate: 80, shipping_fee_estimate: 40, non_ad_cost: 320, target_profit: 60, max_allowable_ad_spend: 60, target_acos: 20, break_even_acos: 30, profit_status: status, created_at: createdAt });
// build per-day rows for a term: days = list of day offsets (1..), totals split evenly
function term(name: string, days: number[], t: { imp: number; clk: number; cost: number; sales: number; orders: number }, camp = "C1", grp = "G1") {
  return days.map((d) => ({ report_date: `2026-09-${String(30 - d).padStart(2, "0")}`, campaign_id: camp, campaign_name: "Camp", ad_group_id: grp, ad_group_name: "Grp", search_term: name,
    impressions: t.imp / days.length, clicks: t.clk / days.length, cost: t.cost / days.length, sales: t.sales / days.length, orders: t.orders / days.length }));
}
let pass = 0, fail = 0;
function check(label: string, cond: boolean, extra = "") { (cond ? pass++ : fail++); console.log((cond ? "PASS " : "FAIL ") + label + (extra ? "  -> " + extra : "")); }
const where = (r: any, term: string) => { for (const k of Object.keys(r)) if (Array.isArray(r[k]) && k !== "heldBackTerms" && r[k].some((i: any) => i.searchTerm === term)) return k; return "(none)"; };

(async () => {
  ({ getAmazonAdsPpcRecommendations } = await import("../src/modules/amazon-ads/amazon-ads-ppc-recommendation.service"));
  // ---------- Scenario 1: live situation — latest economics row is FAIL (as in your 515 cards)
  setEcon("FAIL");
  ROWS = [
    ...term("B0C1C84839", [3], { imp: 1, clk: 1, cost: 4, sales: 0, orders: 0 }),                 // the real 1-click example
    ...term("thin two clicks", [2], { imp: 30, clk: 2, cost: 8, sales: 0, orders: 0 }),
    ...term("solid waste term", [1,2,3,4,5,6,7,8,9,10], { imp: 900, clk: 40, cost: 300, sales: 0, orders: 0 }) // mature, many clicks
  ];
  let r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 1] economics = FAIL");
  check("1-click ASIN term NO LONGER a profit-risk card", where(r, "B0C1C84839") !== "profitRiskWarnings", "now in: " + where(r, "B0C1C84839"));
  const hb = r.heldBackTerms.find((h) => h.searchTerm === "B0C1C84839");
  check("1-click term is listed as held back with reasons", !!hb && hb.originalCategory === "profitRiskWarnings", hb ? hb.reasons.join(" | ") : "missing");
  check("2-click term NOT a profit-risk card", where(r, "thin two clicks") !== "profitRiskWarnings", "now in: " + where(r, "thin two clicks"));
  check("mature 40-click/10-day term still flagged (not over-suppressed)", where(r, "solid waste term") === "profitRiskWarnings", "in: " + where(r, "solid waste term"));
  check("summary reports held-back count", (r.summary.heldBackForImmatureData ?? 0) === 2, String(r.summary.heldBackForImmatureData));

  // ---------- Scenario 2: economics PASS — negatives / bid-down / harvesting rules
  setEcon("PASS");
  ROWS = [
    ...term("neg too new", [1,2], { imp: 400, clk: 22, cost: 60, sales: 0, orders: 0 }),                      // 22 clicks but 2 days
    ...term("neg mature", [1,3,5,8,9], { imp: 500, clk: 22, cost: 60, sales: 0, orders: 0 }),                // 22 clicks (limit 20), 9-day span
    ...term("neg by spend", [1,3,5,8,9], { imp: 500, clk: 10, cost: 160, sales: 0, orders: 0 }),             // 10 clicks but Rs 160 (limit Rs 150 = 500 x 30%)
    ...term("neg not yet", [1,3,5,8,9], { imp: 500, clk: 12, cost: 90, sales: 0, orders: 0 }),               // 12 clicks, Rs 90: old rule blocked it, new rule only watches
    ...term("bid one bad day", [1], { imp: 200, clk: 10, cost: 120, sales: 400, orders: 3 }),                // ACOS 30%
    ...term("bid enough days", [1,2,3,4], { imp: 200, clk: 10, cost: 120, sales: 400, orders: 3 }),
    ...term("harvest new", [1,2,3], { imp: 300, clk: 8, cost: 40, sales: 600, orders: 3 }),                  // good ACOS but only 3-day span
    ...term("harvest mature", [1,3,5,8,9], { imp: 300, clk: 8, cost: 40, sales: 600, orders: 3 })
  ];
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 2] economics = PASS");
  check("negative with 22 clicks but only 2 days -> held to watchlist", where(r, "neg too new") === "watchlistWasteTerms", where(r, "neg too new"));
  check("negative with 22 clicks over 9 days -> allowed", where(r, "neg mature") === "negativeKeywordCandidates", where(r, "neg mature"));
  check("negative by spend (10 clicks, Rs 160 >= Rs 150 limit) -> allowed", where(r, "neg by spend") === "negativeKeywordCandidates", where(r, "neg by spend"));
  check("12 clicks and Rs 90 with no sale is only watched (was a negative at 8 clicks)", where(r, "neg not yet") === "watchlistWasteTerms", where(r, "neg not yet"));
  const negItem = r.negativeKeywordCandidates.find((i) => i.searchTerm === "neg mature");
  check("negative reason states the limit and suggests a lower bid first for relevant terms", !!negItem && /20 clicks or Rs 150/.test(negItem.reason) && /lowering the bid first/.test(negItem.reason), negItem?.reason.slice(0, 120));
  check("no bid cut from ONE bad day", where(r, "bid one bad day") === "monitorOnlyTerms", where(r, "bid one bad day"));
  check("bid cut allowed with 4 days of data", where(r, "bid enough days") === "bidDownCandidates", where(r, "bid enough days"));
  const bidItem = r.bidDownCandidates.find((i) => i.searchTerm === "bid enough days");
  const sug: any = bidItem?.bidSuggestion;
  check("lower-bid card carries a suggested bid: Rs 12 average click cost, 30% ACOS vs 20% target -> capped 30% cut to Rs 8.4",
    !!sug && sug.currentAverageCpc === 12 && sug.suggestedMaxBid === 8.4 && sug.changePercent === -30 && sug.fullFixBid === 8 && sug.reachesTargetInOneStep === false, JSON.stringify(sug));
  check("suggestion shows the break-even click cost (Rs 12 at 30% break-even ACOS)", !!sug && sug.breakEvenCpc === 12, String(sug?.breakEvenCpc));
  check("reason text names the new bid and that it is based on average click cost", !!bidItem && /Rs 8\.4/.test(bidItem.reason) && /average click cost paid/.test(bidItem.reason), bidItem?.reason.slice(0, 140));
  check("a card that is not a lower-bid card has no suggested bid", (r.monitorOnlyTerms.find((i) => i.searchTerm === "bid one bad day")?.bidSuggestion ?? null) === null);
  check("exact-match harvest needs 7-day span (3 days held)", where(r, "harvest new") === "monitorOnlyTerms", where(r, "harvest new"));
  check("exact-match harvest allowed after 9-day span", where(r, "harvest mature") === "exactMatchOpportunities", where(r, "harvest mature"));

  // ---------- Scenario 3: scale only when profit rules PASS
  setEcon("RISK");
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 3] economics = RISK (not PASS)");
  check("no scaling (exact match) unless profit rules pass", where(r, "harvest mature") === "monitorOnlyTerms", where(r, "harvest mature"));
  const item = r.monitorOnlyTerms.find((i) => i.searchTerm === "harvest mature");
  check("held-back item carries explanation + dataMaturity", !!item && item.dataMaturity.status === "HELD_BACK" && /profit rules/.test(item.reason), item?.reason.slice(0, 110));
  // ---------- Scenario 5: several products in one account — each term judged on ITS OWN product
  const ASIN_B = "B0BBBBBBBB", ASIN_C = "B0CCCCCCCC";
  ECONS = { [ASIN_A]: econ("PASS", ASIN_A, "2026-09-01"), [ASIN_B]: econ("FAIL", ASIN_B, "2026-09-30") }; // B's row is NEWER: the old "latest row" bug would apply FAIL to everything
  ADV = [
    { campaign_id: "C1", ad_group_id: "G1", advertised_asin: ASIN_A, cost: 100 },   // passing product
    { campaign_id: "C2", ad_group_id: "G2", advertised_asin: ASIN_B, cost: 100 },   // failing product
    { campaign_id: "C4", ad_group_id: "G4", advertised_asin: ASIN_C, cost: 100 },   // product with no economics row
    { campaign_id: "C5", ad_group_id: "G5", advertised_asin: ASIN_A, cost: 300 },   // two products: A (more spend, PASS) ...
    { campaign_id: "C5", ad_group_id: "G5", advertised_asin: ASIN_B, cost: 50 }     // ... and B (FAIL)
    // C3/G3 intentionally absent from this list => unmapped ad group
  ];
  const good = { imp: 300, clk: 8, cost: 40, sales: 600, orders: 3 };
  ROWS = [
    ...term("t-passing", [1,3,5,8,9], good, "C1", "G1"),
    ...term("t-failing", [1,3,5,8,9], good, "C2", "G2"),
    ...term("t-unmapped", [1,3,5,8,9], good, "C3", "G3"),
    ...term("t-no-econ", [1,3,5,8,9], good, "C4", "G4"),
    ...term("t-mixed", [1,3,5,8,9], good, "C5", "G5")
  ];
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 5] five products/ad groups in one account");
  check("passing product's term is a normal exact-match opportunity (not poisoned by another product's FAIL)", where(r, "t-passing") === "exactMatchOpportunities", where(r, "t-passing"));
  check("failing product's term is a profit-risk warning", where(r, "t-failing") === "profitRiskWarnings", where(r, "t-failing"));
  check("unmapped ad group is blocked (cost data missing), never given another product's numbers", where(r, "t-unmapped") === "profitRiskWarnings", where(r, "t-unmapped"));
  check("product with no economics row is blocked", where(r, "t-no-econ") === "profitRiskWarnings", where(r, "t-no-econ"));
  check("ad group mixing a passing and a failing product cannot scale", where(r, "t-mixed") === "monitorOnlyTerms", where(r, "t-mixed"));
  const pe = (name: string) => r.exactMatchOpportunities.concat(r.profitRiskWarnings, r.monitorOnlyTerms).find((i: any) => i.searchTerm === name)?.profitEvidence;
  check("evidence names the product used", pe("t-passing")?.economicsAsin === ASIN_A && pe("t-passing")?.economicsSource === "AD_GROUP_ASIN", JSON.stringify({ a: pe("t-passing")?.economicsAsin, s: pe("t-passing")?.economicsSource }));
  check("evidence marks unmapped ad group", pe("t-unmapped")?.economicsSource === "UNMAPPED");
  check("evidence marks missing economics row", pe("t-no-econ")?.economicsSource === "NO_ECONOMICS_ROW");
  check("account summary counts terms lacking product economics (2: unmapped + no cost row; the FAIL product does have cost data)", r.summary.termsWithoutProductEconomics === 2, String(r.summary.termsWithoutProductEconomics));
  check("warning explains it", r.warnings.length === 1 && /no usable product cost data/.test(r.warnings[0]));

  // ---------- Scenario 6: high return rate blocks scale-ups even when unit economics PASS
  ECONS = { [ASIN_A]: econ("PASS", ASIN_A) };
  ADV = [{ campaign_id: "C1", ad_group_id: "G1", advertised_asin: ASIN_A, cost: 100 }];
  ROWS = [...term("harvest mature", [1,3,5,8,9], good, "C1", "G1")];
  SOLD = 20; RETURNED = 5; // 25% returned
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 6] economics PASS but 25% of units come back");
  check("high-return product is not scaled", where(r, "harvest mature") === "monitorOnlyTerms", where(r, "harvest mature"));
  const rr = r.monitorOnlyTerms.find((i: any) => i.searchTerm === "harvest mature");
  check("reason names the return risk", !!rr && /RETURN_RISK/.test(rr.reason), rr?.reason.slice(0, 120));
  SOLD = 20; RETURNED = 1; // 5% returned
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  check("normal return rate (5%) can still scale", where(r, "harvest mature") === "exactMatchOpportunities", where(r, "harvest mature"));
  SOLD = 4; RETURNED = 3; // tiny sample: 75% but only 4 units -> ignored as noise
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  check("tiny sample (4 units) is ignored, not treated as a return problem", where(r, "harvest mature") === "exactMatchOpportunities", where(r, "harvest mature"));
  SOLD = 0; RETURNED = 0;

  // ---------- Scenario 7: campaign setting warnings (placement boosts, up-and-down bidding)
  setEcon("PASS");
  ROWS = [...term("spender", [1,2,3], { imp: 300, clk: 30, cost: 200, sales: 0, orders: 0 }, "C1", "G1"), ...term("quiet", [1,2], { imp: 50, clk: 2, cost: 5, sales: 0, orders: 0 }, "C2", "G2")];
  CAMPAIGNS = [
    { campaign_id: "C1", name: "Big auto campaign", dynamic_bidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_REST_OF_SEARCH", percentage: 10 }, { placement: "PLACEMENT_PRODUCT_PAGE", percentage: 10 }] } },
    { campaign_id: "C2", name: "Quiet campaign", dynamic_bidding: { strategy: "AUTO_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_REST_OF_SEARCH", percentage: 50 }] } }
  ];
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  console.log("\n[Scenario 7] campaign settings");
  const bigWarn = r.warnings.find((w) => w.includes("Big auto campaign"));
  check("campaign with rest-of-search and product-page boosts that spent money gets a warning", !!bigWarn && /\+10% on rest of search and \+10% on product pages/.test(bigWarn), bigWarn?.slice(0, 160));
  check("warning says how much it spent", !!bigWarn && /spent Rs 200/.test(bigWarn), bigWarn?.slice(0, 60));
  check("down-only strategy is not warned about as up-and-down", !!bigWarn && !/up and down/.test(bigWarn));
  const quietWarn = r.warnings.find((w) => w.includes("Quiet campaign"));
  check("campaign with boosts and up-and-down bidding is also warned (spent Rs 5)", !!quietWarn && /\+50% on rest of search/.test(quietWarn) && /up and down/.test(quietWarn), quietWarn?.slice(0, 160));
  CAMPAIGNS = [{ campaign_id: "C3", name: "Never ran", dynamic_bidding: { strategy: "AUTO_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_REST_OF_SEARCH", percentage: 50 }] } }];
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  check("a campaign that spent nothing in the period is not warned about", !r.warnings.some((w) => w.includes("Never ran")));
  CAMPAIGNS = [{ campaign_id: "C1", name: "Top only", dynamic_bidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_TOP", percentage: 30 }] } }];
  r = await getAmazonAdsPpcRecommendations({ sellerId: "default", days: 14, targetAcos: 35 });
  check("a top-of-search boost alone is not warned about", !r.warnings.some((w) => w.includes("Top only")));
  CAMPAIGNS = [];

  // ---------- Scenario 4: previously SAVED recommendations re-entering the approval queue
  const { savedRecommendationMaturity } = await import("../src/modules/amazon-ads/ppc-data-maturity");
  console.log("\n[Scenario 4] saved ai_recommendations rows (ledger bridge filter)");
  const saved = (type: string, clicks: number, profitStatus = "PASS") => savedRecommendationMaturity({ recommendationType: type, evidence: { clicks }, profitEvidence: { profitStatus } });
  const { savedRecommendationAllowed } = await import("../src/modules/amazon-ads/ppc-data-maturity");
  const allowed = (type: string, evidence: Record<string, unknown>) => savedRecommendationAllowed({ recommendationType: type, evidence, profitEvidence: { profitStatus: "PASS" } });
  check("legacy saved negative candidate (40 clicks, no maturity stamp) is held back", allowed("NEGATIVE_KEYWORD_CANDIDATES", { clicks: 40 }) === false);
  check("saved negative candidate stamped MATURE is allowed", allowed("NEGATIVE_KEYWORD_CANDIDATES", { clicks: 40, dataMaturity: { status: "MATURE" } }) === true);
  check("saved negative candidate stamped HELD_BACK stays out", allowed("NEGATIVE_KEYWORD_CANDIDATES", { clicks: 40, dataMaturity: { status: "HELD_BACK" } }) === false);
  check("legacy saved watchlist row is still allowed", allowed("WATCHLIST_WASTE_TERMS", { clicks: 3 }) === true);
  check("saved PROFIT_RISK row with 1 click is held back", saved("PROFIT_RISK_WARNINGS", 1)?.status === "HELD_BACK");
  check("saved PROFIT_RISK row with 40 clicks passes", saved("PROFIT_RISK_WARNINGS", 40)?.status === "MATURE");
  check("saved scale row (exact match) without profit PASS is held back", saved("EXACT_MATCH_OPPORTUNITIES", 20, "RISK")?.status === "HELD_BACK");
  check("saved watchlist row is never gated", saved("WATCHLIST_WASTE_TERMS", 1)?.status === "MATURE");
  check("unknown recommendation type is left alone (null)", saved("SOMETHING_ELSE", 0) === null);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
