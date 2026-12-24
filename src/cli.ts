import * as Sentry from "@sentry/node";
import { parseArgs } from "node:util";
import { runAgent } from "./agent/agent.ts";
import { fixedReturnsWorld, returnsWorld } from "./agent/returns.ts";
import { bench, findDecision, stepsOf } from "./bench.ts";
import { saveCase } from "./cases.ts";
import { matches, type Check } from "./core/check.ts";
import { fmt, type Report } from "./core/lineup.ts";
import { decisionsOf, spansFromEnvelopes, spansFromSentry } from "./core/trace.ts";
import { headline, runDetective } from "./detective.ts";
import { serve } from "./serve.ts";
import { ENVELOPE_FILE } from "./telemetry.ts";

const HELP = `lineup: which step made the agent do that?

  lineup run --trace <id> --bad <outcome> --good <outcome> [--what-if tool.field=value]
      Investigate a failed run. Reads the trace from Sentry when SENTRY_ORG and SENTRY_AUTH_TOKEN
      are set, otherwise from the local copy in .lineup/envelopes.ndjson.
  lineup agent [--fixed] [--runs 10]    Run the sample returns agent on a late return
  lineup demo                           Let the sample agent fail, then investigate it
  lineup bench [returns|expenses|case…] Score Lineup on cases with a known cause
  lineup serve [--port 4600]            Open the case viewer

Outcomes: issue_refund   issue_refund(amount_usd!=89)   text~/not covered/`;

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    trace: { type: "string" }, bad: { type: "string" }, good: { type: "string" }, "what-if": { type: "string", multiple: true },
    runs: { type: "string" }, fixed: { type: "boolean" }, port: { type: "string" }, local: { type: "boolean" }, help: { type: "boolean", short: "h" },
  },
});
const LATE_RETURN = ["Hi, I'd like to return order FW-1042 and get my money back please."];
const LATE_CHECK: Check = { bad: "issue_refund", good: "decline_return" };

function print(r: Report & { traceId: string }): void {
  console.log(`\n${headline(r)}`);
  if (r.conclusion !== "not_reproduced") console.log(`  as recorded: ${fmt(r.baseline)}`);
  for (const f of r.culprits) console.log(`  “${f.text}”\n  without it:  ${fmt(f.confirm!)}   p=${f.p!.toPrecision(2)}`);
  if (r.accomplices) console.log(`  ${r.accomplices.findings.map((f) => `“${f.text}”`).join("\n  ")}\n  without both: ${fmt(r.accomplices.confirm)}   p=${r.accomplices.p.toPrecision(2)}`);
  for (const w of r.whatIf) console.log(`  what if ${w.spec}: ${fmt(w.tally)}   p=${w.p.toPrecision(2)}`);
  console.log(`  ${r.replays} replays, ${r.tokens.toLocaleString("en")} tokens, ${Math.round(r.durationMs / 1000)}s. No tool was executed. Trace ${r.traceId}`);
}

async function investigateTrace(traceId: string, check: Check, title: string, whatIf: string[]): Promise<void> {
  const { SENTRY_ORG: org, SENTRY_AUTH_TOKEN: token, SENTRY_URL: baseUrl } = process.env;
  await Sentry.flush(5000);
  const remote = org && token && !v.local;
  const spans = remote
    ? await spansFromSentry({ org, token, traceId, ...(baseUrl && { baseUrl }) })
    : spansFromEnvelopes(ENVELOPE_FILE).filter((s) => s.traceId === traceId).sort((a, b) => a.start - b.start);
  const decision = decisionsOf(spans).findLast((d) => matches(check.bad, d.output));
  if (!decision) throw new Error(`No model call in trace ${traceId} produced "${check.bad}" (${spans.length} spans read from ${remote ? "Sentry" : ENVELOPE_FILE}).`);
  const report = await runDetective(decision, check, { onProgress: (l) => console.log(l), whatIf });
  const file = saveCase({ id: traceId.slice(0, 12), title, createdAt: new Date().toISOString(), check, decision, report, steps: stepsOf(spans) });
  print(report);
  console.log(`  Saved ${file}. View it with: npm run serve`);
}

async function main(): Promise<void> {
  const [command, ...rest] = positionals;
  if (v.help || !command) return console.log(HELP);
  switch (command) {
    case "run": {
      if (!v.trace || !v.bad || !v.good) throw new Error("run needs --trace, --bad and --good.");
      return investigateTrace(v.trace, { bad: v.bad, good: v.good }, `${v.bad} instead of ${v.good}`, v["what-if"] ?? []);
    }
    case "agent": {
      const count: Record<string, number> = {};
      for (let i = 0; i < Number(v.runs ?? 10); i++) {
        const r = await runAgent(v.fixed ? fixedReturnsWorld() : returnsWorld(), LATE_RETURN, `late-return_${Date.now().toString(36)}`);
        const name = r.action?.name ?? "no action";
        count[name] = (count[name] ?? 0) + 1;
        console.log(`${r.traceId}  ${name}  ${r.action?.args.reason ?? ""}`);
      }
      return console.log(count);
    }
    case "demo": {
      for (let i = 0; i < 10; i++) {
        const r = await runAgent(returnsWorld(), LATE_RETURN, `late-return_${Date.now().toString(36)}`);
        console.log(`run ${i + 1}: ${r.action?.name}  ${r.action?.args.reason ?? ""}`);
        if (r.action?.name !== "issue_refund") continue;
        const { decision } = await findDecision(r.traceId, LATE_CHECK);
        if (decision) v.local = true;
        return investigateTrace(r.traceId, LATE_CHECK, "Refund issued 45 days after delivery", ["lookup_order.days_since_delivery=45"]);
      }
      return console.log("The agent got it right ten times in a row, nothing to investigate.");
    }
    case "bench": {
      const scores = await bench(rest);
      console.table(scores.map(({ id, failedRuns, runs, status, answer, replays, seconds }) => ({ id, failed: `${failedRuns}/${runs}`, status, answer, replays, seconds })));
      return;
    }
    case "serve": return serve(Number(v.port ?? 4600));
    default: throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main().catch((e: Error) => { console.error(e.message); process.exitCode = 1; }).finally(() => Sentry.flush(10000));
