import { supabase } from "../../db/supabase";
import { planExtension } from "./calendar-math";

export async function extendCalendar(sellerId: string): Promise<number> {
  const { data, error } = await supabase.from("social_content_log").select("*").eq("seller_id", sellerId).eq("platform", "INSTAGRAM").order("planned_date", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  const added = planExtension((data ?? []) as Array<Record<string, unknown> & { planned_date: string | null; content_type: string | null; title: string | null }>, new Date().toISOString().slice(0, 10));
  if (!added.length) return 0;
  // Only the plan is copied, never anything about an earlier posting.
  const rows = added.map(({ id: _id, created_at: _c, updated_at: _u, posted_date: _p, ...row }) => ({
    ...row, status: "PLANNED",
    // A "salary week" or "festival week" tag belongs to the old date.
    notes: typeof row.notes === "string" ? row.notes.replace(/\[[^\]]*week[^\]]*\]\s*/gi, "") : row.notes
  }));
  const saved = await supabase.from("social_content_log").insert(rows);
  if (saved.error) throw new Error(saved.error.message);
  return rows.length;
}
