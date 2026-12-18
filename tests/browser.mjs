// Loads the real extension in Chromium, on a small fake course, with a fake DeepSeek. Nothing here costs money.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

process.env.BOOK_PORT = "4951"; // your own book may be open
const { bookServer, openShelf } = await import("../book/server.mjs");
const root = join(import.meta.dirname, "..");
const shots = join(root, "tests/output");
mkdirSync(shots, { recursive: true });

// The test can't click the toolbar icon, which is what opens the page to Lessonbook. This copy gets that access another way.
const work = mkdtempSync(join(tmpdir(), "lessonbook-"));
cpSync(join(root, "extension"), join(work, "extension"), { recursive: true });
rmSync(join(work, "extension/my-voice.txt"), { force: true });
const manifest = JSON.parse(readFileSync(join(work, "extension/manifest.json"), "utf8"));
manifest.host_permissions.push("http://localhost/*");
writeFileSync(join(work, "extension/manifest.json"), JSON.stringify(manifest).replaceAll(":4950/", ":4951/"));
const bookJs = join(work, "extension/lib/book.js");
writeFileSync(bookJs, readFileSync(bookJs, "utf8").replace(":4950", ":4951"));

const fixture = (name) => readFileSync(join(root, "tests/fixtures", name));
const sounds = []; // what the fake Groq got
let slow = 0; // how long the fake DeepSeek thinks, in ms
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname === "/deepseek") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const content = JSON.stringify(deepSeek(JSON.parse(body)));
    await new Promise((r) => setTimeout(r, slow));
    return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }));
  }
  if (pathname === "/video.webm") {
    const body = fixture("video.webm");
    const from = Number(/bytes=(\d+)/.exec(req.headers.range)?.[1] ?? 0); // seeking needs ranges
    res.writeHead(206, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": `bytes ${from}-${body.length - 1}/${body.length}` });
    return res.end(body.subarray(from));
  }
  if (/^\/pieces?\d*\.(ts|m3u8)$/.test(pathname)) return res.writeHead(200).end(fixture(pathname.slice(1)));
  if (pathname === "/groq") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    sounds.push(Buffer.concat(chunks).length);
    return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ segments: [{ start: 2, end: 6, text: "خود rest day." }] }));
  }
  if (pathname === "/captions.vtt") return res.writeHead(200, { "Content-Type": "text/vtt" }).end(fixture("captions.vtt"));
  if (pathname.startsWith("/courses/pots-and-plants/")) return res.writeHead(200, { "Content-Type": "text/html" }).end(fixture("buttons.html").toString().replace(/ aria-current="page"/, pathname.endsWith("/1.2-finding-the-light") ? "$&" : ""));
  let html = fixture("lesson.html").toString();
  if (pathname.endsWith("/rest-day")) html = html.replace(/<track[^>]*>/, "").replace("</body>", '<script>fetch("/pieces.m3u8")</script></body>');
  res.writeHead(200, { "Content-Type": "text/html" }).end(html);
}).listen(0);
await new Promise((r) => server.once("listening", r));
const ai = join(work, "extension/lib/ai.js");
writeFileSync(ai, readFileSync(ai, "utf8").replace("https://api.deepseek.com/chat/completions", `http://localhost:${server.address().port}/deepseek`));
const engines = join(work, "extension/lib/engines.js");
writeFileSync(engines, readFileSync(engines, "utf8").replace("https://api.groq.com/openai/v1/audio/transcriptions", `http://localhost:${server.address().port}/groq`));
const site = `http://localhost:${server.address().port}/courses/garden-basics/chapters`;

// the small program on the computer that takes finished lessons
const taken = [];
const folder = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  taken.push({ origin: req.headers.origin, ...JSON.parse(body) });
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ folder: "Lessons/Test" }));
});
await new Promise((ok, no) => folder.once("listening", ok).once("error", () => no(new Error("Port 4949 is busy: close Lesson Flow first."))).listen(4949, "127.0.0.1"));

// the real book, with an empty shelf. It's closed until the test opens it
const shelf = openShelf(join(work, "my-lessons"));
const book = bookServer(shelf);

const asked = [];
function deepSeek(body) {
  const [system, user] = body.messages.map((m) => m.content);
  asked.push(user);
  if (system.includes("content creator")) {
    const idea = { topic: "Small steps", theirWay: "A runner with too much gear.", myWay: "My gym bag talks to my sofa.", why: "Plans break on bad days.", hook: "My gym bag has seen more of my car than of the gym.", beats: ["The bag waits", "The sofa wins"], format: "reel", check: "" };
    return { worth: "several", reason: "Two ideas stand alone.", ideas: [idea, { ...idea, topic: "Bad days count" }] };
  }
  if (system.includes("mixUps")) {
    return {
      summary: { oneLine: "Small steps you can repeat beat big plans.", why: "You keep going on bad days.", points: [{ point: "Plan for bad days", detail: "A step that is too easy to skip survives them." }, { point: "Repeat it", detail: "Ten minutes a day is an hour a week." }], example: "One push-up every morning. After a month it's a habit.", now: ["Write down one step that takes 5 minutes."] },
      study: { important: [{ note: "Size the step for your worst day.", why: "That's the day that breaks plans." }], mixUps: [{ wrong: "Small means slow.", right: "Small means you don't stop." }], missing: [{ topic: "How to grow the step", why: "It doesn't say when to add more." }], practice: ["Cut one of your goals in ten."], content: [{ note: "Everyone has a gym bag story.", use: "Anyone who stopped something." }] },
    };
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

/** Waits for something that happens outside the page. */
async function until(what, check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Never happened: ${what}`);
}

let failed = false;
try {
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

  // the key locked with a passphrase: never saved as it is. The rest of this test runs with it locked
  await panel.getByLabel("Passphrase", { exact: true }).fill("garden-pass-1");
  await panel.getByLabel("The same passphrase again").fill("garden-pass-2");
  await click("Lock my keys");
  await panel.getByText("The two passphrases aren't the same.").waitFor();
  await panel.getByLabel("The same passphrase again").fill("garden-pass-1");
  await click("Lock my keys");
  await panel.getByText("Your keys are locked.").waitFor();
  const unlocked = await panel.evaluate(() => chrome.storage.local.get(null));
  assert.doesNotMatch(JSON.stringify(unlocked), /test-key/);
  await click("Lock now");
  await panel.getByText("Locked.", { exact: true }).waitFor();
  await click("Lesson");
  await click("Take notes from this page");
  await panel.getByText("Your keys are locked. Type your passphrase here.").waitFor();
  assert.equal(await panel.getByLabel("DeepSeek key").count(), 0, "a locked key isn't shown");
  await panel.getByLabel("Passphrase", { exact: true }).fill("garden-pass-2");
  await click("Unlock");
  await panel.getByText("That passphrase isn't right.").waitFor();
  await panel.getByLabel("Passphrase", { exact: true }).fill("garden-pass-1");
  await click("Unlock");
  await panel.getByText("Unlocked until Chrome closes.").waitFor();
  assert.equal(await panel.getByLabel("DeepSeek key").inputValue(), "test-key");
  await panel.screenshot({ path: join(shots, "settings-lock.png"), fullPage: true });

  // a lesson with captions
  await click("Lesson");
  await click("Take notes from this page");
  // the first time, it asks which program this is
  await panel.getByText("What are you learning here?").waitFor();
  await panel.getByLabel("Name", { exact: true }).fill("Green Thumbs");
  await panel.getByLabel("What you learn in it").fill("growing food at home");
  await panel.screenshot({ path: join(shots, "program.png") });
  await click("Continue");
  await panel.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();
  assert.equal(await panel.locator("header .quiet").first().innerText(), "Green Thumbs › Garden Basics: Growing Your First Plants › First Harvest");
  const [video, written] = ["says in the video", "written on the page"].map((kind) => asked.find((a) => a.includes(kind))); // asked at the same time
  assert.match(asked[0], /^Part of: Green Thumbs \(growing food at home\)/);
  assert.match(video, /\[0:00\] Imagine a person who buys running shoes/);
  assert.match(written, /Why big plans fail/);
  assert.match(written, /progress = small step/);
  assert.doesNotMatch(written, /No notes yet|Q&A|Expand All|80%/);
  assert.equal(await panel.locator(".concept img").count(), 0, "text from the AI must stay text");

  // everything arrives in the folder, in five files
  await panel.getByText("Saved in your folder: Lessons/Test").waitFor();
  assert.match(taken[0].origin, /^chrome-extension:/);
  assert.equal(taken[0].course, "Garden Basics: Growing Your First Plants");
  assert.equal(taken[0].program, "Green Thumbs");
  assert.equal(taken[0].content, true);
  assert.equal(Object.keys(taken[0].files).length, 5);
  assert.match(taken[0].files["1 transcript.md"], /Imagine a person who buys running shoes[\s\S]*Why big plans fail/);
  assert.equal(taken[0].until, "");
  await panel.screenshot({ path: join(shots, "summary.png"), fullPage: true });
  for (const name of ["Full explanation", "Study notes", "Content ideas"]) await panel.locator(".fold > summary", { hasText: name }).evaluate((el) => el.click());

  // the minute moves the real video
  await click("0:14");
  await page.waitForFunction(() => document.querySelector("video").currentTime >= 14);

  // own notes, then ideas
  await panel.getByRole("textbox", { name: "My notes" }).fill("This is me and the gym.");
  await panel.getByRole("textbox", { name: "My notes" }).blur();
  await panel.getByText("My gym bag talks to my sofa.").first().waitFor();
  const had = taken.length;
  await click("Find more ideas");
  await panel.getByText("Saved in your folder").waitFor();
  await panel.waitForFunction(() => document.querySelectorAll(".fold ol li").length === 8);
  assert.match(taken[had].files["4 notes.md"], /This is me and the gym/);
  assert.match(asked.at(-1), /This is me and the gym/);
  await panel.screenshot({ path: join(shots, "lesson.png"), fullPage: true });
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

  // a lesson without captions: it asks first, and takes a pasted transcript
  await page.goto(`${site}/rest-day`);
  const before = asked.length;
  await click("Take notes from this page");
  await panel.getByText("This video has no captions").waitFor();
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
  await panel.getByText("Change the program, course or title").evaluate((el) => el.click());
  await panel.getByLabel("Course", { exact: true }).evaluate((el) => {
    el.value = "Garden";
    el.dispatchEvent(new Event("change"));
  });
  await panel.getByText("Green Thumbs › Garden › First Harvest").waitFor();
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

  // a second program, without content ideas: the whole course moves there
  await click("Settings");
  const add = panel.locator("details", { hasText: "Add a program" });
  await add.locator("summary").evaluate((el) => el.click());
  await add.getByLabel("Name", { exact: true }).fill("Guitar");
  await add.getByRole("checkbox").uncheck();
  await panel.screenshot({ path: join(shots, "programs.png") });
  const resent = taken.length;
  await click("Add it");
  await until("the renamed lessons are sent again", () => taken.length === resent + 2);
  await panel.getByText("Saved in your folder").waitFor();
  await click("Lesson");
  await panel.getByText("Change the program, course or title").evaluate((el) => el.click());
  const sentBefore = taken.length;
  await panel.locator("label", { hasText: "Program" }).locator("select").selectOption({ label: "Guitar" });
  await panel.getByText("Guitar › Garden › First Harvest").waitFor();
  await click("Courses");
  await panel.locator(".program h2", { hasText: "Guitar" }).waitFor();
  assert.deepEqual(await panel.locator(".program h2").allInnerTexts(), ["Guitar"]);
  await panel.screenshot({ path: join(shots, "courses.png") });
  await click("Lesson");
  await click("Save in my folder");
  await until("both lessons are sent", () => taken.length === sentBefore + 2);
  await panel.getByText("Saved in your folder").waitFor();
  assert.deepEqual(taken.slice(sentBefore).map((t) => [t.program, t.content]), [["Guitar", false], ["Guitar", false]]);

  // the course is known now, so it doesn't ask again
  const ideasBefore = asked.length;
  await click("Take notes from this page");
  await until("the new notes are sent", () => taken.length === sentBefore + 3);
  await panel.getByText("Saved in your folder").waitFor();
  await panel.getByRole("button", { name: "Take notes from this page" }).waitFor();
  assert.equal(asked.length, ideasBefore + 4, "video, page, overview, summary");
  assert.equal(asked.slice(ideasBefore).some((a) => a.includes("What the creator wrote")), false, "no content ideas for this program");

  // the panel can be closed while the notes are made
  slow = 1500;
  await click("Take notes from this page");
  await panel.getByText("You can close this panel.").waitFor();
  await panel.goto("about:blank");
  await until("the notes are finished without the panel", () => taken.length === sentBefore + 4);
  await until("the icon says it's done", () => worker.evaluate(async () => (await chrome.action.getBadgeText({})) === "✓"));
  // closed again in the middle, and opened before the end: it shows what is going on
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await panel.getByText("Saved in your folder").waitFor();
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), "");
  await page.bringToFront();
  await click("Take notes from this page");
  await panel.getByText("You can close this panel.").waitFor();
  await panel.reload();
  await panel.getByText("You can close this panel.").waitFor();
  await click("Stop");
  await panel.getByText("Stopped.").waitFor();
  slow = 0;

  await panel.emulateMedia({ colorScheme: "dark" });
  await click("Ideas");
  await panel.getByText("Bad days count").first().waitFor();
  await panel.screenshot({ path: join(shots, "ideas-dark.png") });
  await click("Settings");
  await panel.getByLabel("DeepSeek key").waitFor();
  await panel.screenshot({ path: join(shots, "settings-dark.png"), fullPage: true });

  // the book: closed first, then it takes every lesson that was made while it was closed
  await click("Courses");
  await panel.locator(".program").first().waitFor();
  await click("Open my book");
  await panel.getByText("Your book is closed.").waitFor();
  assert.equal(shelf.lessons().length, 0);
  await new Promise((ok, no) => book.once("listening", ok).once("error", () => no(new Error("Port 4951 is busy."))).listen(4951, "127.0.0.1"));
  const big = await context.newPage();
  big.on("pageerror", (e) => errors.push(e.message));
  big.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  big.on("dialog", (d) => d.accept());
  await big.setViewportSize({ width: 1280, height: 860 });
  await big.goto("http://127.0.0.1:4951/"); // the page itself asks the extension, the panel isn't needed
  await big.locator(".cover").waitFor();
  assert.equal(shelf.lessons().length, 2);
  // and a backup of everything, in the book's folder
  const backups = join(work, "my-lessons/backups");
  await until("a backup is saved", () => existsSync(backups) && readdirSync(backups).length === 1);
  const kept = JSON.parse(readFileSync(join(backups, readdirSync(backups)[0]), "utf8"));
  assert.equal(kept.lessons.length, 2);
  assert.doesNotMatch(JSON.stringify(kept), /test-key/);
  assert.equal(await big.locator("#note").isVisible(), false);
  await big.screenshot({ path: join(shots, "book-shelf.png") });
  await big.locator(".cover").click();
  await big.locator(".go").waitFor();
  assert.deepEqual(await big.locator(".chapter h2").allInnerTexts(), ["Foundations", "First Harvest"]);
  await big.screenshot({ path: join(shots, "book-course.png") });
  // your own order, and back
  await big.getByRole("button", { name: "Change the order" }).click();
  await big.getByRole("button", { name: "Move down: Foundations" }).click();
  await big.getByRole("button", { name: "Done" }).click();
  await big.locator(".go").waitFor();
  assert.deepEqual(await big.locator(".chapter h2").allInnerTexts(), ["First Harvest", "Foundations"]);
  await big.getByRole("button", { name: "Change the order" }).click();
  await big.getByRole("button", { name: "Back to the usual order" }).click();
  await big.getByRole("button", { name: "Move down: Foundations" }).and(big.locator(":enabled")).waitFor();
  await big.getByRole("button", { name: "Done" }).click();
  await big.locator(".go").waitFor();
  assert.deepEqual(await big.locator(".chapter h2").allInnerTexts(), ["Foundations", "First Harvest"]);
  await big.locator(".line", { hasText: "Small Steps Beat Big Plans" }).click();
  await big.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();
  await big.screenshot({ path: join(shots, "book-lesson.png"), fullPage: true });
  for (const name of ["Content ideas", "Transcript", "Notes"]) await big.getByRole("button", { name, exact: true }).click();
  await big.getByText("This is me and the gym.").waitFor();
  await big.getByRole("button", { name: "Explanation", exact: true }).click();
  await big.getByRole("button", { name: "Open all" }).click();
  await big.getByText("Doing a little every day beats doing a lot once.").waitFor();
  assert.equal(await big.locator("main img").count(), 0, "text from the AI must stay text");
  for (const [format, start] of [["PDF", "%PDF-"], ["Word", "PK"], ["Markdown", "# Small Steps Beat Big Plans"]]) {
    const [file] = await Promise.all([big.waitForEvent("download"), big.getByRole("button", { name: format, exact: true }).click()]);
    const saved = join(shots, file.suggestedFilename());
    await file.saveAs(saved);
    assert.ok(readFileSync(saved, "utf8").startsWith(start), format);
  }
  // your own highlight and note, kept apart from the AI's
  await big.getByRole("button", { name: "Summary", exact: true }).click();
  await big.locator(".one").evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 11);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await big.getByRole("button", { name: "Highlight", exact: true }).click();
  await big.locator(".page mark", { hasText: "Small steps" }).waitFor();
  await big.getByRole("textbox", { name: "My note on this" }).fill("Like my old bike.");
  await big.getByRole("textbox", { name: "My note on this" }).blur();
  await until("the highlight is kept", () => Object.values(shelf.marks())[0]?.highlights[0]?.note === "Like my old bike.");
  await big.getByRole("button", { name: "Explanation", exact: true }).click();
  assert.equal(await big.locator(".page mark").count(), 0, "a highlight stays in its own part");
  await big.getByRole("button", { name: "In Summary" }).click();
  await big.locator(".page mark", { hasText: "Small steps" }).waitFor();
  await big.screenshot({ path: join(shots, "book-highlight.png"), fullPage: true });
  await big.getByRole("searchbox").fill("old bike");
  await big.getByText("1 lesson found").waitFor(); // your notes can be searched
  await big.getByRole("searchbox").fill("");
  await big.getByRole("searchbox").dispatchEvent("input");

  // flashcards from the notes, with the keyboard
  await big.locator(".brand").click();
  await big.locator(".next", { hasText: "Flashcards" }).click();
  await big.getByRole("heading", { name: "Flashcards" }).waitFor();
  const cardsLeft = async () => Number((await big.getByText(/cards? left/).innerText()).match(/\d+/)[0]);
  const total = await cardsLeft();
  assert.ok(total >= 8, `two lessons, at least 4 cards each: ${total}`);
  await big.keyboard.press("Space");
  await big.locator(".card .back").waitFor();
  await big.screenshot({ path: join(shots, "book-flashcard.png") });
  await big.getByRole("button", { name: /^3 Good · 1 day$/ }).waitFor();
  await big.keyboard.press("3");
  await until("the answer is kept", () => Object.values(shelf.cards()).some((s) => s.interval === 1 && s.reps === 1));
  assert.equal(await cardsLeft(), total - 1);
  await big.keyboard.press("Space");
  await big.getByRole("button", { name: /^1 Again · 10 min$/ }).click();
  assert.equal(await cardsLeft(), total - 1, "a card you forgot comes back before the end");
  await big.goBack();
  await big.goBack();
  await big.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();

  await big.getByRole("button", { name: "I've read it" }).click();
  await big.getByRole("button", { name: "Read. Mark as not read" }).waitFor();
  await big.locator(".turn a").click();
  await big.getByRole("heading", { name: "Rest day" }).waitFor();
  await big.getByRole("searchbox").fill("running shoes");
  await big.getByText("1 lesson found").waitFor(); // it looks in the transcripts too
  await big.setViewportSize({ width: 390, height: 800 });
  await big.locator(".line").click();
  await big.getByRole("heading", { name: "Small Steps Beat Big Plans" }).waitFor();
  assert.equal(await big.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await big.screenshot({ path: join(shots, "book-phone.png") });
  // a removed lesson doesn't come back by itself
  await big.getByRole("button", { name: "Remove", exact: true }).click();
  await until("the lesson is gone", () => shelf.lessons().length === 1);
  await big.locator(".line", { hasText: "Rest day" }).waitFor();
  assert.equal(await panel.evaluate(async () => (await import("./lib/book.js")).fillBook()), 0);
  assert.equal(shelf.lessons().length, 1);
  await big.close();
  const [fromPanel] = await Promise.all([context.waitForEvent("page"), click("Open my book")]);
  await fromPanel.locator(".cover").waitFor();
  await fromPanel.close();
  await click("Settings");
  await panel.getByLabel("DeepSeek key").waitFor();

  // a menu made of buttons: the lesson above isn't the module
  await page.goto(`${site.replace("garden-basics", "pots-and-plants")}/1.2-finding-the-light`);
  await page.bringToFront();
  await click("Lesson");
  await click("Take notes from this page");
  await panel.getByText("Which program is this lesson from?").waitFor();
  await click("Continue");
  await panel.getByRole("heading", { name: "1.2 Finding the Light" }).waitFor();
  assert.equal(await panel.locator("header .quiet").first().innerText(), "Guitar › Pots & Plants for Small Balconies › Module 1: Water & Light");
  // the same menu without a mark on the current line
  await page.goto(`${site.replace("garden-basics", "pots-and-plants")}/1.3-first-pot`);
  const unmarked = await worker.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.endsWith("/1.3-first-pot")).id);
  const menu = await panel.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: (await import("./lib/read-page.js")).readMenu }))[0].result, unmarked);
  assert.deepEqual([menu.group, menu.modules], ["Module 1: Water & Light", ["Module 1: Water & Light", "Module 2: Starting Small"]]);
  await panel.getByText("Your notes are ready").or(panel.getByText("Saved in your folder")).first().waitFor();
  await click("Settings");
  await panel.getByLabel("DeepSeek key").waitFor();

  // the sound of a video, without playing it
  await panel.evaluate(async () => {
    const store = await import("./lib/store.js");
    await store.saveSettings({ ...(await store.getSettings()), groqKey: "test-groq", spoken: "ar" });
  });
  await page.goto(`${site}/rest-day`);
  await page.bringToFront();
  await click("Lesson");
  await click("Take notes from this page");
  await panel.getByText("This video has no captions").waitFor();
  await panel.screenshot({ path: join(shots, "no-captions.png"), fullPage: true });
  // Groq or this computer: Arabic starts on Groq when there's a key, and each language keeps its own choice
  const engine = panel.getByLabel("Turn speech into text");
  const spoken = panel.getByLabel("They speak");
  assert.equal(await engine.inputValue(), "groq");
  await panel.getByText("The sound is sent to Groq.").waitFor();
  await engine.selectOption("local");
  await panel.getByText("It happens on your computer, and the sound isn't sent anywhere.").waitFor();
  await spoken.selectOption("en");
  assert.equal(await engine.inputValue(), "local", "English starts on this computer");
  await engine.selectOption("groq");
  await spoken.selectOption("ar");
  assert.equal(await engine.inputValue(), "local", "Arabic kept what was chosen for it");
  await engine.selectOption("groq");
  await panel.getByText("The sound is sent to Groq.").waitFor();
  await click("Get the words without playing it");
  await until("the sound became words", async () => (await panel.evaluate(async () => (await import("./lib/store.js")).allLessons())).some((l) => l.heard && l.cues[0]?.t === 2 && l.cues[0].text === "خود rest day."));
  assert.ok(sounds.length === 1 && Math.abs(sounds[0] / 32_000 - 12) < 0.5, `12 seconds of sound: ${sounds}`);
  assert.equal(await page.evaluate(() => document.querySelector("video").paused), true);
  const after = await panel.evaluate(async () => {
    const store = await import("./lib/store.js");
    return { engines: (await store.getSettings()).engines, heardBy: (await store.allLessons()).find((l) => l.heard)?.heardBy };
  });
  assert.deepEqual(after, { engines: { ar: "groq" }, heardBy: ["groq"] }, "the choices are remembered, and the lesson says who wrote its words");
  assert.doesNotMatch(JSON.stringify(await panel.evaluate(() => chrome.storage.local.get(null))), /test-key|test-groq/, "a key added while locked is locked too");
  await panel.getByText("Your notes are ready").or(panel.getByText("Saved in your folder")).first().waitFor();
  await click("Settings");
  await panel.getByLabel("DeepSeek key").waitFor();

  // start fresh: no lesson stays, the key and the programs do
  await click("Delete all lessons");
  await panel.getByText("Every lesson is deleted.").waitFor();
  const left = await panel.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).sort());
  assert.deepEqual(left, ["groqUse", "settings"], "the Groq meter isn't a lesson, so it stays");
  assert.equal(await panel.getByLabel("DeepSeek key").inputValue(), "test-key");

  assert.deepEqual(errors, []);
  console.log("Browser test passed. Pictures are in tests/output.");
} catch (e) {
  failed = true;
  console.error(e);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::${String(e.stack).replaceAll("%", "%25").replaceAll("\n", "%0A")}`); // readable without opening the logs
  for (const p of context.pages()) if (p.url().startsWith("chrome-extension")) console.error("Panel said:", await p.locator("body").innerText().catch(() => ""));
} finally {
  await context.close();
  server.close();
  folder.close();
  book.close();
  book.closeAllConnections();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
