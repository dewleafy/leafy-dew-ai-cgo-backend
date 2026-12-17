// Dummy values so env validation passes; no real network or database is touched.
for (const [k, v] of Object.entries({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x", APP_BASE_URL: "http://x", ENCRYPTION_KEY: "x", AMAZON_LWA_CLIENT_ID: "x", AMAZON_LWA_CLIENT_SECRET: "x", AMAZON_APP_ID: "x" })) process.env[k] ??= v;

let pass = 0, fail = 0;
function check(label: string, cond: boolean, extra = "") { (cond ? pass++ : fail++); console.log((cond ? "PASS " : "FAIL ") + label + (extra ? "  -> " + extra : "")); }

(async () => {
  const { titleLengthComponent } = await import("../src/modules/listing-optimizer/listing-optimizer.service");
  const full = 40; // title length part of the score is worth up to 40 points
  const term = (n: number | null) => titleLengthComponent(n).term;

  check("unknown length scores 0 and is marked missing", term(null) === 0);
  check("a 60-character title gets full marks", term(60) === full, String(term(60)));
  check("40 and 75 characters both get full marks", term(40) === full && term(75) === full);
  check("a 20-character title gets half marks (too little information)", term(20) === 20, String(term(20)));
  check("a 76-character title loses a little (just over Amazon's limit)", term(76) < full && term(76) > 39, String(term(76)));
  check("an old-style 150-character title now scores 0", term(150) === 0, String(term(150)));
  check("a 190-character title scores 0", term(190) === 0);
  check("the old sweet spot (150 to 200) no longer beats a 60-character title", term(60) > term(170));
  check("score never goes negative or above the maximum", [0, 1, 39, 75, 100, 400].every((n) => term(n) >= 0 && term(n) <= full));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
