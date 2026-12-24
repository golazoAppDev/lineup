export interface Tally { bad: number; good: number; lost: number; n: number }

export const emptyTally = (): Tally => ({ bad: 0, good: 0, lost: 0, n: 0 });
export const rate = (t: Tally, k: "bad" | "good" | "lost"): number => (t.n ? t[k] / t.n : 0);

function logFact(n: number): number {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
}

/** One-sided Fisher exact test: probability of seeing at least `a` hits of `n1` if both groups share one rate. */
export function fisherGreater(a: number, n1: number, c: number, n2: number): number {
  const hits = a + c;
  const total = n1 + n2;
  const base = logFact(n1) + logFact(n2) + logFact(hits) + logFact(total - hits) - logFact(total);
  let p = 0;
  for (let x = a; x <= Math.min(n1, hits); x++) {
    if (hits - x > n2) continue;
    p += Math.exp(base - logFact(x) - logFact(n1 - x) - logFact(hits - x) - logFact(n2 - hits + x));
  }
  return Math.min(1, p);
}

/** 95% Wilson interval for k of n. */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
