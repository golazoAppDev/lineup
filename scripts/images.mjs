// Renders the cover and the viewer images for the write-up into submission/images.
import { mkdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

mkdirSync("submission/images", { recursive: true });
const { report } = JSON.parse(readFileSync("data/cases/customer-claim.json", "utf8"));
const columns = [report.baseline, ...report.findings.filter((f) => f.depth === 0).map((f) => f.screen)];
const guilty = report.findings.filter((f) => f.depth === 0).findIndex((f) => `${report.culprits[0].id}/`.startsWith(`${f.id}/`)) + 1;
const col = (t, i) => `<div class="c">${i === guilty ? "<b>culprit</b>" : ""}<i style="flex:${t.bad};background:#c8371f"></i><i style="flex:${t.lost};background:#c4c1b7"></i><i style="flex:${t.good};background:#007fa3"></i></div>`;
const browser = await chromium.launch();
const cover = await browser.newPage({ viewport: { width: 1000, height: 420 }, deviceScaleFactor: 2 });
await cover.setContent(`<style>body{margin:0;width:1000px;height:420px;background:#fbfaf7;color:#1b1c1f;font-family:"Segoe UI",system-ui,sans-serif;display:grid;grid-template-columns:400px 1fr;gap:44px;padding:44px;box-sizing:border-box;align-items:center}
h1{font-size:46px;line-height:1.08;letter-spacing:-.025em;margin:0}p{font-size:20px;line-height:1.4;color:#5d5f66;margin:18px 0 0}
.w{height:290px;display:flex;gap:9px;align-items:stretch;background:repeating-linear-gradient(#dcdad2 0 1px,transparent 1px 72.5px);margin-top:26px}
.c{flex:1;display:flex;flex-direction:column;gap:2px;position:relative}.c i{border-radius:2px;flex-basis:0}.c b{position:absolute;top:-34px;left:50%;transform:translateX(-50%);background:#1b1c1f;color:#fbfaf7;border-radius:3px;font-size:15px;padding:2px 8px}</style>
<div><h1>Which step made the agent do that?</h1><p>Lineup: suspect spans for AI agents</p></div><div class="w">${columns.map(col).join("")}</div>`);
await cover.screenshot({ path: "submission/images/cover.png" });

const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1.5, colorScheme: "light" });
const shot = async (id, name, from, to) => {
  await page.goto("about:blank");
  await page.goto(`${pathToFileURL("docs/index.html").href}#${id}`);
  const [top, bottom] = await page.evaluate(([a, b]) => {
    const y = (t) => [...document.querySelectorAll("h2")].find((h) => h.textContent.startsWith(t)).getBoundingClientRect().top + scrollY;
    return [a ? y(a) - 20 : 0, y(b) - 20];
  }, [from, to]);
  await page.screenshot({ path: `submission/images/${name}.png`, fullPage: true, clip: { x: 40, y: top, width: 1200, height: bottom - top } });
};
await shot("date-math", "nobody", null, "What Sentry recorded");
await shot("stale-article", "lineup", "The lineup", "Narrowing it down");
await shot("stale-article", "narrowing", "Narrowing it down", "Unseen agent");
await browser.close();
