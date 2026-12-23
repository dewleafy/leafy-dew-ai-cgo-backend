// The things the owner writes down on the Marketing page, and what the app works out from them.
// One definition per kind drives both the checks here and the form on screen.
import { wilson } from "../scorecard/scorecard-math";

export type Field = { key: string; label: string; type: "text" | "number" | "date" | "choice"; options?: string[]; optional?: boolean; max?: number; min?: number };
export type Values = Record<string, string | number>;
type Kind = { key: string; section: "brand" | "growth" | "quality" | "decisions" | "overview"; title: string; help: string; fields: Field[]; reviewField?: string; results: (v: Values, today: string) => string[] };

const BRANDS = ["Leafy Dew", "Ziro kart"];
const text = (key: string, label: string, optional = false): Field => ({ key, label, type: "text", optional });
const num = (key: string, label: string, optional = false): Field => ({ key, label, type: "number", optional });
const date = (key: string, label: string, optional = false): Field => ({ key, label, type: "date", optional });
const choice = (key: string, label: string, options: string[], optional = false): Field => ({ key, label, type: "choice", options, optional });
const scale = (key: string, label: string): Field => ({ key, label, type: "number", min: 1, max: 5 });
const month = date("month", "Month (pick any day in it)");
const brand = choice("brand", "Brand", BRANDS);

const n = (v: Values, k: string) => Number(v[k] ?? 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const rs = (x: number) => `₹${Math.round(x).toLocaleString("en-IN")}`;
const share = (label: string, part: number, whole: number) => {
  const rate = wilson(Math.min(part, whole), whole);
  return rate ? `${label}: ${pct(rate.rate)} (likely between ${pct(rate.low)} and ${pct(rate.high)})` : `${label}: not enough data`;
};

export const RECORD_KINDS: Kind[] = [
  { key: "POSITION", section: "brand", title: "Brand promise", help: "One line each: who it is for, what you promise and what proves it. Every claim must be true.",
    fields: [brand, text("buyer", "Who is it for"), text("promise", "What you promise"), text("proof", "What proves it")],
    results: (v) => [`For ${v.buyer}, ${v.brand} promises: ${v.promise}. Proof: ${v.proof}.`] },
  { key: "FEEDBACK", section: "brand", title: "What buyers say", help: "Once a month, read your reviews and buyer questions and count. Do not type names or other buyer details.",
    fields: [brand, month, num("read", "Reviews and questions you read"), num("promise", "How many praise your main promise"), num("quality", "How many praise quality or durability"), num("care", "How many praise packing, care or service"), num("complaints", "How many complain")],
    results: (v) => {
      const read = n(v, "read");
      if (read < 20) return [`Too few to judge: ${read} read, 20 needed.`];
      const weaker = n(v, "care") < n(v, "quality") ? "Care is the weaker side: test care words (how it is packed, how to look after it)." : n(v, "quality") < n(v, "care") ? "Quality is the weaker side: test proof of quality (size, material, a comparison chart)." : "Quality and care are level.";
      return [share("Promise noticed", n(v, "promise"), read), share("Praise quality", n(v, "quality"), read), share("Praise care", n(v, "care"), read), share("Complaints", n(v, "complaints"), read), weaker];
    } },
  { key: "REVIEWS", section: "brand", title: "Review health", help: "Once a month, copy the star rating and review counts of a product from its Amazon page.",
    fields: [text("name", "Product"), month, { ...num("rating", "Average stars"), min: 1, max: 5 }, num("total", "Number of reviews"), num("low", "How many are 1 or 2 stars"), num("added", "New reviews this month")],
    results: (v) => [share("1 and 2 star reviews", n(v, "low"), n(v, "total")), n(v, "rating") < 4 ? "Rating is under 4: fix the main complaint before spending on ads." : "Rating is 4 or more.", `${n(v, "added")} new reviews this month.`] },
  { key: "LOYALTY", section: "brand", title: "Repeat buying", help: "If Seller Central shows you a repeat purchase rate, type it here once a month.",
    fields: [brand, month, { ...num("repeat", "Buyers who bought again (%)"), max: 95 }, num("earn", "Profit per order before ads (₹)"), num("cost", "Ad cost to get one first order (₹)")],
    results: (v) => {
      const value = n(v, "earn") / (1 - n(v, "repeat") / 100);
      return [`One buyer is worth about ${rs(value)} against ${rs(n(v, "cost"))} to get them.`, value >= n(v, "cost") ? "The first order pays back." : "It does not pay back yet: fix returns and ad cost before spending more."];
    } },
  { key: "RISK", section: "brand", title: "Risk list", help: "What could hurt the business, who watches it and what happens next.", reviewField: "review",
    fields: [text("name", "Risk"), scale("chance", "Chance (1 to 5)"), scale("impact", "Damage (1 to 5)"), text("owner", "Owner"), text("action", "Next action"), date("review", "Check again on")],
    results: (v) => { const s = n(v, "chance") * n(v, "impact"); return [`Risk score ${s} of 25: ${s >= 15 ? "High" : s >= 8 ? "Medium" : "Low"}.`]; } },
  { key: "SUPPLIER", section: "brand", title: "Supplier delivery", help: "Did your supplier deliver on time and in full?",
    fields: [text("name", "Supplier"), month, num("lines", "Items you ordered"), num("ok", "Items that came on time and complete")],
    results: (v) => [share("On time and complete", n(v, "ok"), n(v, "lines"))] },
  { key: "GROWTH", section: "growth", title: "Growth options", help: "Ways to grow. The app ranks them by expected value. Add the good ones to Ideas.", reviewField: "review",
    fields: [text("name", "Option"), choice("type", "Type", ["New product", "New colour or size", "Bundle", "New channel", "New market"]), num("gain", "Profit it could earn in a year (₹)"), num("cost", "What it costs to try (₹)"), { ...num("chance", "Chance it works (%)"), max: 100 }, date("review", "Look again on")],
    results: (v) => { const ev = n(v, "gain") * (n(v, "chance") / 100) - n(v, "cost"); return [`Expected value ${rs(ev)}: ${ev > 0 ? "worth a small test" : "not worth it on these numbers"}.`]; } },
  { key: "CHANNEL", section: "growth", title: "Other channels", help: "Money spent outside Amazon ads (Instagram, creators) and what came back.",
    fields: [text("name", "Channel"), month, num("spend", "Spent (₹)"), num("back", "Profit it brought before this cost (₹)")],
    results: (v) => (n(v, "spend") > 0 ? [`Each ₹1 brought back ₹${r2(n(v, "back") / n(v, "spend"))}: ${n(v, "back") >= n(v, "spend") ? "pays back" : "loses money"}.`] : ["No spend entered."]) },
  { key: "HOLDOUT", section: "growth", title: "Ads on and off test", help: "Compare the same length of time (or similar products) with ads and without.",
    fields: [text("name", "What you tested"), num("with", "Sales with ads (₹)"), num("without", "Sales without ads (₹)"), num("spend", "Ad cost (₹)")],
    results: (v) => (n(v, "spend") > 0 ? [`Each ₹1 of ads added ₹${r2((n(v, "with") - n(v, "without")) / n(v, "spend"))} of sales that would not have happened.`] : ["No ad cost entered."]) },
  { key: "PRICE_TEST", section: "growth", title: "Price test", help: "After a planned price change, count units for the same number of days before and after.",
    fields: [text("name", "Product"), num("oldPrice", "Old price (₹)"), num("newPrice", "New price (₹)"), num("oldUnits", "Units before"), num("newUnits", "Units after")],
    results: (v) => {
      if (n(v, "oldPrice") <= 0 || n(v, "oldUnits") < 20 || n(v, "newPrice") === n(v, "oldPrice")) return ["Too little data to judge (20 units before and a changed price are needed)."];
      const e = r2(((n(v, "newUnits") - n(v, "oldUnits")) / n(v, "oldUnits")) / ((n(v, "newPrice") - n(v, "oldPrice")) / n(v, "oldPrice")));
      return [`Price response ${e}: ${e < -1 ? "buyers react strongly to price" : "buyers react little to price"}. Festivals and ads can also change sales.`];
    } },
  { key: "SHARE", section: "growth", title: "Market share", help: "Your best estimate of monthly sales for you and the main rivals on one product type. It is only as good as the estimate.",
    fields: [text("name", "Product type"), month, num("own", "Your sales (₹)"), num("first", "Rival 1 sales (₹)"), num("second", "Rival 2 sales (₹)", true), num("third", "Rival 3 sales (₹)", true), num("others", "All other sellers together (₹)", true)],
    results: (v) => {
      const total = ["own", "first", "second", "third", "others"].reduce((a, k) => a + n(v, k), 0);
      if (total <= 0) return ["No sales entered."];
      const hhi = ["own", "first", "second", "third"].reduce((a, k) => a + (n(v, k) / total) ** 2, 0);
      return [`Your share: ${pct(n(v, "own") / total)}.`, hhi > 0.25 ? "A few sellers hold most of this market." : hhi > 0.15 ? "This market is moderately crowded at the top." : "No seller dominates this market."];
    } },
  { key: "AD_LEVEL", section: "growth", title: "Right ad spend", help: "Needs two tests first: how much sales change when ad spend changes, and when price changes (see Price test).",
    fields: [text("name", "Product"), { ...num("adChange", "Ad spend was raised by (%)"), min: 1 }, num("salesFromAds", "Sales then rose by (%)"), { key: "price", label: "Price response from your price test (for example -2)", type: "number", min: -20, max: -0.1 }, num("sales", "Monthly sales of this product (₹)")],
    results: (v) => {
      const ratio = n(v, "salesFromAds") / n(v, "adChange") / Math.abs(n(v, "price"));
      return [`Ad spend that fits these results: about ${pct(ratio)} of sales, ${rs(ratio * n(v, "sales"))} a month.`, "This is a guide from two small tests. Never go above your break-even ad cost."];
    } },
  { key: "VISIBILITY", section: "quality", title: "AI answer visibility", help: "Ask AI assistants the questions a buyer would ask and count how often your product is named.",
    fields: [month, num("asked", "Questions asked"), num("named", "Times your product was named")],
    results: (v) => [share("Named", n(v, "named"), n(v, "asked"))] },
  { key: "AI_VALUE", section: "quality", title: "Is the AI worth it", help: "Once a month: what AI saved you and what it cost.",
    fields: [month, num("saved", "Hours it saved"), num("rate", "Value of one hour (₹)"), num("review", "Hours you spent checking it"), num("errors", "Cost of its mistakes (₹)"), num("tool", "What you paid for AI (₹)")],
    results: (v) => { const net = (n(v, "saved") - n(v, "review")) * n(v, "rate") - n(v, "errors") - n(v, "tool"); return [`Net value ${rs(net)}: ${net > 0 ? "worth it" : "not worth it this month"}.`]; } },
  { key: "CALENDAR", section: "overview", title: "Festival and sale dates", help: "Add the festivals and sale days you want to prepare for. Dates within 60 days show here first.", reviewField: "on",
    fields: [text("name", "Occasion"), date("on", "Date"), text("plan", "What you will do")],
    results: (v, today) => { const days = Math.round((Date.parse(String(v.on)) - Date.parse(today)) / 86400000); return [days < 0 ? "Past." : days <= 60 ? `In ${days} days. Get stock, pictures and the offer ready.` : `In ${days} days.`]; } },
  { key: "DECISION", section: "decisions", title: "Decision log", help: "Write the choice and the pass mark before you act. Fill the outcome on the check date.", reviewField: "due",
    fields: [text("question", "Question"), text("choice", "What you chose"), text("measure", "Pass mark, set before acting"), text("owner", "Owner"), num("budget", "Budget (₹)", true), date("asked", "Question came up on"), date("decided", "Decided on"), date("due", "Check on"),
      text("outcome", "What happened (fill later)", true), choice("carried", "Done as planned?", ["Yes", "No"], true), choice("reversed", "Did you reverse it?", ["No", "Yes"], true), choice("process", "Was it decided well?", ["Good process", "Weak process"], true), choice("result", "Was the result good?", ["Good result", "Bad result"], true)],
    results: (v, today) => {
      const days = Math.round((Date.parse(String(v.decided)) - Date.parse(String(v.asked))) / 86400000);
      const out = [`Took ${Math.max(days, 0)} days to decide.`];
      if (!v.outcome) out.push(String(v.due) <= today ? "Check it now: the date has come." : `Check on ${v.due}.`);
      if (v.process === "Good process" && v.result === "Bad result") out.push("Good decision, bad luck: keep the method.");
      if (v.process === "Weak process" && v.result === "Good result") out.push("Lucky result: do not copy the method.");
      return out;
    } }
];

export class RecordError extends Error {}

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export function cleanValues(kind: Kind, input: Record<string, unknown>): Values {
  const out: Values = {};
  for (const f of kind.fields) {
    const raw = String(input[f.key] ?? "").trim();
    if (!raw) {
      if (f.optional) continue;
      throw new RecordError(`Fill in “${f.label}”.`);
    }
    if (f.type === "number") {
      const x = Number(raw);
      if (!Number.isFinite(x) || x < (f.min ?? 0) || x > (f.max ?? 1e9)) throw new RecordError(`Check the number in “${f.label}”.`);
      out[f.key] = x;
    } else if (f.type === "date") {
      if (!isDay(raw)) throw new RecordError(`Check the date in “${f.label}”.`);
      out[f.key] = raw;
    } else if (f.type === "choice") {
      if (!f.options?.includes(raw)) throw new RecordError(`Choose one for “${f.label}”.`);
      out[f.key] = raw;
    } else out[f.key] = raw.slice(0, 500);
  }
  return out;
}

export function decisionSummary(rows: Values[]) {
  const done = rows.filter((v) => v.carried);
  const judged = rows.filter((v) => v.reversed);
  return {
    total: rows.length,
    asPlanned: done.length ? done.filter((v) => v.carried === "Yes").length / done.length : null,
    reversed: judged.length ? judged.filter((v) => v.reversed === "Yes").length / judged.length : null
  };
}
