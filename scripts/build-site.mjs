// Writes the viewer and all cases into one static file that can be hosted anywhere.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const cases = readdirSync("data/cases").filter((f) => f.endsWith(".json")).map((f) => read(`data/cases/${f}`));
const bench = existsSync("data/bench.json") ? read("data/bench.json") : null;
const json = JSON.stringify({ cases, bench }).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
mkdirSync("docs", { recursive: true });
writeFileSync("docs/index.html", readFileSync("web/index.html", "utf8").replace("/*DATA*/", () => `window.LINEUP_DATA=${json}`));
console.log(`docs/index.html: ${cases.length} cases`);
