import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCases } from "./cases.ts";

const page = fileURLToPath(new URL("../web/index.html", import.meta.url));

/** Local viewer. Binds to loopback only: cases contain customer conversations. */
export function serve(port: number): Promise<void> {
  return new Promise((_, reject) => {
    createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/") return void res.setHeader("content-type", "text/html; charset=utf-8").end(readFileSync(page));
      if (path === "/data.json") {
        const bench = existsSync("data/bench.json") ? JSON.parse(readFileSync("data/bench.json", "utf8")) : null;
        return void res.setHeader("content-type", "application/json").end(JSON.stringify({ cases: loadCases(), bench }));
      }
      res.writeHead(404).end();
    }).on("error", reject).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
  });
}
