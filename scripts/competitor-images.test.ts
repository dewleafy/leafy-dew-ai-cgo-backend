import { pickImageLinks, parseCompetitorReport, buildCompetitorPrompt } from "../src/modules/image-studio/competitor-images";
let failed = 0;
const t = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
const payload = { images: [{ images: [
  { link: "https://x/m2500.jpg", width: 2500, variant: "MAIN" }, { link: "https://x/m500.jpg", width: 500, variant: "MAIN" }, { link: "https://x/m75.jpg", width: 75, variant: "MAIN" },
  { link: "https://x/p2.jpg", width: 500, variant: "PT02" }, { link: "https://x/p1big.jpg", width: 2560, variant: "PT01" }, { link: "https://x/p1.jpg", width: 500, variant: "PT01" }, { link: "https://x/p1s.jpg", width: 75, variant: "PT01" }
] }] };
const l = pickImageLinks(payload);
t("pick: one link per picture, main first, smallest >= 400", JSON.stringify(l) === JSON.stringify(["https://x/m500.jpg", "https://x/p1.jpg", "https://x/p2.jpg"]), JSON.stringify(l));
t("pick: limit respected", pickImageLinks(payload, 2).length === 2);
t("pick: junk gives empty", pickImageLinks(null).length === 0 && pickImageLinks({ images: [] }).length === 0);
const g = [{ asin: "A1", title: "t", rank: 5, reviews: 9 }, { asin: "A2", title: "u", rank: null, reviews: null }];
const ok = parseCompetitorReport('x {"competitors":[{"types":["main","LIFESTYLE","bogus"]}],"gaps":[{"gap":"No size picture","seenIn":"Competitor 1","why":"scale"},{"gap":""}],"weTheyDont":["a"],"summary":"s"} y', g);
t("parse: gaps kept, empty dropped", !!ok && ok.gaps.length === 1);
t("parse: types normalised, missing competitor gets empty types", !!ok && ok.competitors[0].types.join() === "MAIN,LIFESTYLE,OTHER" && ok.competitors[1].types.length === 0);
t("parse: garbage rejected", parseCompetitorReport("nope", g) === null);
t("prompt: mentions both competitors", /Competitor 2 \(A2\): 5 pictures/.test(buildCompetitorPrompt("p", ["MAIN"], [], [{ asin: "A1", count: 3 }, { asin: "A2", count: 5 }])));
if (failed) { console.log("FAILED"); process.exit(1); } else console.log("ALL PASSED");
