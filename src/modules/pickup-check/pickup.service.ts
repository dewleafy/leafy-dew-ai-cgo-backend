import { supabase } from "../../db/supabase";
import { amazonSpGet } from "../amazon-sp/amazon-sp-client.service";
import { getAmazonSpAccessTokenFor, requireConnectedConnection } from "../amazon-sp/amazon-sp.service";
import { complaintText, dueOrders, indiaDay, indiaHour, type RawOrder } from "./pickup-math";

// Reads today's order states from Amazon. It changes nothing and sends nothing to Amazon.
export const CHECK_HOUR = 18;

export async function checkPickups(sellerId: string) {
  const connection = await requireConnectedConnection(sellerId);
  const accessToken = await getAmazonSpAccessTokenFor(connection.id);
  const orders: RawOrder[] = [];
  let next: string | undefined;
  for (let page = 0; page < 3; page += 1) {
    const response = await amazonSpGet<{ payload?: { Orders?: RawOrder[]; NextToken?: string }; Orders?: RawOrder[]; NextToken?: string }>({
      path: "/orders/v0/orders", accessToken, region: connection.region, stage: "PICKUP_CHECK",
      query: next ? { NextToken: next } : { MarketplaceIds: connection.marketplace_id, CreatedAfter: new Date(Date.now() - 10 * 86400000).toISOString() }
    });
    const body = response.payload ?? response;
    orders.push(...(body.Orders ?? []));
    next = body.NextToken;
    if (!next) break;
  }
  const now = new Date();
  const due = dueOrders(orders, now);
  const late = indiaHour(now) >= CHECK_HOUR;
  return { checkedAt: now.toISOString(), ordersRead: orders.length, withPickupState: orders.filter((o) => o.EasyShipShipmentStatus).length, afterCheckTime: late, due, complaint: late ? complaintText(due, now) : "" };
}

// From 6 pm the result is saved once a day (and kept up to date), so there is a record of what was waiting.
export async function recordPickups(sellerId: string): Promise<string> {
  const now = new Date();
  if (indiaHour(now) < CHECK_HOUR) return "Pickup check: waits for 6 pm.";
  const result = await checkPickups(sellerId);
  const name = `Pickup check ${indiaDay(now)}`;
  const { data, error } = await supabase.from("experiments").select("id").eq("seller_id", sellerId).eq("engine_key", "PICKUP_CHECK").eq("name", name).limit(1);
  if (error) throw new Error("Could not read the pickup record.");
  const row = { before_metrics: { checkedAt: result.checkedAt, due: result.due }, updated_at: now.toISOString() };
  const saved = data?.[0]
    ? await supabase.from("experiments").update(row).eq("id", data[0].id)
    : await supabase.from("experiments").insert({ ...row, seller_id: sellerId, engine_key: "PICKUP_CHECK", experiment_type: "OTHER", name, experiment_name: name, status: "PAUSED" });
  if (saved.error) throw new Error("Could not save the pickup record.");
  return `Pickup check: ${result.due.length} order(s) still waiting.`;
}
