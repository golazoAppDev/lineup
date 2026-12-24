import * as Sentry from "@sentry/node";
import type OpenAI from "openai";
import { currentAgent } from "../agent-context.ts";
import { client, MODEL } from "../model.ts";
import { callTool, toolDefinitions, type World } from "./world.ts";

const MAX_STEPS = 6;

export interface RunResult {
  conversationId: string;
  traceId: string;
  action: { name: string; args: Record<string, unknown> } | null;
  steps: number;
}

/** Runs a tool-calling agent on one case, traced end to end. */
export async function runAgent(world: World, userTurns: string[], conversationId: string): Promise<RunResult> {
  return currentAgent.run(world.agent, () => Sentry.withIsolationScope(() =>
    Sentry.startNewTrace(() => {
      Sentry.setConversationId(conversationId);
      return Sentry.startSpan(
        {
          op: "gen_ai.invoke_agent",
          name: `invoke_agent ${world.agent}`,
          attributes: {
            "gen_ai.operation.name": "invoke_agent",
            "gen_ai.agent.name": world.agent,
            "gen_ai.input.messages": JSON.stringify(
              userTurns.map((content) => ({ role: "user", parts: [{ type: "text", content }] })),
            ),
          },
        },
        async (span) => {
          const messages: OpenAI.ChatCompletionMessageParam[] = [
            { role: "system", content: world.system.join("\n") },
            ...userTurns.map((content) => ({ role: "user" as const, content })),
          ];
          const tools = toolDefinitions(world);
          const traceId = span.spanContext().traceId;

          for (let step = 1; step <= MAX_STEPS; step++) {
            const res = await client.chat.completions.create({
              model: MODEL, messages, tools, temperature: 0.7, max_tokens: 400, reasoning_effort: "none",
            });
            const msg = res.choices[0]!.message;
            const calls = (msg.tool_calls ?? []).filter((c) => c.type === "function");
            if (calls.length === 0) return { conversationId, traceId, action: null, steps: step };
            messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });

            for (const call of calls) {
              const args = parseArgs(call.function.arguments);
              const result = traceTool(world.agent, call.id, call.function.name, args, () => callTool(world, call.function.name, args));
              messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
            }
            const final = calls.find((c) => world.tools[c.function.name]?.final);
            if (final) {
              return {
                conversationId, traceId, steps: step,
                action: { name: final.function.name, args: parseArgs(final.function.arguments) },
              };
            }
          }
          span.setStatus({ code: 2, message: "step_limit" });
          return { conversationId, traceId, action: null, steps: MAX_STEPS };
        },
      );
    }),
  ));
}

export function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function traceTool<T>(agent: string, id: string, name: string, args: unknown, run: () => T): T {
  return Sentry.startSpan(
    {
      op: "gen_ai.execute_tool",
      name: `execute_tool ${name}`,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.agent.name": agent,
        "gen_ai.tool.name": name,
        "gen_ai.tool.call.id": id,
        "gen_ai.tool.call.arguments": JSON.stringify(args),
      },
    },
    (span) => {
      const result = run();
      span.setAttribute("gen_ai.tool.call.result", JSON.stringify(result));
      return result;
    },
  );
}
