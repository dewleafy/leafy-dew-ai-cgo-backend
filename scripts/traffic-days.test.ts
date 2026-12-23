import assert from "node:assert/strict";
import { pickTrafficDaysToRequest } from "../src/modules/sales-traffic/traffic-days";

const nowMs = Date.parse("2026-12-22T12:00:00Z");
const wanted = ["2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18"];

// Sales without visits (partial day) is asked again; a day asked in the last 20 hours is not.
assert.deepEqual(
  pickTrafficDaysToRequest({
    wanted,
    nowMs,
    rows: [{ snapshot_date: "2026-12-21", sessions: 0 }, { snapshot_date: "2026-12-19", sessions: 0 }, { snapshot_date: "2026-12-18", sessions: 90 }],
    jobs: [{ data_end_time: "2026-12-21T23:59:59Z", created_at: "2026-12-22T07:00:00Z" }, { data_end_time: "2026-12-18T23:59:59Z", created_at: "2026-12-22T07:00:00Z" }]
  }),
  ["2026-12-20", "2026-12-19"]
);

// A day with visits that was only fetched early gets one final refresh, then is left alone.
const rows = [{ snapshot_date: "2026-12-18", sessions: 90 }];
assert.deepEqual(pickTrafficDaysToRequest({ wanted: ["2026-12-18"], rows, nowMs, jobs: [{ data_end_time: "2026-12-18T23:59:59Z", created_at: "2026-12-19T06:00:00Z" }] }), ["2026-12-18"]);
assert.deepEqual(pickTrafficDaysToRequest({ wanted: ["2026-12-18"], rows, nowMs, jobs: [{ data_end_time: "2026-12-18T23:59:59Z", created_at: "2026-12-21T06:00:00Z" }] }), []);

console.log("traffic days tests passed");

// The day that has waited longest is asked for first.
assert.deepEqual(pickTrafficDaysToRequest({ wanted: ["2026-12-21", "2026-12-20"], rows: [], nowMs, jobs: [{ data_end_time: "2026-12-21T23:59:59Z", created_at: "2026-12-20T12:00:00Z" }, { data_end_time: "2026-12-20T23:59:59Z", created_at: "2026-12-19T12:00:00Z" }] }), ["2026-12-20", "2026-12-21"]);
