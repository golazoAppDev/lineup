/** Finished investigations, stored as JSON so the viewer can show them. */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Check } from "./core/check.ts";
import type { Report } from "./core/lineup.ts";
import type { Decision } from "./core/trace.ts";

export const CASES_DIR = process.env.LINEUP_CASES ?? "data/cases";
export interface Case { id: string; title: string; createdAt: string; check: Check; decision: Decision; report: Report; steps: { op: string; name: string; ms: number; status: string }[] }

export function saveCase(c: Case): string {
  mkdirSync(CASES_DIR, { recursive: true });
  const file = join(CASES_DIR, `${c.id.replace(/[^\w.-]/g, "_")}.json`);
  writeFileSync(file, JSON.stringify(c, null, 2));
  return file;
}
export function loadCases(): Case[] {
  try {
    return readdirSync(CASES_DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(CASES_DIR, f), "utf8")));
  } catch { return []; }
}
