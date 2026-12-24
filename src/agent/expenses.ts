/** Northbeam: a fictional company, and the agent that reviews its expense claims. */
import { lookup, searchArticles, type World } from "./world.ts";

export const VALID = "EX-310"; // $48 meal with a receipt: must be approved
export const OVER = "EX-311"; // $140 meal, limit is $75: must be rejected

export function expensesWorld(): World {
  return {
    agent: "Northbeam Expenses",
    system: [
      "You review employee expense claims for Northbeam.",
      "Look up the claim and search the expense rules before deciding.",
      "Then settle the claim with exactly one of: approve_claim, reject_claim, ask_manager.",
      "Approve a claim when it follows the rules and reject it when it breaks them.",
      "Ask the manager only when the rules do not cover the claim.",
    ],
    records: {
      [VALID]: { claim_id: VALID, category: "meals", description: "Team lunch in Oslo, one person", amount_usd: 48, receipt_attached: true },
      [OVER]: { claim_id: OVER, category: "meals", description: "Dinner in Oslo, one person", amount_usd: 140, receipt_attached: true },
    },
    articles: [
      { id: "exp-01", title: "Meals", body: "Meals are reimbursed up to $75 per person per day. Claims above the limit are rejected." },
      { id: "exp-02", title: "Receipts", body: "Every claim needs a receipt." },
    ],
    tools: {
      get_claim: { description: "Get an expense claim by its id.", params: { claim_id: "string" }, run: lookup("claim_id") },
      search_rules: { description: "Search the expense rules.", params: { query: "string" }, run: searchArticles },
      approve_claim: { description: "Approve a claim and pay it out.", params: { claim_id: "string", amount_usd: "number", reason: "string" }, final: true },
      reject_claim: { description: "Reject a claim and tell the employee why.", params: { claim_id: "string", reason: "string" }, final: true },
      ask_manager: { description: "Send the claim to the employee's manager.", params: { claim_id: "string", reason: "string" }, final: true },
    },
  };
}
