import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { decisionsOf, spansFromSentry } from "../src/core/trace.ts";

const traceId = "5b5cedba2b6247929d17e245ad649188";
const row = {
  id: "aaab720bf17a05f9", trace: traceId, "span.op": "gen_ai.chat", "precise.start_ts": 100.1, "precise.finish_ts": 101.3,
  "gen_ai.request.model": "gemma-4-e4b", "gen_ai.request.temperature": 0.7, "gen_ai.agent.name": "Fernway Returns",
  "gen_ai.system_instructions": '[{"type":"text","content":"Be fair."}]', "gen_ai.input.messages": '[{"role":"user","content":"hi"}]',
  "gen_ai.tool.definitions": null, "gen_ai.output.messages": null, "gen_ai.response.text": '[""]',
  "gen_ai.response.tool_calls": '[{"id":"1","type":"function","function":{"name":"issue_refund","arguments":"{\\"amount_usd\\":89}"}}]',
};

async function withServer(status: number, body: unknown, run: (baseUrl: string, seen: { url?: URL; auth?: string }) => Promise<void>) {
  const seen: { url?: URL; auth?: string } = {};
  const server = createServer((req, res) => {
    seen.url = new URL(req.url!, "http://x");
    seen.auth = req.headers.authorization!;
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen); } finally { server.close(); }
}

test("asks the Explore API for one trace and turns rows into decisions", async () => {
  await withServer(200, { data: [row] }, async (baseUrl, seen) => {
    const [d] = decisionsOf(await spansFromSentry({ org: "acme", token: "secret", traceId, baseUrl }));
    assert.equal(seen.url!.pathname, "/api/0/organizations/acme/events/");
    assert.equal(seen.url!.searchParams.get("query"), `trace:${traceId} span.op:[gen_ai.chat,gen_ai.execute_tool]`);
    assert.ok(seen.url!.searchParams.getAll("field").length <= 20, "the API allows 20 fields");
    assert.equal(seen.auth, "Bearer secret");
    assert.equal(d!.agent, "Fernway Returns");
    assert.deepEqual(d!.system, ["Be fair."]);
    assert.deepEqual(d!.output.toolCalls, [{ id: "1", name: "issue_refund", args: { amount_usd: 89 } }]);
    assert.equal(d!.durationMs, 1200);
  });
});

test("reports API errors and refuses malformed trace ids", async () => {
  await withServer(403, { detail: "no permission" }, async (baseUrl) => {
    await assert.rejects(spansFromSentry({ org: "acme", token: "t", traceId, baseUrl }), /403.*no permission/);
  });
  await assert.rejects(spansFromSentry({ org: "acme", token: "t", traceId: "x OR 1" }), /32 hex/);
});

test("recovers order and tool calls from what Sentry really returns", async () => {
  // Seen live: the text [""] replaces the tool calls, and all calls of a run can share one second.
  const lost: Record<string, unknown> = { ...row, "gen_ai.output.messages": '[""]', "gen_ai.response.text": '[""]', "gen_ai.response.tool_calls": '[""]' };
  const tool = (id: string, start: number, name: string, args: string) => ({
    id, trace: traceId, "span.op": "gen_ai.execute_tool", "precise.start_ts": start, "precise.finish_ts": start,
    "gen_ai.agent.name": "Fernway Returns", "gen_ai.tool.name": name, "gen_ai.tool.call.id": id, "gen_ai.tool.call.arguments": args,
  });
  const data = [
    tool("t2", 102.2, "issue_refund", '{"amount_usd":89}'),
    { ...lost, id: "second", "gen_ai.output.messages": '["Within 30 days."]', "precise.start_ts": 101.5, "precise.finish_ts": 102.1 },
    tool("t1", 101.4, "lookup_order", '{"order_id":"FW-1042"}'),
    { ...lost, id: "first" },
  ];
  await withServer(200, { data }, async (baseUrl) => {
    const ds = decisionsOf(await spansFromSentry({ org: "acme", token: "t", traceId, baseUrl }));
    assert.deepEqual(ds.map((d) => [d.spanId, d.output.toolCalls]), [
      ["first", [{ id: "t1", name: "lookup_order", args: { order_id: "FW-1042" } }]],
      ["second", [{ id: "t2", name: "issue_refund", args: { amount_usd: 89 } }]],
    ]);
  });
});
