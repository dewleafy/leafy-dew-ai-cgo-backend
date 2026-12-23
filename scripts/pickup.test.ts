import assert from "node:assert/strict";
import { complaintText, dueOrders, indiaHour } from "../src/modules/pickup-check/pickup-math";

const now = new Date("2026-12-24T13:00:00Z"); // 6:30 pm in India
const order = { AmazonOrderId: "1", OrderStatus: "Shipped", FulfillmentChannel: "MFN", EasyShipShipmentStatus: "PendingPickUp", LatestShipDate: "2026-12-24T18:29:59Z" };
assert.equal(indiaHour(now), 18);
assert.deepEqual(dueOrders([order], now), [{ orderId: "1", shipBy: "2026-12-24", scheduled: true }]);
assert.equal(dueOrders([{ ...order, EasyShipShipmentStatus: "PickedUp" }], now).length, 0);
assert.equal(dueOrders([{ ...order, LatestShipDate: "2026-12-26T18:29:59Z" }], now).length, 0);
assert.equal(dueOrders([{ ...order, OrderStatus: "Canceled" }], now).length, 0);
assert.equal(dueOrders([{ ...order, OrderStatus: "Unshipped", EasyShipShipmentStatus: undefined }], now)[0].scheduled, false);
assert.match(complaintText(dueOrders([order], now), now), /Order 1 \(ship by 2026-12-24\)/);
// Never claim a pickup was booked when it was not.
assert.equal(complaintText(dueOrders([{ ...order, EasyShipShipmentStatus: "PendingSchedule" }], now), now), "");
console.log("pickup tests passed");
