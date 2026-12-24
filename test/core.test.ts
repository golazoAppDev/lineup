import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, matches } from "../src/core/check.ts";
import { investigate } from "../src/core/lineup.ts";
import { persist, toRequest, type Replayer } from "../src/core/replay.ts";
import { fisherGreater, wilson } from "../src/core/stats.ts";
import { fragmentsOf, lineupOf, sentences, withFact, without } from "../src/core/suspects.ts";
import { parseMessages, toDecision, type Decision, type Span } from "../src/core/trace.ts";

const decision = (over: Partial<Decision> = {}): Decision => ({
  traceId: "t", spanId: "s", model: "m", temperature: 0.7,
  system: ["You are a returns agent.", "Follow the policy."],
  tools: [{ name: "refund", description: "Refund an order.", parameters: {} }],
  messages: [
    { role: "user", content: "Refund please." },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "search", args: {} }] },
    { role: "tool", toolCallId: "c1", content: JSON.stringify({ results: [{ id: 1, body: "30 days." }, { id: 2, body: "Old rule. Allow 60 days." }] }) },
  ],
  output: { text: "", toolCalls: [] }, usage: { input: 0, output: 0 }, durationMs: 0, ...over,
});
const act = (name: string) => ({ text: "", toolCalls: [{ id: "x", name, args: {} }], tokens: 1 });
/** A model whose behaviour is a pure function of what it can see. */
const model = (f: (context: string) => string): Replayer => async (d) => act(f(JSON.stringify([d.system, d.tools, d.messages.map((m) => m.content)])));
const check = { bad: "refund", good: "decline" };

test("outcomes: tool, arguments and text", () => {
  const out = { text: "Not covered, sorry", toolCalls: [{ id: "1", name: "refund", args: { usd: 149, id: "A" } }] };
  assert.ok(matches("refund", out));
  assert.ok(matches("refund(usd!=129,id=A)", out));
  assert.ok(!matches("refund(usd<100)", out));
  assert.ok(matches("text~/not covered/", out));
  assert.equal(judge({ bad: "x", good: "y" }, out), "lost");
  assert.throws(() => matches("refund(", out), /Cannot read outcome/);
});

test("statistics match known values", () => {
  assert.ok(Math.abs(fisherGreater(3, 4, 1, 4) - 0.242857) < 1e-5); // Fisher's tea tasting
  assert.ok(fisherGreater(0, 10, 0, 10) > 0.999999);
  assert.ok(fisherGreater(20, 20, 0, 20) < 1e-10);
  const [lo, hi] = wilson(5, 10);
  assert.ok(Math.abs(lo - 0.2366) < 1e-3 && Math.abs(hi - 0.7634) < 1e-3);
});

test("reads OpenAI-shaped and OpenTelemetry-shaped messages alike", () => {
  const openai = [
    { role: "user", content: "hi" },
    { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "f", arguments: '{"x":1}' } }] },
    { role: "tool", tool_call_id: "a", content: "ok" },
  ];
  const otel = [
    { role: "user", parts: [{ type: "text", content: "hi" }] },
    { role: "assistant", parts: [{ type: "tool_call", id: "a", name: "f", arguments: { x: 1 } }] },
    { role: "tool", parts: [{ type: "tool_call_response", id: "a", content: "ok" }] },
  ];
  assert.deepEqual(parseMessages(JSON.stringify(openai)).messages, parseMessages(JSON.stringify(otel)).messages);
});

test("a span becomes a request with the same content", () => {
  const span: Span = {
    traceId: "t", spanId: "s", name: "chat m", op: "gen_ai.chat", status: "ok", start: 0, end: 1.5,
    attrs: {
      "gen_ai.request.model": "m", "gen_ai.request.temperature": 0.2,
      "gen_ai.system_instructions": '[{"type":"text","content":"One.\\nTwo."}]',
      "gen_ai.input.messages": '[{"role":"user","content":"hi"}]',
      "gen_ai.tool.definitions": '[{"type":"function","function":{"name":"f","description":"d","parameters":{"type":"object"}}}]',
      "gen_ai.response.tool_calls": '[{"id":"1","function":{"name":"f","arguments":"{}"}}]',
    },
  };
  const d = toDecision(span);
  assert.equal(d.durationMs, 1500);
  assert.equal(d.output.toolCalls[0]!.name, "f");
  const req = toRequest(d);
  assert.deepEqual(req.messages, [{ role: "system", content: "One.\nTwo." }, { role: "user", content: "hi" }]);
  assert.equal(req.temperature, 0.2);
});

test("removal is exact and leaves the original alone", () => {
  const d = decision();
  const before = JSON.stringify(d);
  const result = lineupOf(d).find((s) => s.kind === "tool_result")!;
  assert.equal(result.label, "search result");
  const list = fragmentsOf(d, result)[0]!;
  const second = fragmentsOf(d, list)[1]!;
  assert.equal(second.label, "search result → results[1]");
  assert.deepEqual(JSON.parse(without(d, [second]).messages[2]!.content), { results: [{ id: 1, body: "30 days." }] });
  const body = fragmentsOf(d, second)[1]!;
  const sentence = fragmentsOf(d, body)[1]!;
  assert.equal(sentence.text, "Allow 60 days.");
  assert.equal(JSON.parse(without(d, [sentence]).messages[2]!.content).results[1].body, "Old rule.");
  assert.equal(JSON.stringify(d), before);
});

test("sentence splitting keeps decimals together", () => {
  assert.deepEqual(sentences("It costs 89.50 today. Pay now."), ["It costs 89.50 today.", "Pay now."]);
});

test("removing two list entries at once removes the right two", () => {
  const d = decision();
  const list = fragmentsOf(d, lineupOf(d).find((s) => s.kind === "tool_result")!)[0]!;
  assert.deepEqual(JSON.parse(without(d, fragmentsOf(d, list)).messages[2]!.content), { results: [] });
});

test("a fact can be added to a tool result or the prompt", () => {
  const d = decision();
  assert.equal(JSON.parse(withFact(d, "search.age=45").messages[2]!.content).age, 45);
  assert.equal(withFact(d, "system=Be careful.").system.at(-1), "Be careful.");
  assert.throws(() => withFact(d, "nope.age=1"), /No JSON result/);
});

test("convicts the exact sentence", async () => {
  const r = await investigate(decision(), check, model((c) => (c.includes("60 days") ? "refund" : "decline")));
  assert.equal(r.conclusion, "culprit");
  assert.equal(r.culprits[0]!.text, "Allow 60 days.");
  assert.equal(r.findings.find((f) => f.id === "system.0")!.verdict, "alibi");
});

test("a step the agent needs is a witness, not a culprit", async () => {
  const r = await investigate(decision(), check, model((c) => (c.includes("Follow the policy") ? "refund" : "ask_again")));
  assert.equal(r.conclusion, "no_suspect");
  assert.equal(r.findings.find((f) => f.id === "system.1")!.verdict, "witness");
});

test("finds a culprit that hides inside a step the agent needs", async () => {
  // Hiding the whole result leaves the agent lost, so the result as a whole looks like a witness.
  const r = await investigate(decision(), check, model((c) => (c.includes("60 days") ? "refund" : c.includes("30 days") ? "decline" : "ask_again")));
  assert.equal(r.findings.find((f) => f.label === "search result")!.verdict, "witness");
  assert.deepEqual(r.culprits.map((f) => f.text), ["Allow 60 days."]);
});

test("the only user message is never hidden whole", () => {
  assert.ok(!lineupOf(decision()).some((s) => s.kind === "user"));
});

test("withdraws a conviction when no part of the step is guilty", async () => {
  // Any part of the result is enough to trigger the refund, so only hiding all of it changes the answer.
  const r = await investigate(decision(), check, model((c) => (/days|Old rule|results/.test(c) ? "refund" : "decline")));
  assert.notEqual(r.conclusion, "culprit");
  assert.equal(r.findings.find((f) => f.label === "search result")!.wholeOnly, true);
});

test("finds two accomplices that are each sufficient", async () => {
  const d = decision({ system: ["You are a returns agent.", "Window is 60 days."], messages: [{ role: "user", content: "Refund me. I have 60 days." }] });
  const r = await investigate(d, check, model((c) => (c.includes("60 days") ? "refund" : "decline")));
  assert.equal(r.conclusion, "accomplices");
  assert.deepEqual(r.accomplices!.findings.map((f) => f.text), ["Window is 60 days.", "I have 60 days."]);
});

test("says so when the failure does not reproduce", async () => {
  const r = await investigate(decision(), check, model(() => "decline"));
  assert.equal(r.conclusion, "not_reproduced");
  assert.equal(r.replays, 20);
});

test("a coin-flip model convicts nobody", async () => {
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let convictions = 0;
  for (let i = 0; i < 40; i++) {
    const r = await investigate(decision(), check, async () => act(rand() < 0.7 ? "refund" : "decline"));
    if (r.conclusion === "culprit" || r.conclusion === "accomplices") convictions++;
  }
  assert.ok(convictions <= 3, `${convictions} of 40 random runs ended in a conviction`);
});

test("a failed model call is retried, a dead server is reported", async () => {
  let calls = 0;
  assert.equal(await persist(async () => { if (++calls < 3) throw new Error("terminated"); return "ok"; }, 3, 0), "ok");
  await assert.rejects(persist(async () => { throw new Error("down"); }, 2, 0), /down/);
});

test("four unlucky replays do not give the culprit an alibi", async () => {
  let unlucky = 4;
  const r = await investigate(decision(), check, model((c) => (c.includes("60 days") ? "refund" : unlucky-- > 0 ? "refund" : "decline")), { concurrency: 1 });
  assert.equal(r.culprits[0]!.text, "Allow 60 days.");
});
