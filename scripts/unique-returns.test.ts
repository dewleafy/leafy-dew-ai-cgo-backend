import assert from "node:assert/strict";
import { uniqueReturns } from "../src/modules/returns/unique-returns";

const copy = { amazon_order_id: "A", sku: "S", quantity: 1, return_date: "2026-12-04T00:00:00Z", license_plate_number: null, raw_payload: {} };
assert.equal(uniqueReturns([copy, copy, copy, copy]).length, 1);
// Two return numbers for one unit ordered count once.
const one = { ...copy, raw_payload: { "order quantity": "1" } };
assert.equal(uniqueReturns([{ ...one, license_plate_number: "R1" }, { ...one, license_plate_number: "R2" }]).length, 1);
// Two units ordered and two returns count twice.
const two = { ...copy, raw_payload: { "order quantity": "2" } };
assert.equal(uniqueReturns([{ ...two, license_plate_number: "R1" }, { ...two, license_plate_number: "R2" }]).length, 2);
assert.equal(uniqueReturns([copy, { ...copy, amazon_order_id: "B" }]).length, 2);
console.log("unique returns tests passed");
