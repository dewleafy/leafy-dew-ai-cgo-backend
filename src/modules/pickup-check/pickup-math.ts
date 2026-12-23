// Which orders are due for pickup and still with the seller. Pure, so it can be tested.
export type RawOrder = { AmazonOrderId?: unknown; OrderStatus?: unknown; FulfillmentChannel?: unknown; EasyShipShipmentStatus?: unknown; LatestShipDate?: unknown };
export type Due = { orderId: string; shipBy: string; scheduled: boolean };

export const indiaDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export const indiaHour = (d: Date) => Number(d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }));

export function dueOrders(orders: RawOrder[], now: Date): Due[] {
  const today = indiaDay(now);
  return orders.flatMap((o) => {
    const status = String(o.OrderStatus ?? "");
    const easy = String(o.EasyShipShipmentStatus ?? "");
    const shipBy = Date.parse(String(o.LatestShipDate ?? ""));
    if (o.FulfillmentChannel !== "MFN" || !["Unshipped", "PartiallyShipped", "Shipped"].includes(status) || !Number.isFinite(shipBy)) return [];
    // Easy Ship says where the parcel is; without it, only an unshipped order counts.
    const waiting = easy ? ["PendingSchedule", "PendingPickUp"].includes(easy) : status !== "Shipped";
    const day = indiaDay(new Date(shipBy));
    return waiting && day <= today ? [{ orderId: String(o.AmazonOrderId), shipBy: day, scheduled: easy === "PendingPickUp" }] : [];
  });
}

// Only claims what Amazon's own record shows: a pickup is called scheduled only when it is.
export function complaintText(due: Due[], now: Date): string {
  const booked = due.filter((d) => d.scheduled);
  if (!booked.length) return "";
  const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  return [
    "Subject: Easy Ship pickup not done",
    "",
    `Pickup was scheduled for the order(s) below, but they had not been collected by ${time}.`,
    ...booked.map((d) => `Order ${d.orderId} (ship by ${d.shipBy})`),
    "",
    "Please arrange the pickup urgently, and do not count these orders in my Late Dispatch Rate, as the delay is in collection.",
    "Thank you."
  ].join("\n");
}
