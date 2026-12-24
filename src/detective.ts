/** Runs an investigation as a traced agent of its own, and reports the result back to Sentry. */
import * as Sentry from "@sentry/node";
import { currentAgent, DETECTIVE } from "./agent-context.ts";
import type { Check } from "./core/check.ts";
import { fmt, investigate, type Options, type Report } from "./core/lineup.ts";
import { openAIReplayer } from "./core/replay.ts";
import type { Tally } from "./core/stats.ts";
import type { Decision } from "./core/trace.ts";
import { client } from "./model.ts";

const isTally = (v: unknown): v is Tally => !!v && typeof v === "object" && "bad" in v && "lost" in v;

export function headline(r: Report): string {
  switch (r.conclusion) {
    case "culprit": return `Culprit: ${r.culprits[0]!.label}${r.culprits.length > 1 ? ` (also involved: ${r.culprits.slice(1).map((f) => f.label).join("; ")})` : ""}`;
    case "accomplices": return `Accomplices: ${r.accomplices!.findings.map((f) => f.label).join(" + ")}`;
    case "no_suspect": return "Nothing in the context caused this. Look for a missing fact, or a limit of the model.";
    case "not_reproduced": return "Too rare to investigate: the failure hardly ever repeats from this context.";
  }
}

export async function runDetective(d: Decision, check: Check, options: Options = {}): Promise<Report & { traceId: string }> {
  return currentAgent.run(DETECTIVE, () => Sentry.withIsolationScope((scope) => Sentry.startNewTrace(() => {
    Sentry.setConversationId(`lineup_${d.spanId}`);
    scope.setTags({ "lineup.source_trace": d.traceId, "lineup.source_span": d.spanId });
    return Sentry.startSpan(
      {
        op: "gen_ai.invoke_agent",
        name: `invoke_agent ${DETECTIVE}`,
        links: [{ context: { traceId: d.traceId, spanId: d.spanId, traceFlags: 1 }, attributes: { "lineup.relation": "investigates" } }],
        attributes: {
          "gen_ai.operation.name": "invoke_agent",
          "gen_ai.agent.name": DETECTIVE,
          "gen_ai.input.messages": JSON.stringify([{ role: "user", parts: [{ type: "text", content: `Which step made ${d.agent ?? "the agent"} do ${check.bad} instead of ${check.good}?` }] }]),
          "lineup.source_trace": d.traceId,
          "lineup.source_span": d.spanId,
        },
      },
      async (span) => {
        const report = await investigate(d, check, openAIReplayer(client), {
          ...options,
          around: (label, kind, run) => Sentry.startSpan(
            {
              op: "gen_ai.execute_tool",
              name: `execute_tool replay_${kind}`,
              attributes: {
                "gen_ai.operation.name": "execute_tool", "gen_ai.agent.name": DETECTIVE, "gen_ai.tool.name": `replay_${kind}`,
                "gen_ai.tool.call.arguments": JSON.stringify({ without: label }), "lineup.suspect": label,
              },
            },
            async (s) => {
              const result = await run();
              if (isTally(result)) {
                s.setAttribute("gen_ai.tool.call.result", fmt(result));
                s.setAttributes({ "lineup.bad": result.bad, "lineup.good": result.good, "lineup.lost": result.lost, "lineup.runs": result.n });
              }
              return result;
            },
          ),
        });
        const text = headline(report);
        span.setAttributes({
          "gen_ai.output.messages": JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: text }] }]),
          "lineup.conclusion": report.conclusion, "lineup.replays": report.replays, "lineup.tokens": report.tokens,
        });
        if (report.conclusion === "culprit" || report.conclusion === "accomplices") {
          Sentry.captureMessage(`Suspect span: ${text}`, {
            level: "warning",
            fingerprint: ["lineup", d.agent ?? "agent", ...(report.accomplices?.findings ?? report.culprits.slice(0, 1)).map((f) => f.label)],
            tags: { "lineup.conclusion": report.conclusion },
            contexts: { lineup: { bad: check.bad, good: check.good, as_recorded: fmt(report.baseline), source_trace: d.traceId, source_span: d.spanId, evidence: (report.accomplices?.findings ?? report.culprits).map((f) => f.text).join("\n") } },
          });
        }
        return { ...report, traceId: span.spanContext().traceId };
      },
    );
  })));
}
