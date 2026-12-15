// Loads the real extension in Chromium, on a small fake course, with a fake DeepSeek. Nothing here costs money.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const shots = join(root, "tests/output");
mkdirSync(shots, { recursive: true });

// The test can't click the toolbar icon, which is what opens the page to Lessonbook. This copy gets that access another way.
const work = mkdtempSync(join(tmpdir(), "lessonbook-"));
cpSync(join(root, "extension"), join(work, "extension"), { recursive: true });
rmSync(join(work, "extension/my-voice.txt"), { force: true });
const manifest = JSON.parse(readFileSync(join(work, "extension/manifest.json"), "utf8"));
manifest.host_permissions.push("http://localhost/*");
writeFileSync(join(work, "extension/manifest.json"), JSON.stringify(manifest));

const fixture = (name) => readFileSync(join(root, "tests/fixtures", name));
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname === "/video.webm") {
    const body = fixture("video.webm");
    const from = Number(/bytes=(\d+)/.exec(req.headers.range)?.[1] ?? 0); // seeking needs ranges
    res.writeHead(206, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${body.length - 1}/${body.length}` });
    return res.end(body.subarray(from));
  }
  if (pathname === "/captions.vtt") return res.writeHead(200, { "Content-Type": "text/vtt" }).end(fixture("captions.vtt"));
  let html = fixture("lesson.html").toString();
  if (pathname.endsWith("/rest-day")) html = html.replace(/<track[^>]*>/, "");
  res.writeHead(200, { "Content-Type": "text/html" }).end(html);
}).listen(0);
await new Promise((r) => server.once("listening", r));
const site = `http://localhost:${server.address().port}/courses/garden-basics/chapters`;

const asked = [];
function deepSeek(body) {
  const [system, user] = body.messages.map((m) => m.content);
  asked.push(user);
  if (system.includes("content creator")) {
    const idea = { topic: "Small steps", theirWay: "A runner with too much gear.", myWay: "My gym bag talks to my sofa.", why: "Plans break on bad days.", hook: "My gym bag has seen more of my car than of the gym.", beats: ["The bag waits", "The sofa wins"], format: "reel", check: "" };
    return { ideas: [idea, { ...idea, topic: "Bad days count" }] };
  }
  if (system.includes("bigPicture")) {
    return { bigPicture: "Plans fail when they need perfect weeks.\n\nSmall steps survive bad ones.", teacher: "Starts with a story, then asks a question.", remember: ["A step you can do on a bad day is the right size."], questions: [{ q: "Why do big plans fail?", a: "One bad day breaks them." }] };
  }
  const video = user.includes("says in the video");
  return {
    concepts: [video
      ? { name: "The runner and the walker", time: "0:15", explanation: "Doing a little every day beats doing a lot once.\n\n<img src=x onerror=alert(1)>", why: "You keep going.", taught: "Two people are compared, then a question is left open." }
      : { name: "Small steps", time: "0:15", explanation: "A small step is too easy to skip.", why: "", taught: "The page starts with the failure, then gives the fix." }],
    terms: [{ term: "Habit", meaning: "Something you do without deciding." }],
    code: video ? [] : [{ snippet: "progress = small step × many days", meaning: "Time does the multiplying." }],
  };
}

const context = await chromium.launchPersistentContext(join(work, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 400, height: 860 },
  colorScheme: "light",
  args: [`--disable-extensions-except=${join(work, "extension")}`, `--load-extension=${join(work, "extension")}`],
});

let failed = false;
try {
  await context.route("https://api.deepseek.com/**", async (route) => {
    const content = JSON.stringify(deepSeek(route.request().postDataJSON()));
    await route.fulfill({ json: { choices: [{ finish_reason: "stop", message: { content } }] } });
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;

  const page = await context.newPage();
  await page.goto(`${site}/small-steps`);
  const panel = await context.newPage();
  const errors = [];
  panel.on("pageerror", (e) => errors.push(e.message));
  panel.on("dialog", (d) => (d.type() === "confirm" ? d.accept() : errors.push("a script from the notes ran")));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  // the panel sits beside the lesson in real life; here both are tabs, so clicks must not bring the panel to the front
  const click = (name, scope = panel) => scope.getByRole("button", { name, exact: true }).first().evaluate((el) => el.click());
  await page.bringToFront();

  // no key yet: it asks for one
  await click("Take notes from this page");
  await panel.getByText("First, add your DeepSeek key").waitFor();
  await panel.getByLabel("DeepSeek key").fill("test-key");
  await click("Save");
  await panel.getByText("Saved.").waitFor();

  // a lesson with captions
  await click("Lesson");
  await click("Take notes from this page");
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();
  assert.equal(await panel.locator("header .quiet").first().innerText(), "Garden Basics: Growing Your First Plants › First Harvest");
  assert.match(asked[0], /\[0:00\] Imagine a person who buys running shoes/);
  assert.match(asked[1], /Why big plans fail/);
  assert.match(asked[1], /progress = small step/);
  assert.doesNotMatch(asked[1], /No notes yet|Q&A|Expand All|80%/);
  assert.equal(await panel.locator(".concept img").count(), 0, "text from the AI must stay text");

  // the minute moves the real video
  await click("0:14");
  await page.waitForFunction(() => document.querySelector("video").currentTime >= 14);

  // own notes, then ideas
  await panel.getByRole("textbox", { name: "My notes" }).fill("This is me and the gym.");
  await click("Find my way to tell it");
  await panel.getByText("My gym bag talks to my sofa.").first().waitFor();
  assert.match(asked.at(-1), /This is me and the gym/);
  await panel.screenshot({ path: join(shots, "lesson.png"), fullPage: true });
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  // a lesson without captions: it asks first, and takes a pasted transcript
  await page.goto(`${site}/rest-day`);
  const before = asked.length;
  await click("Take notes from this page");
  await panel.getByText("I can't find the words of the video").waitFor();
  await panel.screenshot({ path: join(shots, "no-captions.png") });
  assert.equal(asked.length, before, "nothing is sent before the answer");
  await panel.getByText("I have the transcript").evaluate((el) => el.click());
  await panel.getByLabel("Transcript", { exact: true }).evaluate((el) => (el.value = "0:01 A rest day is a rest, not a stop."));
  await click("Use this transcript");
  await panel.getByRole("heading", { name: "Rest day" }).waitFor();

  // course > group > lesson, in the platform's order
  await click("Courses");
  await panel.locator(".course").waitFor();
  assert.deepEqual(await panel.locator(".group h3").allInnerTexts(), ["Foundations", "First Harvest"]);
  await panel.screenshot({ path: join(shots, "courses.png") });

  // taking notes again keeps your own words
  await page.goto(`${site}/small-steps`);
  await click("Lesson");
  await click("Take notes from this page");
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();
  assert.equal(await panel.getByRole("textbox", { name: "My notes" }).inputValue(), "This is me and the gym.");

  // renaming the course changes every lesson in it
  await panel.getByText("Change the course, group or title").evaluate((el) => el.click());
  await panel.getByLabel("Course", { exact: true }).evaluate((el) => {
    el.value = "Garden";
    el.dispatchEvent(new Event("change"));
  });
  await panel.getByText("Garden › First Harvest").waitFor();
  await click("Courses");
  await panel.getByText("2 lessons").waitFor();
  assert.equal(await panel.locator(".course").count(), 1);

  // backup, delete, restore
  const saved = await panel.evaluate(async () => (await import("./lib/store.js")).backup());
  assert.doesNotMatch(saved, /test-key/);
  await panel.evaluate(async () => {
    const store = await import("./lib/store.js");
    for (const l of await store.allLessons()) await store.deleteLesson(l.id);
  });
  assert.equal(await panel.evaluate(async (text) => (await import("./lib/store.js")).restore(text), saved), 2);
  assert.equal(await panel.evaluate(async (text) => (await import("./lib/store.js")).restore(text), saved), 0);
  assert.equal(await panel.evaluate(async () => (await import("./lib/store.js")).backup()), saved);

  await panel.emulateMedia({ colorScheme: "dark" });
  await click("Ideas");
  await panel.getByText("Bad days count").waitFor();
  await panel.screenshot({ path: join(shots, "ideas-dark.png") });
  await click("Settings");
  await panel.getByLabel("DeepSeek key").waitFor();
  await panel.screenshot({ path: join(shots, "settings-dark.png"), fullPage: true });

  assert.deepEqual(errors, []);
  console.log("Browser test passed. Pictures are in tests/output.");
} catch (e) {
  failed = true;
  console.error(e);
  for (const p of context.pages()) if (p.url().startsWith("chrome-extension")) console.error("Panel said:", await p.locator("body").innerText().catch(() => ""));
} finally {
  await context.close();
  server.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
