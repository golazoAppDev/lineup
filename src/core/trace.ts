/** Turns Sentry gen_ai spans into replayable decisions. */
import { readFileSync } from "node:fs";

export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
export interface Message {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
export interface Decision {
  traceId: string;
  spanId: string;
  conversationId?: string;
  agent?: string;
  model: string;
  temperature: number;
  system: string[];
  messages: Message[];
  tools: ToolDef[];
  output: { text: string; toolCalls: ToolCall[] };
  usage: { input: number; output: number };
  durationMs: number;
}
export interface Span {
  traceId: string; spanId: string; parentId?: string; name: string; op: string; status: string;
  start: number; end: number; attrs: Record<string, unknown>;
}

// ---------- sources ----------

/** Reads the local copy of the envelopes the Sentry SDK produced (see telemetry.ts). */
export function spansFromEnvelopes(file: string): Span[] {
  const spans: Span[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const { type, payload } = JSON.parse(line);
    if (type !== "span") continue;
    for (const s of payload.items ?? []) {
      const attrs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(s.attributes ?? {})) attrs[k] = (v as { value: unknown }).value;
      spans.push({
        traceId: s.trace_id, spanId: s.span_id, parentId: s.parent_span_id, name: s.name, status: s.status,
        op: String(attrs["sentry.op"] ?? ""), start: s.start_timestamp, end: s.end_timestamp, attrs,
      });
    }
  }
  return spans;
}

/** The API allows 20 fields. `timestamp` only has whole seconds, which is too coarse to order the calls of one run. */
const API_FIELDS = [
  "id", "trace", "span.op", "precise.start_ts", "precise.finish_ts",
  "gen_ai.request.model", "gen_ai.request.temperature", "gen_ai.conversation.id", "gen_ai.agent.name",
  "gen_ai.system_instructions", "gen_ai.input.messages", "gen_ai.tool.definitions",
  "gen_ai.output.messages", "gen_ai.response.text", "gen_ai.response.tool_calls",
  "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens",
  "gen_ai.tool.name", "gen_ai.tool.call.id", "gen_ai.tool.call.arguments",
];
const MAX_PAGES = 50;

/** Reads the model and tool calls of one trace through Sentry's Explore API. Needs a token with org:read. */
export async function spansFromSentry(opts: { org: string; token: string; traceId: string; baseUrl?: string }): Promise<Span[]> {
  if (!/^[0-9a-f]{32}$/i.test(opts.traceId)) throw new Error("A Sentry trace id is 32 hex characters.");
  const url = new URL(`/api/0/organizations/${encodeURIComponent(opts.org)}/events/`, opts.baseUrl ?? "https://sentry.io");
  url.searchParams.set("dataset", "spans");
  url.searchParams.set("query", `trace:${opts.traceId} span.op:[gen_ai.chat,gen_ai.execute_tool]`);
  url.searchParams.set("statsPeriod", "30d");
  url.searchParams.set("per_page", "100");
  url.searchParams.set("sort", "precise.start_ts");
  for (const f of API_FIELDS) url.searchParams.append("field", f);
  const rows: Record<string, unknown>[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${opts.token}` } });
    if (!res.ok) throw new Error(`Sentry API answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    rows.push(...((await res.json()) as { data: Record<string, unknown>[] }).data);
    const next = /rel="next"; results="true"; cursor="([^"]+)"/.exec(res.headers.get("link") ?? "")?.[1];
    if (!next) break;
    url.searchParams.set("cursor", next);
  }
  return rows.map((row) => ({
    traceId: String(row.trace), spanId: String(row.id), op: String(row["span.op"]),
    name: String(row["gen_ai.tool.name"] ?? row["gen_ai.request.model"] ?? row["span.op"]),
    status: "ok", start: Number(row["precise.start_ts"]), end: Number(row["precise.finish_ts"]), attrs: row,
  }));
}

// ---------- parsing ----------

function json(v: unknown): any {
  if (typeof v !== "string") return v ?? undefined;
  try { return JSON.parse(v); } catch { return undefined; }
}

function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((p) => (typeof p === "string" ? p : textOf(p?.content ?? p?.text ?? ""))).join("");
  if (v == null) return "";
  return JSON.stringify(v);
}

/** Accepts both OpenAI-shaped tool calls and OpenTelemetry `tool_call` parts. */
function toolCall(c: any): ToolCall {
  const raw = c.function?.arguments ?? c.arguments ?? c.args ?? {};
  const args = typeof raw === "string" ? json(raw) : raw;
  return { id: String(c.id ?? ""), name: String(c.function?.name ?? c.name ?? ""), args: args && typeof args === "object" ? args : {} };
}

export function parseMessages(raw: unknown): { system: string[]; messages: Message[] } {
  const system: string[] = [];
  const messages: Message[] = [];
  for (const m of (json(raw) as any[] | undefined) ?? []) {
    const parts: any[] = Array.isArray(m.parts) ? m.parts : [];
    const text = parts.length ? textOf(parts.filter((p) => p.type === "text")) : textOf(m.content);
    if (m.role === "system" || m.role === "developer") {
      system.push(...lines(text));
    } else if (m.role === "tool") {
      const responses = parts.filter((p) => p.type === "tool_call_response");
      if (responses.length) {
        for (const p of responses) messages.push({ role: "tool", content: textOf(p.content ?? p.response ?? p.result), toolCallId: p.id });
      } else {
        messages.push({ role: "tool", content: text, toolCallId: m.tool_call_id });
      }
    } else if (m.role === "assistant") {
      const calls = (m.tool_calls ?? parts.filter((p) => p.type === "tool_call")).map(toolCall);
      messages.push({ role: "assistant", content: text, ...(calls.length ? { toolCalls: calls } : {}) });
    } else {
      messages.push({ role: "user", content: text });
    }
  }
  return { system, messages };
}

function lines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean);
}

export function toDecision(s: Span): Decision {
  const a = s.attrs;
  const input = parseMessages(a["gen_ai.input.messages"] ?? a["gen_ai.request.messages"]);
  const instructions = a["gen_ai.system_instructions"];
  const system = instructions ? lines(textOf(json(instructions) ?? instructions)) : input.system;
  const tools: ToolDef[] = ((json(a["gen_ai.tool.definitions"] ?? a["gen_ai.request.available_tools"]) as any[]) ?? []).map((t) => {
    const f = t.function ?? t;
    return { name: f.name, description: f.description ?? "", parameters: f.parameters ?? f.input_schema ?? { type: "object", properties: {} } };
  });
  const out = parseMessages(a["gen_ai.output.messages"]).messages[0];
  const legacyText = a["gen_ai.response.text"];
  return {
    traceId: s.traceId, spanId: s.spanId,
    conversationId: a["gen_ai.conversation.id"] as string | undefined,
    agent: a["gen_ai.agent.name"] as string | undefined,
    model: String(a["gen_ai.request.model"] ?? a["gen_ai.response.model"] ?? "unknown"),
    temperature: Number(a["gen_ai.request.temperature"] ?? 1),
    system, messages: input.messages, tools,
    output: {
      text: out?.content ?? textOf(json(legacyText) ?? legacyText),
      toolCalls: out?.toolCalls ?? ((json(a["gen_ai.response.tool_calls"]) as any[]) ?? []).map(toolCall).filter((c) => c.name),
    },
    usage: { input: Number(a["gen_ai.usage.input_tokens"] ?? 0), output: Number(a["gen_ai.usage.output_tokens"] ?? 0) },
    durationMs: Math.round((s.end - s.start) * 1000),
  };
}

export function decisionsOf(spans: Span[], traceId?: string): Decision[] {
  const own = spans.filter((s) => !traceId || s.traceId === traceId).sort((x, y) => x.start - y.start);
  const chats = own.filter((s) => s.op === "gen_ai.chat");
  return chats.map((s) => {
    const d = toDecision(s);
    if (d.output.toolCalls.length) return d;
    // Sentry can keep the text of an answer and lose the tool calls next to it. The tools that ran before the next call show what was decided.
    const next = chats.find((c) => c.traceId === s.traceId && c.start > s.start && sameAgent(c, s));
    d.output.toolCalls = own
      .filter((t) => t.op === "gen_ai.execute_tool" && t.traceId === s.traceId && sameAgent(t, s) && t.start >= s.end && (!next || t.start < next.start))
      .map((t) => toolCall({ id: t.attrs["gen_ai.tool.call.id"], name: t.attrs["gen_ai.tool.name"], arguments: t.attrs["gen_ai.tool.call.arguments"] }));
    return d;
  });
}

const sameAgent = (a: Span, b: Span): boolean => a.attrs["gen_ai.agent.name"] === b.attrs["gen_ai.agent.name"];
