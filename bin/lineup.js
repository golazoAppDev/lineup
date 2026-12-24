#!/usr/bin/env node
// Starts the CLI with Sentry preloaded, and reads .env if there is one.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const at = (p) => new URL(p, import.meta.url).href;
const env = existsSync(".env") ? ["--env-file=.env"] : [];
const { status } = spawnSync(process.execPath, [...env, "--import", at("../src/telemetry.ts"), new URL("../src/cli.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(status ?? 1);
