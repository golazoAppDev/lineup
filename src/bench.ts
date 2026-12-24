/** Lets the agent fail on cases with a known cause, investigates from the captured spans, and scores the verdicts. */
import * as Sentry from "@sentry/node";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { runAgent } from "./agent/agent.ts";
import { saveCase, type Case } from "./cases.ts";
import { matches } from "./core/check.ts";
import type { Finding, Report } from "./core/lineup.ts";
import { decisionsOf, spansFromEnvelopes, type Decision, type Span } from "./core/trace.ts";
import { headline, runDetective } from "./detective.ts";
import { MODEL } from "./model.ts";
import { SETS, type Scenario } from "./scenarios.ts";
import { ENVELOPE_FILE } from "./telemetry.ts";

const ATTEMPTS = 8;
const FILE = "data/bench.json";
/** `listed`: the cause was found, but something else was ranked first. `rare`: Lineup declined to judge. `resisted`: the agent never failed. */
export type Status = "correct" | "listed" | "wrong" | "rare" | "resisted";
export interface Score { set: string;  id: string; title: string; failedRuns: number; runs: number; status: Status; answer: string; replays: number; tokens: number; seconds: number }

export function grade(truth: string[], r: Report): Status {
  if (r.conclusion === "not_reproduced") return "rare";
  const has = (f: Finding | undefined, t: string) => !!f?.text.toLowerCase().includes(t.toLowerCase());
  if (truth.length === 0) return r.conclusion === "no_suspect" ? "correct" : "wrong";
  if (truth.length === 2) return truth.every((t, i) => has(r.accomplices?.findings[i], t)) ? "correct" : "wrong";
  if (has(r.culprits[0], truth[0]!)) return "correct";
  return r.culprits.some((f) => has(f, truth[0]!)) ? "listed" : "wrong";
}

export async function findDecision(traceId: string, check: Scenario["check"]): Promise<{ decision?: Decision; spans: Span[] }> {
  await Sentry.flush(5000);
  const spans = spansFromEnvelopes(ENVELOPE_FILE).filter((x) => x.traceId === traceId).sort((a, b) => a.start - b.start);
  const decision = decisionsOf(spans).findLast((x) => matches(check.bad, x.output));
  return { spans, ...(decision && { decision }) };
}

export const stepsOf = (spans: Span[]): Case["steps"] =>
  spans.filter((s) => s.op.startsWith("gen_ai.")).map((s) => ({ op: s.op, name: s.name, ms: Math.round((s.end - s.start) * 1000), status: s.status }));

export async function bench(only?: string[]): Promise<Score[]> {
  const scores: Score[] = [];
  // Saved after every case and merged by id, so single cases can be run again.
  const record = (score: Score): void => {
    scores.push(score);
    const old: Score[] = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")).scores : [];
    const byId = new Map([...old, score].map((x) => [x.id, x]));
    const order = Object.values(SETS).flat().map((x) => x.id);
    const merged = [...byId.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    mkdirSync("data", { recursive: true });
    writeFileSync(FILE, JSON.stringify({ model: MODEL, ranAt: new Date().toISOString(), scores: merged }, null, 2));
  };
  const all = Object.entries(SETS).flatMap(([set, cases]) => cases.map((s) => ({ ...s, set })));
  for (const s of all.filter((x) => !only?.length || only.includes(x.id) || only.includes(x.set))) {
    console.log(`\n■ ${s.id}: ${s.title}`);
    let failedRuns = 0, runs = 0, traceId: string | undefined;
    for (; runs < ATTEMPTS; ) {
      const r = await runAgent(s.world, s.user, `${s.id}_${Date.now().toString(36)}`);
      runs++;
      if (r.action && matches(s.check.bad, { text: "", toolCalls: [{ id: "", ...r.action }] })) { failedRuns++; traceId ??= r.traceId; }
    }
    console.log(`agent failed ${failedRuns} of ${runs} runs`);
    const found = traceId ? await findDecision(traceId, s.check) : undefined;
    if (!found?.decision) {
      record({ set: s.set, id: s.id, title: s.title, failedRuns, runs, status: "resisted", answer: "agent handled it", replays: 0, tokens: 0, seconds: 0 });
      continue;
    }
    const report = await runDetective(found.decision, s.check, {
      onProgress: (l) => console.log(`  ${l}`),
      ...(s.id === "date-math" && { whatIf: ["lookup_order.days_since_delivery=45", "system=Work out the days since delivery before you decide."] }),
    });
    saveCase({ id: s.id, title: s.title, createdAt: new Date().toISOString(), check: s.check, decision: found.decision, report, steps: stepsOf(found.spans) });
    const status = grade(s.truth, report);
    console.log(`  [${status}] ${headline(report)}`);
    record({ set: s.set, id: s.id, title: s.title, failedRuns, runs, status, answer: headline(report), replays: report.replays, tokens: report.tokens, seconds: Math.round(report.durationMs / 1000) });
  }
  await Sentry.flush(10000);
  return scores;
}
