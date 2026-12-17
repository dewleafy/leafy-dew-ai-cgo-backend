import { buildCampaignSettingWarnings, MAX_CAMPAIGN_SETTING_WARNINGS, readPlacementBoosts } from "../src/modules/amazon-ads/ppc-campaign-settings";

let pass = 0, fail = 0;
function check(label: string, cond: boolean, extra = "") { (cond ? pass++ : fail++); console.log((cond ? "PASS " : "FAIL ") + label + (extra ? "  -> " + extra : "")); }

check("reads all three boosts", JSON.stringify(readPlacementBoosts({ placementBidding: [{ placement: "PLACEMENT_TOP", percentage: 80 }, { placement: "PLACEMENT_REST_OF_SEARCH", percentage: 30 }, { placement: "PLACEMENT_PRODUCT_PAGE", percentage: "40" }] })) === JSON.stringify({ topOfSearch: 80, restOfSearch: 30, productPage: 40 }));
check("missing, null and junk values read as 0", JSON.stringify(readPlacementBoosts(null)) === JSON.stringify({ topOfSearch: 0, restOfSearch: 0, productPage: 0 }) && readPlacementBoosts({ placementBidding: [{ placement: "PLACEMENT_TOP", percentage: "abc" }, { placement: "PLACEMENT_REST_OF_SEARCH", percentage: -5 }] }).topOfSearch === 0);

const base = (id: string, strategy: string, boosts: Array<[string, number]>) => ({ campaignId: id, name: "Camp " + id, dynamicBidding: { strategy, placementBidding: boosts.map(([placement, percentage]) => ({ placement, percentage })) } });
const spend = (m: Record<string, number>) => new Map(Object.entries(m));

check("no spend -> no warning", buildCampaignSettingWarnings({ campaigns: [base("A", "AUTO_FOR_SALES", [["PLACEMENT_REST_OF_SEARCH", 50]])], spendByCampaign: spend({ A: 0 }) }).length === 0);
check("top-of-search boost only -> no warning", buildCampaignSettingWarnings({ campaigns: [base("A", "LEGACY_FOR_SALES", [["PLACEMENT_TOP", 80]])], spendByCampaign: spend({ A: 100 }) }).length === 0);
check("no boosts and not up-and-down -> no warning", buildCampaignSettingWarnings({ campaigns: [base("A", "LEGACY_FOR_SALES", []), base("B", "MANUAL", [])], spendByCampaign: spend({ A: 100, B: 100 }) }).length === 0);
const w1 = buildCampaignSettingWarnings({ campaigns: [base("A", "LEGACY_FOR_SALES", [["PLACEMENT_REST_OF_SEARCH", 10]])], spendByCampaign: spend({ A: 1860.4 }) });
check("rest-of-search boost on a spender -> one warning with spend rounded", w1.length === 1 && /Camp A/.test(w1[0]) && /spent Rs 1860/.test(w1[0]) && /\+10% on rest of search/.test(w1[0]), w1[0]);
const w2 = buildCampaignSettingWarnings({ campaigns: [base("A", "AUTO_FOR_SALES", [])], spendByCampaign: spend({ A: 50 }) });
check("up-and-down alone -> warning about up to 100%", w2.length === 1 && /up to 100%/.test(w2[0]) && /uses dynamic bids up and down/.test(w2[0]), w2[0]);
const w3 = buildCampaignSettingWarnings({ campaigns: [base("A", "AUTO_FOR_SALES", [["PLACEMENT_PRODUCT_PAGE", 40]])], spendByCampaign: spend({ A: 50 }) });
check("boost plus up-and-down -> both in one line", w3.length === 1 && /product pages/.test(w3[0]) && /also uses dynamic bids up and down/.test(w3[0]), w3[0]);
const many = Array.from({ length: 9 }, (_, i) => base("C" + i, "AUTO_FOR_SALES", []));
const sp: Record<string, number> = {}; many.forEach((c, i) => (sp[c.campaignId] = (i + 1) * 10));
const w4 = buildCampaignSettingWarnings({ campaigns: many, spendByCampaign: spend(sp) });
check("capped at " + MAX_CAMPAIGN_SETTING_WARNINGS + " lines, biggest spender first", w4.length === MAX_CAMPAIGN_SETTING_WARNINGS && /Camp C8/.test(w4[0]), w4[0]);
check("campaign without a name falls back to its id", buildCampaignSettingWarnings({ campaigns: [{ campaignId: "Z9", name: null, dynamicBidding: { strategy: "AUTO_FOR_SALES" } }], spendByCampaign: spend({ Z9: 5 }) })[0]?.includes('"Z9"') === true);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
