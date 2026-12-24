import { AsyncLocalStorage } from "node:async_hooks";

/** Which agent is running right now, so auto-instrumented model spans can be attributed to it. */
export const currentAgent = new AsyncLocalStorage<string>();
export const DETECTIVE = "Lineup Detective";
