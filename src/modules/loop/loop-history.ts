import { supabase } from "../../db/supabase";
import { getScorecard } from "../scorecard/scorecard.service";
import { winRate } from "./loop-math";

// How often finished changes of each kind worked. Used to order the next suggestions.
export async function getWinRates(sellerId: string): Promise<Record<string, number>> {
  const { data, error } = await supabase.from("experiments").select("experiment_key, result_status").eq("seller_id", sellerId).eq("engine_key", "P4_LOOP").eq("status", "COMPLETED").limit(500);
  if (error) throw new Error("Could not load past results.");
  const counts: Record<string, { wins: number; tests: number }> = {};
  for (const row of data ?? []) {
    const kind = String(row.experiment_key ?? "").split(":")[2];
    if (!kind) continue;
    counts[kind] ??= { wins: 0, tests: 0 };
    counts[kind].tests += 1;
    if (row.result_status === "WON") counts[kind].wins += 1;
  }
  return Object.fromEntries(Object.entries(counts).map(([kind, c]) => [kind, winRate(c.wins, c.tests)]));
}

// Profit figures on the day a test starts, so it is judged with the same ones.
export async function getTestHistory(sellerId: string) {
  const card = await getScorecard(sellerId, 30);
  return {
    profit: new Map(card.products.map((p) => [p.asin, p.profitBeforeAds])),
    breakEven: new Map(card.products.map((p) => [p.asin, p.breakEvenAcos]))
  };
}
