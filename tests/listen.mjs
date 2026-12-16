// The slow test: a real video without captions, really played at x1.5 and really understood by the speech model.
// It downloads about 80 MB the first time, so it isn't part of CI.
// The Arabic way goes through a fake Groq: it checks that the sound arrives, not how well it's understood.
// SPOKEN=ar SPEED=1.5 tests the large model (570 MB). Without them: English at x1.5. The video must be longer than 45 seconds.
// MODELS=folder takes the speech models from a folder instead of downloading them.
// node tests/listen.mjs path/to/speech.webm "a few words" "that are said in it"
import assert from "node:assert/strict";
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const asked = [];
const sounds = [];
const server = createServer(async (req, res) => {
  if (req.method === "POST") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (data) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (req.url === "/groq") {
      sounds.push(body.length);
      return json({ segments: [{ start: 0, end: 4, text: "كل سنة مئات ال start up عم تفشل." }] });
    }
    asked.push(JSON.parse(body).messages[1].content);
    const content = JSON.stringify({ reason: "Nothing here.", summary: { oneLine: "Small steps." }, bigPicture: "b", concepts: [{ name: "Small steps", explanation: "e", time: "0:30" }] });
    return json({ choices: [{ finish_reason: "stop", message: { content } }] });
  }
  if (req.url.startsWith("/models/")) {
    const model = join(process.env.MODELS, decodeURIComponent(req.url.slice(8)));
    if (!existsSync(model)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Length": statSync(model).size });
    return createReadStream(model).pipe(res);
  }
  if (req.url !== "/video.webm") return res.writeHead(200, { "Content-Type": "text/html" }).end(page1);
  const from = Number(/bytes=(\d+)/.exec(req.headers.range)?.[1] ?? 0);
  res.writeHead(206, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${video.length - 1}/${video.length}` });
  res.end(video.subarray(from));
}).listen(0);
await new Promise((r) => server.once("listening", r));
// the hidden page is out of reach for the test, so its addresses are changed in this copy
const change = (f, from, to) => writeFileSync(join(extension, f), readFileSync(join(extension, f), "utf8").replace(from, to));
const here = `http://localhost:${server.address().port}`;
change("lib/ai.js", "https://api.deepseek.com/chat/completions", `${here}/deepseek`);
change("lib/engines.js", "https://api.groq.com/openai/v1/audio/transcriptions", `${here}/groq`);
if (process.env.MODELS) change("lib/listen-worker.js", "env.allowLocalModels = false;", `env.allowLocalModels = false; env.remoteHost = "${here}/models/";`);
change("lib/book.js", "http://127.0.0.1:4950", "http://127.0.0.1:1");
change("lib/folder.js", "http://127.0.0.1:4949/lesson", "http://127.0.0.1:1/lesson"); // test lessons stay out of your real folder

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
  const page = await context.newPage();
  await page.goto(`http://localhost:${server.address().port}/courses/garden-basics/chapters/small-steps`);
  panel = await context.newPage();
  panel.on("console", (m) => m.type() === "error" && console.error("panel:", m.text()));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await panel.evaluate(async () => (await import("./lib/store.js")).deleteAllLessons()); // the test browser remembers the last run
  await panel.evaluate(async () => (await import("./lib/store.js")).saveSettings({ key: "test-key", spoken: "en", programs: [{ id: "p", name: "Test", about: "", content: true }] }));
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
  const background = context.serviceWorkers()[0];
  await background.evaluate(() => {
    const real = chrome.scripting.executeScript.bind(chrome.scripting);
    globalThis.left = 3;
    chrome.scripting.executeScript = (...args) => (globalThis.left-- > 0 ? Promise.reject(new Error("busy")) : real(...args));
  });
  // the panel is closed for 15 seconds, and it goes on
  const reached = async () => parseInt((await panel.locator("section .quiet").first().innerText()).split(":")[1], 10);
  await panel.waitForFunction(() => /^0:\d\d/.test(document.querySelector("section .quiet").textContent));
  const before = await reached();
  await panel.goto("about:blank");
  await new Promise((r) => setTimeout(r, 15_000));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await panel.getByRole("heading", { name: "Listening" }).waitFor();
  await panel.waitForFunction(() => /^0:\d\d/.test(document.querySelector("section .quiet").textContent));
  const after = await reached();
  console.log(`The video went from ${before} s to ${after} s while the panel was closed`);
  assert.ok(after - before > 12);
  await panel.locator(".taught").waitFor({ timeout: 120_000 });
  await panel.screenshot({ path: join(out, "listening.png") });
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor({ timeout: 600_000 });
  console.log(`Notes after ${Math.round((Date.now() - started) / 1000)} s`);

  assert.ok(await background.evaluate(() => globalThis.left <= 0));
  assert.equal(await panel.getByText("Only part of the video").count(), 0);
  const spoken = asked.find((a) => a.includes("says in the video"));
  console.log(spoken);
  for (const words of expected) assert.ok(spoken.toLowerCase().includes(words.toLowerCase()), `not heard: ${words}`);

  // the words are kept: new notes don't listen again
  await click("Take notes from this page");
  await panel.waitForFunction(() => document.querySelector("#status").textContent === "Your notes are ready." && document.querySelector(".selected"));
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

  // the lesson's tab is closed by accident: what was heard until then is kept, even before the first piece was full
  await click("Listen again");
  await panel.getByLabel("They speak").evaluate((el) => {
    el.value = "en";
    el.dispatchEvent(new Event("change"));
  });
  await click("Listen to the video");
  await panel.getByRole("heading", { name: "Listening" }).waitFor();
  await new Promise((r) => setTimeout(r, 12_000));
  await page.close();
  await panel.getByText(/I only reached 0:\d\d.*What I heard is saved/).waitFor({ timeout: 60_000 });
  const kept = await panel.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).find(([k]) => k.startsWith("heard:"))[1]);
  console.log("Kept after closing the lesson:", kept.cues.map((c) => c.text).join(" "));
  assert.ok(kept.cues.length > 0 && !kept.complete);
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
