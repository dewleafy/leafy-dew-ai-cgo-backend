import assert from "node:assert/strict";
import { CACHE_MS, createCachedFetch } from "../src/db/read-cache";
import { passportListingChanges, PassportSnapshot } from "../src/modules/amazon-sp/passport-changes";

const snapshot: PassportSnapshot = { id: "1", sku: "A", asin: "B1", product_name: "Pot", product_type: "HOME", category: "HOME", selling_price: "199.00", status: "ACTIVE", brand: "Leafy Dew" };
const listing = { sku: "A", asin: "B1", productName: "Pot", productType: "HOME", price: 199 };
const brand = { name: "Leafy Dew", isSecondary: false };

assert.deepEqual(passportListingChanges(snapshot, listing, brand, "ACTIVE"), {}, "unchanged product is not written");
assert.deepEqual(passportListingChanges(snapshot, { ...listing, price: 249, asin: "B2" }, brand, "ACTIVE"), { asin: "B2", selling_price: 249 });
assert.deepEqual(passportListingChanges({ ...snapshot, brand: "Hand typed" }, listing, brand, "NEEDS_REVIEW"), { status: "NEEDS_REVIEW" });
assert.deepEqual(passportListingChanges(snapshot, listing, { name: "Ziro kart", isSecondary: true }, "ACTIVE"), { brand: "Ziro kart" });

async function main() {
  let calls = 0;
  let time = 1000;
  const cached = createCachedFetch(async (_url, init) => {
    calls += 1;
    return init?.method && init.method !== "GET" ? new Response(null, { status: 204 }) : new Response(`[${calls}]`, { status: 200 });
  }, () => time);
  const url = "http://x/rest/v1/amazon_product_economics?select=*";
  const read = async (u = url) => (await cached(u, { method: "GET" })).text();

  assert.equal(await read(), "[1]");
  assert.equal(await read(), "[1]", "second read comes from memory");
  await cached("http://x/rest/v1/amazon_product_economics?id=eq.1", { method: "PATCH" });
  assert.equal(await read(), "[3]", "a write empties the cache");
  time += CACHE_MS + 1;
  assert.equal(await read(), "[4]", "cache expires");
  const other = "http://x/rest/v1/action_ledger?select=*";
  assert.notEqual(await read(other), await read(other), "other tables are never cached");
  console.log("egress tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
