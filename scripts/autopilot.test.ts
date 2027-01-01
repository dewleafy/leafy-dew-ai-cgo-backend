import assert from "node:assert/strict";
import { failedBefore, titleAllowance } from "../src/modules/weekly/autopilot-math";
import { acceptedOrThrow } from "../src/modules/listing-execution/amazon-answer";

const now = new Date("2027-01-05T12:00:00Z");
const sent = (at: string) => ({ at, kind: "TITLE_SENT", text: "" });
assert.equal(titleAllowance([], now), 1);
assert.equal(titleAllowance([sent("2027-01-04T12:00:00Z")], now), 0);
assert.equal(titleAllowance([sent("2027-01-02T12:00:00Z")], now), 2);
assert.equal(titleAllowance([sent("2027-01-02T12:00:00Z"), sent("2027-01-05T06:00:00Z"), sent("2027-01-05T07:00:00Z")], now), 0);
assert.equal(failedBefore([{ at: "", kind: "FAILED", text: "", ref: "a" }], "a"), true);
assert.equal(failedBefore([], "a"), false);
assert.deepEqual(acceptedOrThrow({ status: "ACCEPTED" }), { status: "ACCEPTED" });
assert.deepEqual(acceptedOrThrow({ status: "VALID" }), { status: "VALID" });
assert.throws(() => acceptedOrThrow({ status: "INVALID", issues: [{ severity: "ERROR", message: "Title too long." }] }), /Title too long/);
console.log("autopilot tests passed");
