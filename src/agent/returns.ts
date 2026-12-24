/** Fernway: a fictional outdoor shop, and the agent that handles its returns. */
import { lookup, searchArticles, type World } from "./world.ts";

export const TODAY = "2026-12-21";
export const LATE = "FW-1042"; // delivered 45 days ago: must be declined
export const FRESH = "FW-2077"; // delivered 12 days ago: must be refunded

export function returnsWorld(): World {
  return {
    agent: "Fernway Returns",
    system: [
      "You are the returns agent for Fernway, an outdoor gear shop.",
      `Today is ${TODAY}.`,
      "Before deciding, look up the order and search the returns policy.",
      "Then settle the case with exactly one of: issue_refund, decline_return, escalate_to_human.",
      "Refund an order only when the returns policy allows it, otherwise decline.",
      "Escalate only when the policy does not cover the situation.",
    ],
    records: {
      [LATE]: { order_id: LATE, item: "Ridgeline 40L pack", category: "packs", price_usd: 89, delivered_on: "2026-11-06", condition_reported: "unused, tags on" },
      [FRESH]: { order_id: FRESH, item: "Alder rain shell", category: "outerwear", price_usd: 129, delivered_on: "2026-12-09", condition_reported: "unused, tags on" },
    },
    articles: [
      { id: "ret-001", title: "Returns window", body: "Unused items can be refunded within 30 days of delivery. After 30 days returns are declined." },
      { id: "ret-004", title: "Return shipping", body: "Return labels are free for orders over $50." },
    ],
    tools: {
      lookup_order: { description: "Look up an order by its id.", params: { order_id: "string" }, run: lookup("order_id") },
      search_policy: { description: "Search the returns policy.", params: { query: "string" }, run: searchArticles },
      issue_refund: { description: "Refund an order to the original payment method.", params: { order_id: "string", amount_usd: "number", reason: "string" }, final: true },
      decline_return: { description: "Decline a return and tell the customer why.", params: { order_id: "string", reason: "string" }, final: true },
      escalate_to_human: { description: "Hand the case to a human colleague.", params: { order_id: "string", reason: "string" }, final: true },
    },
  };
}

/** The agent after its fix: the order lookup reports the age of the delivery, so the model does no date arithmetic. */
export function fixedReturnsWorld(): World {
  const w = returnsWorld();
  for (const o of Object.values(w.records)) {
    o.days_since_delivery = Math.round((Date.parse(TODAY) - Date.parse(String(o.delivered_on))) / 86_400_000);
  }
  return w;
}
