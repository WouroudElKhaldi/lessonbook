// The slow test: a real video without captions, really played at x1.5 and really understood by the speech model.
// It downloads about 80 MB the first time, so it isn't part of CI.
// The Arabic way goes through a fake Groq: it checks that the sound arrives, not how well it's understood.
// SPOKEN=ar SPEED=1.5 tests the large model (570 MB). Without them: English at x1.5. The video must be longer than 45 seconds.
// node tests/listen.mjs path/to/speech.webm "a few words" "that are said in it"
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [file, ...expected] = process.argv.slice(2);
if (!file) throw new Error('Give a video with speech: node tests/listen.mjs speech.webm "words said in it"');

const root = join(import.meta.dirname, "..");
const out = join(root, "tests/output");
const extension = join(out, "extension");
mkdirSync(out, { recursive: true });
cpSync(join(root, "extension"), extension, { recursive: true });
const manifest = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
manifest.host_permissions.push("http://localhost/*");
writeFileSync(join(extension, "manifest.json"), JSON.stringify(manifest));

const video = readFileSync(file);
const page1 = readFileSync(join(root, "tests/fixtures/lesson.html"), "utf8").replace(/<track[^>]*>/, "").replace(" muted", "");
const server = createServer((req, res) => {
  if (req.url !== "/video.webm") return res.writeHead(200, { "Content-Type": "text/html" }).end(page1);
  const from = Number(/bytes=(\d+)/.exec(req.headers.range)?.[1] ?? 0);
  res.writeHead(206, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${video.length - 1}/${video.length}` });
  res.end(video.subarray(from));
}).listen(0);
await new Promise((r) => server.once("listening", r));

// Chrome lets an extension listen to a tab after you click its icon. A test can't, so Chrome is told to trust this one.
const open = (flags = []) =>
  chromium.launchPersistentContext(join(out, "profile"), {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--mute-audio"], // a muted browser gives silence to listen to
    viewport: { width: 400, height: 860 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--autoplay-policy=no-user-gesture-required", "--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist", ...flags],
  });
const getId = async (c) => new URL((c.serviceWorkers()[0] ?? (await c.waitForEvent("serviceworker"))).url()).host;
let context = await open();
const id = await getId(context);
await context.close();
context = await open([`--allowlisted-extension-id=${id}`]);

let failed = false;
let panel;
try {
  const asked = [];
  await context.route("https://api.deepseek.com/**", async (route) => {
    asked.push(route.request().postDataJSON().messages[1].content);
    const content = JSON.stringify({ reason: "Nothing here.", summary: { oneLine: "Small steps." }, bigPicture: "b", concepts: [{ name: "Small steps", explanation: "e", time: "0:30" }] });
    await route.fulfill({ json: { choices: [{ finish_reason: "stop", message: { content } }] } });
  });
  await context.route("http://127.0.0.1:4949/**", (route) => route.abort()); // test lessons stay out of your real folder
  const sounds = [];
  await context.route("https://api.groq.com/**", async (route) => {
    sounds.push(route.request().postDataBuffer()?.length ?? 0);
    await route.fulfill({ json: { segments: [{ start: 0, end: 4, text: "كل سنة مئات ال start up عم تفشل." }] } });
  });
  const page = await context.newPage();
  await page.goto(`http://localhost:${server.address().port}/courses/garden-basics/chapters/small-steps`);
  panel = await context.newPage();
  panel.on("console", (m) => m.type() === "error" && console.error("panel:", m.text()));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await panel.evaluate(async () => (await import("./lib/store.js")).deleteAllLessons()); // the test browser remembers the last run
  await panel.evaluate(async () => (await import("./lib/store.js")).saveSettings({ key: "test-key", spoken: "en", programs: [{ id: "p", name: "Test", about: "", content: true }] }));
  console.log("Several processor cores available:", await panel.evaluate(() => crossOriginIsolated));
  const click = (name) => panel.getByRole("button", { name, exact: true }).first().evaluate((el) => el.click());
  await page.bringToFront();

  await click("Take notes from this page");
  await panel.getByText("Which program is this lesson from?").waitFor();
  await click("Continue");
  await panel.getByText("This video has no captions").waitFor();
  await panel.getByLabel("They speak").evaluate((el, value) => {
    el.value = value;
    el.dispatchEvent(new Event("change"));
  }, process.env.SPOKEN || "en");
  await panel.getByLabel("Video speed").evaluate((el, value) => (el.value = value), process.env.SPEED || "1.5");
  await panel.screenshot({ path: join(out, "listen-question.png"), fullPage: true });
  const started = Date.now();
  await click("Listen to the video");
  await panel.getByRole("heading", { name: "Listening" }).waitFor({ timeout: 1_500_000 });
  console.log(`Speech tool ready after ${Math.round((Date.now() - started) / 1000)} s`);
  // a busy page misses a few answers: that must not end the listening
  await panel.evaluate(() => {
    const real = chrome.scripting.executeScript.bind(chrome.scripting);
    let left = 3;
    chrome.scripting.executeScript = (...args) => (left-- > 0 ? Promise.reject(new Error("busy")) : real(...args));
    window.missed = () => left;
  });
  await panel.locator(".taught").waitFor({ timeout: 120_000 });
  await panel.screenshot({ path: join(out, "listening.png") });
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor({ timeout: 600_000 });
  console.log(`Notes after ${Math.round((Date.now() - started) / 1000)} s`);

  assert.ok(await panel.evaluate(() => window.missed() <= 0));
  assert.equal(await panel.getByText("Only part of the video").count(), 0);
  const spoken = asked.find((a) => a.includes("says in the video"));
  console.log(spoken);
  for (const words of expected) assert.ok(spoken.toLowerCase().includes(words.toLowerCase()), `not heard: ${words}`);

  // the words are kept: new notes don't listen again
  await click("Take notes from this page");
  await panel.waitForFunction(() => document.querySelector("#status").hidden && document.querySelector(".selected"));
  assert.equal(asked.filter((a) => a.includes("says in the video")).length, 2);

  // the same lesson again, in Arabic with a Groq key
  await panel.evaluate(async () => {
    const store = await import("./lib/store.js");
    await store.saveSettings({ ...(await store.getSettings()), groqKey: "test-groq" });
  });
  await click("Listen again");
  await panel.getByLabel("They speak").evaluate((el) => {
    el.value = "ar";
    el.dispatchEvent(new Event("change"));
  });
  await panel.screenshot({ path: join(out, "listen-arabic.png"), fullPage: true });
  await click("Listen to the video");
  await panel.getByRole("heading", { name: "Listening" }).waitFor();
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor({ timeout: 120_000 });
  assert.ok(sounds.length === 1 && sounds[0] > 16_000 * 2 * 20, `sound sent: ${sounds}`);
  assert.ok(asked.some((a) => a.includes("كل سنة مئات ال start up")), "the Arabic words reach the notes");
  console.log("Listening test passed.");
} catch (e) {
  failed = true;
  console.error(e);
  console.error("Panel said:", await panel?.locator("body").innerText().catch(() => ""));
} finally {
  await context.close();
  server.close();
}
process.exit(failed ? 1 : 0);
