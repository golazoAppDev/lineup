import type OpenAI from "openai";
import type { Output } from "./check.ts";
import type { Decision } from "./trace.ts";

export interface Replay extends Output { tokens: number }
/** Asks the model for this one decision again. Tools are offered but never executed. */
export type Replayer = (d: Decision) => Promise<Replay>;

export function toRequest(d: Decision): OpenAI.ChatCompletionCreateParamsNonStreaming {
  const messages: OpenAI.ChatCompletionMessageParam[] = [];
  if (d.system.length) messages.push({ role: "system", content: d.system.join("\n") });
  for (const m of d.messages) {
    if (m.role === "tool") messages.push({ role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content });
    else if (m.role === "user") messages.push({ role: "user", content: m.content });
    else {
      messages.push({
        role: "assistant", content: m.content,
        ...(m.toolCalls && {
          tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })),
        }),
      });
    }
  }
  return {
    model: process.env.LINEUP_MODEL ?? d.model, messages, temperature: d.temperature, max_tokens: 400,
    ...(d.tools.length && { tools: d.tools.map((t) => ({ type: "function" as const, function: { ...t } })) }),
    ...(process.env.LINEUP_REASONING !== "default" && { reasoning_effort: "none" as const }),
  };
}

export function openAIReplayer(client: OpenAI): Replayer {
  return async (d) => {
    const res = await persist(() => client.chat.completions.create(toRequest(d)));
    const msg = res.choices[0]!.message;
    return {
      text: msg.content ?? "",
      tokens: res.usage?.total_tokens ?? 0,
      toolCalls: (msg.tool_calls ?? []).filter((c) => c.type === "function").map((c) => {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(c.function.arguments); } catch { /* malformed arguments count as no arguments */ }
        return { id: c.id, name: c.function.name, args };
      }),
    };
  };
}

/** An investigation is hundreds of calls. One hiccup of the model server should not throw the others away. */
export async function persist<T>(call: () => Promise<T>, attempts = 3, pauseMs = 2000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await call();
    } catch (e) {
      if (i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, pauseMs * i));
    }
  }
}
