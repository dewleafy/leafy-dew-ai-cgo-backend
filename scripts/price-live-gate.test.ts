// Tests the price-change send gates. Run: npx tsx scripts/price-live-gate.test.ts
import assert from "node:assert/strict";
import { assertPriceLiveAllowed } from "../src/modules/listing-execution/price-live-execution.service";

function expectBlocked(fn: () => void, pattern: RegExp) {
  assert.throws(fn, pattern);
}

function run() {
  delete process.env.PRICE_LIVE_ENABLED;
  delete process.env.PRICE_LIVE_SKU_ALLOWLIST;
  // Off by default: blocked even when approved.
  expectBlocked(() => assertPriceLiveAllowed("SKU-A", "APPROVED"), /switched off/);

  process.env.PRICE_LIVE_ENABLED = "on";
  // On, but SKU not on the allowlist: blocked.
  expectBlocked(() => assertPriceLiveAllowed("SKU-A", "APPROVED"), /allowlist/);

  process.env.PRICE_LIVE_SKU_ALLOWLIST = "SKU-B";
  // Allowlisted SKU but not approved: blocked.
  expectBlocked(() => assertPriceLiveAllowed("SKU-B", "PENDING"), /not approved/);
  // Other SKU on the list still blocked.
  expectBlocked(() => assertPriceLiveAllowed("SKU-A", "APPROVED"), /allowlist/);

  // All three conditions met: allowed.
  assert.doesNotThrow(() => assertPriceLiveAllowed("SKU-B", "APPROVED"));

  delete process.env.PRICE_LIVE_ENABLED;
  delete process.env.PRICE_LIVE_SKU_ALLOWLIST;
  console.log("price-live gate tests passed (5 checks)");
}

run();
