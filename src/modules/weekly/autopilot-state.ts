// The one saved record of automatic mode: on or off, and what it did.
import { supabase } from "../../db/supabase";
import type { Entry } from "./autopilot-math";

const KEY = "AUTOPILOT";
export type State = { on: boolean; log: Entry[] };

export async function loadAutopilot(sellerId: string): Promise<{ id: string | null; state: State }> {
  const { data, error } = await supabase.from("experiments").select("id, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load automatic mode.");
  const saved = data?.[0]?.before_metrics as Partial<State> | undefined;
  return { id: (data?.[0]?.id as string) ?? null, state: { on: saved?.on === true, log: saved?.log ?? [] } };
}

export async function saveAutopilot(sellerId: string, id: string | null, state: State): Promise<void> {
  const values = { before_metrics: { on: state.on, log: state.log.slice(-300) }, status: state.on ? "RUNNING" : "PAUSED", updated_at: new Date().toISOString() };
  const saved = id
    ? await supabase.from("experiments").update(values).eq("id", id)
    : await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name: "Automatic mode", experiment_name: "Automatic mode", ...values });
  if (saved.error) throw new Error("Could not save automatic mode.");
}

export async function autopilotOn(sellerId: string): Promise<boolean> {
  return (await loadAutopilot(sellerId)).state.on;
}
