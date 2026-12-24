// Records docs/demo.mp4 from the built viewer. Needs `npm run build:site` first, and ffmpeg on the PATH.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const size = { width: 1280, height: 720 };
const dir = ".lineup/video";
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: size, recordVideo: { dir, size }, colorScheme: "light" });
const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);

const caption = (text) => page.evaluate((t) => {
  let el = document.getElementById("caption");
  if (!el) {
    el = Object.assign(document.createElement("div"), { id: "caption" });
    el.style.cssText = "position:fixed;left:0;right:0;bottom:0;background:#1b1c1f;color:#fbfaf7;font:22px/1.4 'Segoe UI',system-ui,sans-serif;padding:16px 40px;z-index:9;min-height:94px;display:flex;align-items:center";
    document.body.append(el);
    document.body.style.paddingBottom = "120px";
  }
  el.textContent = t;
}, text);
const scrollTo = async (text, offset = 24) => {
  await page.evaluate(([t, o]) => {
    const h = [...document.querySelectorAll("h2")].find((x) => x.textContent.startsWith(t));
    scrollTo({ top: h ? h.getBoundingClientRect().top + scrollY - o : 0, behavior: "smooth" });
  }, [text, offset]);
  await wait(900);
};
const say = async (text, ms) => { await caption(text); await wait(ms); };
const url = pathToFileURL("docs/index.html").href;

await page.goto(`${url}#stale-article`);
await say("A sample support agent refunded an order 45 days after delivery. The policy says 30. Which step made it do that?", 6000);
await scrollTo("What Sentry recorded", 24);
await say("Sentry recorded every model and tool call. All of them finished without an error.", 5500);
await scrollTo("The lineup", 24);
await say("Lineup takes the failed model call from the trace and replays it, each time with one step taken away. Red is the wrong refund, blue is the right answer.", 8000);
await page.getByRole("button", { name: /lookup_ ?order result/ }).first().click();
await say("Without the order lookup the agent gets lost. It needed that step, so the lookup is a witness, not a culprit.", 6000);
await page.getByRole("button", { name: /search_ ?policy result/ }).first().click();
await say("The policy search matters too, but it can hold good and bad facts at once. So Lineup looks inside.", 5500);
await scrollTo("Narrowing it down", 24);
await say("It takes the search result apart, down to single fields and sentences.", 5000);
await page.evaluate(() => [...document.querySelectorAll(".narrow b")].at(-1)?.scrollIntoView({ block: "center", behavior: "smooth" }));
await wait(700);
await say("An old article, Holiday returns, says 60 days. Without its title the agent is right 20 times out of 20, without its sentence 19.", 6500);
await page.evaluate(() => scrollTo({ top: 0 }));
await page.selectOption("#case", "date-math");
await say("Sometimes nobody in the lineup did it. Here nothing misled the agent. It never worked out how old the order was.", 6500);
await say("So Lineup tests a fix on the recorded call: with the days since delivery in the order lookup, it is right 20 times out of 20.", 7000);
await scrollTo("Unseen agent", 24);
await say("Scored on planted faults. On an agent it had never seen, it named the right cause first in 5 of 8.", 7000);
await context.close();
await browser.close();

const webm = (await import("node:fs")).readdirSync(dir).find((f) => f.endsWith(".webm"));
const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", `${dir}/${webm}`, "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "docs/demo.mp4"], { stdio: "inherit" });
process.exit(r.status ?? 1);
