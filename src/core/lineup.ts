/**
 * The investigation. For every suspect: take it out of the recorded context, ask the model again, count what happens.
 *
 *   culprit  without it, the agent does the right thing
 *   witness  without it, the agent can no longer decide (it needed that step)
 *   alibi    without it, the agent still does the wrong thing
 *   unclear  not enough evidence either way
 *
 * A step can hold both the fact the agent needed and the one that misled it, so every step that matters is taken
 * apart, down to single fields and sentences, before anyone is accused.
 */
import { judge, type Check } from "./check.ts";
import type { Replayer } from "./replay.ts";
import { emptyTally, fisherGreater, rate, type Tally } from "./stats.ts";
import { fragmentsOf, lineupOf, withFact, without, type Kind, type Suspect } from "./suspects.ts";
import type { Decision } from "./trace.ts";

export type Verdict = "culprit" | "accomplice" | "witness" | "alibi" | "unclear";
export interface Finding {
  id: string; kind: Kind; label: string; text: string; depth: number;
  verdict: Verdict; screen: Tally; confirm?: Tally; p?: number;
  /** Removing the whole step helps, but no part of it does: the agent was probably right by default, not by reasoning. */
  wholeOnly?: true;
}
export type Conclusion = "culprit" | "accomplices" | "no_suspect" | "not_reproduced";
export interface Report {
  conclusion: Conclusion;
  baseline: Tally;
  findings: Finding[];
  /** Everything proven to cause the failure on its own, strongest first. More than one means they only work together. */
  culprits: Finding[];
  accomplices?: { findings: Finding[]; confirm: Tally; p: number };
  whatIf: { spec: string; tally: Tally; p: number }[];
  replays: number; tokens: number; durationMs: number;
}
export interface Options {
  baselineRuns?: number; screenRuns?: number; confirmRuns?: number; concurrency?: number; alpha?: number; whatIf?: string[];
  /** Wraps each experiment, so it can be traced. */
  around?: <T>(label: string, kind: string, run: () => Promise<T>) => Promise<T>;
  onProgress?: (line: string) => void;
}

/** Smallest change in the success rate worth accusing anyone for. */
const MIN_EFFECT = 0.3;
/** Taking a step away has to prevent at least this share of failures before it is taken apart. */
const MATTERS = 0.2;
const MAX_DEPTH = 5;
/** After this many wrong answers and nothing else, a step gets a provisional alibi. */
const SURE = 4;
const MAX_CONFIRM = 6;

interface Node { f: Finding; s: Suspect; parent?: Node; siblings: number }

export async function investigate(d: Decision, check: Check, replay: Replayer, o: Options = {}): Promise<Report> {
  const { baselineRuns = 20, screenRuns = 8, confirmRuns = 20, concurrency = Number(process.env.LINEUP_CONCURRENCY ?? 4), alpha = 0.01 } = o;
  const around = o.around ?? ((_l, _k, run) => run());
  const say = o.onProgress ?? (() => {});
  const started = Date.now();
  let replays = 0, tokens = 0;

  const sample = (label: string, kind: string, ctx: Decision, n: number, quit = Infinity): Promise<Tally> =>
    around(label, kind, async () => {
      const tally = emptyTally();
      let left = n;
      const worker = async () => {
        // `quit` wrong answers in a row and nothing else: more replays would not change the verdict.
        while (left-- > 0 && !(tally.bad === tally.n && tally.n >= quit)) {
          const r = await replay(ctx);
          tally[judge(check, r)]++; tally.n++; replays++; tokens += r.tokens;
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker));
      return tally;
    });

  const baseline = await sample("as recorded", "baseline", d, baselineRuns);
  say(`as recorded: ${fmt(baseline)}`);
  const report = (r: Partial<Report> & Pick<Report, "conclusion">): Report =>
    ({ baseline, findings: [], culprits: [], whatIf: [], ...r, replays, tokens, durationMs: Date.now() - started });
  if (rate(baseline, "bad") < MIN_EFFECT) return report({ conclusion: "not_reproduced" });

  const gain = (t: Tally) => rate(t, "good") - rate(baseline, "good");
  const badDrop = (t: Tally) => rate(baseline, "bad") - rate(t, "bad");
  const pValue = (t: Tally) => fisherGreater(t.good, t.n, baseline.good, baseline.n);
  const screenVerdict = (t: Tally): Verdict => {
    if (badDrop(t) < MATTERS) return "alibi";
    const lostGain = rate(t, "lost") - rate(baseline, "lost");
    return lostGain >= MIN_EFFECT && lostGain > gain(t) ? "witness" : "unclear";
  };

  // 1. Screen every step, and take apart each one that matters.
  const nodes: Node[] = [];
  const screen = async (suspects: Suspect[], depth: number, parent?: Node): Promise<void> => {
    for (const s of suspects) {
      const t = await sample(s.label, s.kind, without(d, [s]), screenRuns, SURE);
      const f: Finding = { id: s.id, kind: s.kind, label: s.label, text: s.text, depth, verdict: screenVerdict(t), screen: t };
      say(`${"  ".repeat(depth)}without ${s.label}: ${fmt(t)}`);
      const node: Node = { f, s, siblings: suspects.length, ...(parent && { parent }) };
      nodes.push(node);
      if (f.verdict !== "alibi" && depth < MAX_DEPTH) await screen(fragmentsOf(d, s), depth + 1, node);
    }
  };
  await screen(lineupOf(d), 0);

  // 2. Re-test the promising ones on fresh samples, so a lucky screen cannot convict.
  const confirmed: Node[] = [];
  const confirm = async (): Promise<void> => {
    const candidates = nodes
      .filter((n) => !n.f.confirm && gain(n.f.screen) >= MIN_EFFECT)
      .sort((a, b) => rate(b.f.screen, "good") - rate(a.f.screen, "good") || b.f.depth - a.f.depth)
      .slice(0, MAX_CONFIRM);
    for (const n of candidates) {
      const t = await sample(`confirm ${n.f.label}`, n.f.kind, without(d, [n.s]), confirmRuns);
      n.f.confirm = t;
      n.f.p = Math.min(1, pValue(t) * candidates.length);
      if (n.f.p < alpha && gain(t) >= MIN_EFFECT) confirmed.push(n);
      say(`confirm ${n.f.label}: ${fmt(t)} p=${n.f.p.toPrecision(2)}`);
    }
  };

  // 3. Accuse the narrowest confirmed parts only.
  const contains = (a: Node, b: Node): boolean => !!b.parent && (b.parent === a || contains(a, b.parent));
  const narrowed = (n: Node): boolean => (n.parent ? n.siblings > 1 || narrowed(n.parent) : false);
  const accuse = (): Node[] => confirmed.filter((n) => {
    if (confirmed.some((m) => contains(n, m))) return false;
    const whole = !narrowed(n) && fragmentsOf(d, n.s).length > 1;
    if (whole && !n.f.wholeOnly) {
      for (let x: Node | undefined = n; x; x = x.parent) x.f.wholeOnly = true;
      say(`${n.f.label}: no single part is guilty, not accused`);
    }
    return !whole;
  });

  await confirm();
  let convicted = accuse();
  if (!convicted.length) {
    // A short run of bad luck can look like an alibi. Check the provisional ones again before giving up.
    say("nobody convicted, checking the quick alibis again");
    for (const n of nodes.filter((x) => x.f.screen.n < screenRuns)) {
      const more = await sample(`again ${n.f.label}`, n.f.kind, without(d, [n.s]), screenRuns);
      for (const k of ["bad", "good", "lost", "n"] as const) n.f.screen[k] += more[k];
      n.f.verdict = screenVerdict(n.f.screen);
      if (n.f.verdict === "alibi") continue;
      say(`${"  ".repeat(n.f.depth)}without ${n.f.label}, again: ${fmt(n.f.screen)}`);
      if (!nodes.some((x) => x.parent === n)) await screen(fragmentsOf(d, n.s), n.f.depth + 1, n);
    }
    await confirm();
    convicted = accuse();
  }
  for (const n of convicted) n.f.verdict = "culprit";
  convicted.sort((a, b) => rate(b.f.confirm!, "good") - rate(a.f.confirm!, "good"));

  // 4. Nobody acted alone: look for two that are each sufficient, so removing one changes nothing.
  let accomplices: Report["accomplices"];
  if (!convicted.length) {
    const pool = pairPool(d);
    let best: { pair: Suspect[]; t: Tally } | undefined;
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const pair = [pool[i]!, pool[j]!];
        if (sameStep(pair[0]!, pair[1]!)) continue;
        const label = pair.map((s) => s.label).join(" + ");
        const first = await sample(label, "pair", without(d, pair), 1);
        if (!first.good) continue;
        const t = await sample(label, "pair", without(d, pair), 5);
        if (!best || t.good > best.t.good) best = { pair, t };
      }
    }
    if (best && gain(best.t) >= MIN_EFFECT) {
      const label = best.pair.map((s) => s.label).join(" + ");
      const confirm = await sample(`confirm ${label}`, "pair", without(d, best.pair), confirmRuns);
      const p = pValue(confirm);
      say(`confirm pair ${label}: ${fmt(confirm)} p=${p.toPrecision(2)}`);
      if (p < alpha && gain(confirm) >= MIN_EFFECT) {
        const findings = best.pair.map((s): Finding => {
          const known = nodes.find((n) => n.f.id === s.id)?.f;
          if (known) { known.verdict = "accomplice"; return known; }
          return { id: s.id, kind: s.kind, label: s.label, text: s.text, depth: 1, verdict: "accomplice", screen: baseline };
        });
        accomplices = { findings, confirm, p };
      }
    }
  }

  const whatIf: Report["whatIf"] = [];
  for (const spec of o.whatIf ?? []) {
    const tally = await sample(`what if ${spec}`, "what_if", withFact(d, spec), confirmRuns);
    whatIf.push({ spec, tally, p: pValue(tally) });
    say(`what if ${spec}: ${fmt(tally)}`);
  }

  return report({
    conclusion: convicted.length ? "culprit" : accomplices ? "accomplices" : "no_suspect",
    findings: nodes.map((n) => n.f), culprits: convicted.map((n) => n.f), whatIf, ...(accomplices && { accomplices }),
  });
}

/** For pairs, tool results are represented by their entries, because hiding a whole result usually hides needed facts too. */
function pairPool(d: Decision): Suspect[] {
  return lineupOf(d).flatMap((s) => {
    if (s.kind !== "tool_result") return [s];
    let parts = fragmentsOf(d, s);
    while (parts.length === 1) {
      const inner = fragmentsOf(d, parts[0]!);
      if (!inner.length) break;
      parts = inner;
    }
    return parts.length ? parts : [s];
  });
}

const sameStep = (a: Suspect, b: Suspect): boolean => a.kind === b.kind && a.index === b.index;

export const fmt = (t: Tally): string => `${t.bad} wrong, ${t.good} right, ${t.lost} lost of ${t.n}`;
