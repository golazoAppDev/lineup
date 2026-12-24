/** Everything in the model's context that could have caused the decision, and how to take it away. */
import type { Decision, Message } from "./trace.ts";

export type Kind = "system" | "tool_description" | "user" | "assistant" | "tool_result";
export type Path = (string | number)[];
export interface Suspect {
  id: string;
  kind: Kind;
  /** Short human name, e.g. `search_policy result`. */
  label: string;
  /** The text the model saw. */
  text: string;
  index: number;
  path: Path;
}

const WITHHELD = "(withheld)";

export function sentences(text: string): string[] {
  return (text.match(/[^.!?\n]+(?:[.!?]+(?=\s|$)|\n|$)|[^\n]+?[.!?]+(?=\s|$)/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

function tryJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return undefined; }
}

function toolNameFor(d: Decision, m: Message): string {
  for (const x of d.messages) for (const c of x.toolCalls ?? []) if (c.id === m.toolCallId) return c.name;
  return "tool";
}

/** Level one: whole steps. */
export function lineupOf(d: Decision): Suspect[] {
  const out: Suspect[] = [];
  d.system.forEach((text, i) => out.push({ id: `system.${i}`, kind: "system", label: `system prompt, line ${i + 1}`, text, index: i, path: [] }));
  d.tools.forEach((t, i) => {
    if (t.description) out.push({ id: `tool.${t.name}`, kind: "tool_description", label: `${t.name} description`, text: t.description, index: i, path: [] });
  });
  const lastUser = d.messages.findLastIndex((m) => m.role === "user");
  let turn = 0;
  const seen: Record<string, number> = {};
  d.messages.forEach((m, i) => {
    if (m.role === "tool") {
      const name = toolNameFor(d, m);
      const k = (seen[name] = (seen[name] ?? 0) + 1);
      out.push({ id: `msg.${i}`, kind: "tool_result", label: `${name} result${k > 1 ? ` #${k}` : ""}`, text: m.content, index: i, path: [] });
    } else if (m.role === "user") {
      turn++;
      const whole: Suspect = { id: `msg.${i}`, kind: "user", label: `user turn ${turn}`, text: m.content, index: i, path: [] };
      // The latest request cannot be hidden whole: without a question there is no decision to compare.
      out.push(...(i === lastUser ? fragmentsOf(d, whole) : [whole]));
    } else if (m.content.trim()) {
      out.push({ id: `msg.${i}`, kind: "assistant", label: "assistant message", text: m.content, index: i, path: [] });
    }
  });
  return out;
}

/** Next level down: the fields, list entries or sentences inside a suspect. */
export function fragmentsOf(d: Decision, s: Suspect): Suspect[] {
  const value = s.kind === "tool_result" ? dig(tryJson(d.messages[s.index]!.content) ?? d.messages[s.index]!.content, s.path) : s.path.length ? undefined : s.text;
  const child = (key: string | number, v: unknown, name: string): Suspect => ({
    ...s, id: `${s.id}/${key}`, path: [...s.path, key], label: name, text: typeof v === "string" ? v : JSON.stringify(v),
  });
  const root = s.label.split(" → ")[0]!;
  const trail = (key: string | number) => [root, [...s.path, key].map((k) => (typeof k === "number" ? `[${k}]` : k)).join(".").replaceAll(".[", "[")].join(" → ");
  if (Array.isArray(value)) return value.map((v, i) => child(i, v, trail(i)));
  if (value && typeof value === "object") return Object.entries(value).map(([k, v]) => child(k, v, trail(k)));
  if (typeof value === "string") {
    const parts = sentences(value);
    if (parts.length > 1) return parts.map((p, i) => child(`s${i}`, p, `${s.label.includes(" → ") ? s.label : root} → sentence ${i + 1}`));
  }
  return [];
}

function dig(v: unknown, path: Path): unknown {
  return path.reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string | number, unknown>)[k] : undefined), v);
}

function removeAt(v: unknown, path: Path): unknown {
  const [head, ...rest] = path;
  if (typeof v === "string") {
    const i = Number(String(head).slice(1));
    return sentences(v).filter((_, k) => k !== i).join(" ");
  }
  if (Array.isArray(v)) return rest.length ? v.map((x, i) => (i === head ? removeAt(x, rest) : x)) : v.filter((_, i) => i !== head);
  const o = { ...(v as Record<string, unknown>) };
  if (rest.length) o[head as string] = removeAt(o[head as string], rest);
  else delete o[head as string];
  return o;
}

/** Returns the decision's context as if these suspects had never been there. Never mutates its input. */
export function without(d: Decision, suspects: Suspect[]): Decision {
  const system = d.system.map((x) => x as string | null);
  const tools = d.tools.map((t) => ({ ...t }));
  const messages = d.messages.map((m) => ({ ...m }));
  // Remove later array entries first so earlier indexes stay valid.
  const ordered = [...suspects].sort((a, b) => JSON.stringify(b.path).localeCompare(JSON.stringify(a.path), undefined, { numeric: true }));
  for (const s of ordered) {
    if (s.kind === "system") {
      system[s.index] = s.path.length ? (removeAt(system[s.index] ?? "", s.path) as string) : null;
    } else if (s.kind === "tool_description") {
      tools[s.index]!.description = s.path.length ? (removeAt(tools[s.index]!.description, s.path) as string) : "";
    } else {
      const m = messages[s.index]!;
      if (!s.path.length) m.content = s.kind === "assistant" ? "" : WITHHELD;
      else {
        const parsed = s.kind === "tool_result" ? tryJson(m.content) : undefined;
        const next = removeAt(parsed ?? m.content, s.path);
        m.content = typeof next === "string" && parsed === undefined ? next : JSON.stringify(next);
      }
    }
  }
  return { ...d, system: system.filter((x): x is string => !!x), tools, messages };
}

/** Adds a fact instead of removing one: `lookup_order.days_since_delivery=45` or `system=Never refund…`. */
export function withFact(d: Decision, spec: string): Decision {
  const eq = spec.indexOf("=");
  if (eq < 1) throw new Error(`Cannot read "${spec}". Use tool.field=value or system=text.`);
  const target = spec.slice(0, eq), raw = spec.slice(eq + 1);
  if (target === "system") return { ...d, system: [...d.system, raw] };
  const dot = target.indexOf(".");
  const tool = target.slice(0, dot), field = target.slice(dot + 1);
  let hit = false;
  const messages = d.messages.map((m) => {
    const parsed = m.role === "tool" && toolNameFor(d, m) === tool ? tryJson(m.content) : undefined;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return m;
    hit = true;
    return { ...m, content: JSON.stringify({ ...parsed, [field]: tryJson(raw) ?? raw }) };
  });
  if (dot < 1 || !hit) throw new Error(`No JSON result from "${tool || target}" in this decision.`);
  return { ...d, messages };
}
