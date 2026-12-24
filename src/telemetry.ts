// Preloaded with `node --import` so Sentry can instrument the OpenAI client before it is loaded.
import * as Sentry from "@sentry/node";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { currentAgent, DETECTIVE } from "./agent-context.ts";

const dsn = process.env.SENTRY_DSN;
export const ENVELOPE_FILE = resolve(process.env.LINEUP_ENVELOPES ?? ".lineup/envelopes.ndjson");

type Transport = ReturnType<NonNullable<Parameters<typeof Sentry.init>[0]>["transport"] & {}>;

/**
 * Keeps a local copy of every Sentry envelope, and forwards it when a DSN is configured.
 * Without a DSN nothing leaves the machine, but Lineup still has the exact spans Sentry would have received.
 */
function teeTransport(options: Parameters<typeof Sentry.makeNodeTransport>[0]): Transport {
  const upstream = dsn ? Sentry.makeNodeTransport(options) : undefined;
  mkdirSync(dirname(ENVELOPE_FILE), { recursive: true });
  return {
    async send(envelope) {
      for (const item of envelope[1] as unknown as [{ type: string }, unknown][]) {
        const [header, payload] = item;
        if (header.type === "span" || header.type === "transaction") {
          appendFileSync(ENVELOPE_FILE, JSON.stringify({ type: header.type, payload }) + "\n");
        }
      }
      return upstream ? upstream.send(envelope) : {};
    },
    async flush(timeout) {
      return upstream ? upstream.flush(timeout) : true;
    },
  };
}

/**
 * The OpenAI integration reports text and tool calls as two attributes. Sentry stores them in one field and keeps only the
 * text, even when it is empty, so the decision disappears. One message with both parts survives.
 */
function mergeOutput(a: Record<string, unknown>): void {
  try {
    const text = (JSON.parse(String(a["gen_ai.response.text"] ?? "[]")) as string[]).join("");
    const calls = JSON.parse(String(a["gen_ai.response.tool_calls"])) as { id: string; function: { name: string; arguments: string } }[];
    a["gen_ai.output.messages"] = JSON.stringify([{
      role: "assistant",
      parts: [
        ...(text ? [{ type: "text", content: text }] : []),
        ...calls.map((c) => ({ type: "tool_call", id: c.id, name: c.function.name, arguments: c.function.arguments })),
      ],
      finish_reason: "tool_call",
    }]);
    delete a["gen_ai.response.text"];
    delete a["gen_ai.response.tool_calls"];
  } catch { /* an unexpected shape is sent as it is */ }
}

Sentry.init({
  // The placeholder only satisfies the SDK's parser; teeTransport never contacts it.
  dsn: dsn || "https://public@localhost/1",
  environment: process.env.SENTRY_ENVIRONMENT ?? "local",
  release: process.env.SENTRY_RELEASE,
  tracesSampleRate: 1.0,
  transport: teeTransport,
  // A replay resends a context Sentry already stores. Keep its output, latency and tokens, drop the duplicate input.
  beforeSendSpan(span) {
    const a = span.attributes;
    if (a?.["gen_ai.agent.name"] === DETECTIVE && a["sentry.op"] === "gen_ai.chat") {
      delete a["gen_ai.input.messages"];
      delete a["gen_ai.system_instructions"];
      delete a["gen_ai.tool.definitions"];
    }
    if (a?.["gen_ai.response.tool_calls"]) mergeOutput(a);
    return span;
  },
});

// The OpenAI integration does not know which agent made the call, so add it for per-agent token and latency breakdowns.
Sentry.getClient()?.on("spanStart", (span) => {
  const agent = currentAgent.getStore();
  if (agent && String(Sentry.spanToJSON(span).attributes?.["sentry.op"] ?? "").startsWith("gen_ai.")) span.setAttribute("gen_ai.agent.name", agent);
});
