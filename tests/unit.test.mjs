import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { after, cleanProgress, lessonCards, nextReview, toReview } from "../book/cards.js";
import { bookServer, openShelf } from "../book/server.mjs";
import { inMyOrder } from "../book/sort.js";
import { askJson } from "../extension/lib/ai.js";
import { engineFor, GROQ_LEAST, groqEngine, groqUsage, pageWords, realSpeech, usesGroq } from "../extension/lib/engines.js";
import { fileAddress, fileTitle, isFileLesson } from "../extension/lib/file.js";
import { lockKeys, seal, unlockKeys } from "../extension/lib/lock.js";
import { courseMarkdown, lessonFiles, lessonMarkdown } from "../extension/lib/markdown.js";
import { askLesson, cleanAsked, cleanIdeas, cleanNotes, courseNotes, findIdeas, mergeConcepts, repairCues, takeNotes } from "../extension/lib/notes.js";
import { courseTree, placeLesson, realName, slugs, tidyCourse } from "../extension/lib/place.js";
import { mergeCues, quietPoint, RATE, Recorder, sentences, unloop, videoTime } from "../extension/lib/sound.js";
import { readPlaylist, tsSound } from "../extension/lib/stream.js";
import { clock, isPartial, parseClock, parseTranscript, splitText, transcriptText, writtenBy } from "../extension/lib/transcript.js";

test("each language keeps its own way to turn speech into text", () => {
  assert.equal(engineFor("en", { engines: {} }), "local");
  assert.equal(engineFor("ar", { engines: {} }), "groq");
  assert.equal(engineFor("ar", { engines: { ar: "local" } }), "local");
  assert.equal(usesGroq({ engine: "groq" }, { groqKey: "" }), false, "no key, no Groq");
  assert.equal(usesGroq({ engine: "local" }, { groqKey: "k" }), false);
  assert.equal(usesGroq({ engine: "groq" }, { groqKey: "k" }), true);
  assert.equal(writtenBy(["groq", "local"]), "on Groq and on your computer");
  assert.equal(writtenBy([]), "");
});

test("Groq's free limit: what went there in the last hour and day", async () => {
  const now = 100 * 86_400_000;
  const uses = [[now - 90_000_000, 500], [now - 7_200_000, 300], [now - 60_000, 40]];
  assert.deepEqual(groqUsage(uses, now), { hour: 40, day: 340 });
  const used = [];
  const engine = groqEngine({ key: "k", language: "ar", hint: "", onUsed: (s) => used.push(s), fetchImpl: async () => new Response(JSON.stringify({ segments: [] })) });
  await engine.hear(new Float32Array(RATE * 2));
  await engine.hear(new Float32Array(RATE * 30));
  assert.deepEqual(used, [GROQ_LEAST, 30]);
});

test("a recording gets an address that never opens, the same for the same file", () => {
  const url = fileAddress({ name: "Zoom call #3.mp4", size: 1234 });
  assert.equal(url, fileAddress({ name: "Zoom call #3.mp4", size: 1234 }));
  assert.ok(isFileLesson(url));
  assert.ok(!isFileLesson("https://site.dev/courses/a"));
  assert.equal(fileTitle("week_2-pricing.m4a"), "week 2 pricing");
  assert.equal(placeLesson({ url, site: "lessonbook.invalid", channel: "My recordings", title: "Zoom call" }).course, "My recordings");
});

test("course and lesson come from the address", () => {
  const at = (path) => slugs(`https://site.dev${path}`);
  assert.deepEqual(at("/courses/balcony-gardens/chapters/let-your-soil-rest-in-winter"), {
    course: "balcony-gardens",
    group: "",
    lesson: "let-your-soil-rest-in-winter",
  });
  assert.deepEqual(at("/learn/machine-learning/lecture/a1B2c/what-is-a-cost"), { course: "machine-learning", group: "", lesson: "what-is-a-cost" });
  assert.deepEqual(at("/course/web-basics/learn/lecture/1234567"), { course: "web-basics", group: "", lesson: "" });
  assert.deepEqual(at("/courses/css/modules/grid/lessons/gaps"), { course: "css", group: "grid", lesson: "gaps" });
  assert.deepEqual(at("/courses/css#/lessons/gaps"), { course: "css", group: "", lesson: "gaps" });
  assert.deepEqual(at("/watch?v=abc"), { course: "", group: "", lesson: "" });
});

test("on YouTube, the channel is the course", () => {
  const place = placeLesson({ url: "https://www.youtube.com/watch?v=abc", site: "youtube.com", title: "Your first chord", channel: "Six Strings" });
  assert.deepEqual([place.courseId, place.course, place.title], ["youtube.com/Six Strings", "Six Strings", "Your first chord"]);
});

test("a slug finds its real name on the page", () => {
  const names = ["Dashboard", "Garden Basics: Growing Your First Plants at Home", "1. Why leaves turn yellow", "The Quiet Season"];
  assert.equal(realName("garden-basics", names), "Garden Basics: Growing Your First Plants at Home");
  assert.equal(realName("the-quiet-season", names), "The Quiet Season");
  assert.equal(realName("databases", names), "");
});

test("a lesson is placed even when the page gives no names", () => {
  const place = placeLesson({ url: "https://learn.site.dev/courses/balcony-gardens/chapters/next-post", site: "learn.site.dev", title: "Platform" });
  assert.equal(place.course, "Balcony gardens");
  assert.equal(place.courseId, "learn.site.dev/balcony-gardens");
  assert.equal(place.group, "");
});

test("courses keep the order of the platform, not the order you studied in", () => {
  const l = (title, group, order) => ({ title, group, order, courseId: "x/c", course: "C", savedAt: "2026-01-01" });
  const [course] = courseTree([l("Third", "Skills", 2), l("Second", "Start", 1), l("First", "Start", 0)]);
  assert.equal(course.count, 3);
  assert.deepEqual(course.groups.map((g) => [g.name, g.lessons.map((x) => x.title)]), [["Start", ["First", "Second"]], ["Skills", ["Third"]]]);
});

test("a lesson is never the module of the next lesson", () => {
  const l = (slug, title, group) => ({ url: `https://site.dev/courses/balcony-gardens/chapters/${slug}`, title, group, order: null, courseId: "x/g", course: "Balcony gardens", savedAt: "2026-01-01" });
  const saved = [
    l("2.1-pots", "2.1 Pots", "2.0 Tools"),
    l("1.2-light", "1.2 Light", "1.1 How plants drink"),
    l("2.10-shade", "2.10 Shade", "2.9 A lesson I didn't save"),
    l("2.0-tools", "🪴 2.0 Tools", "Module 2: Start small"),
    l("1.1-how-plants-drink", "🌱 How plants drink", ""),
  ];
  const shown = (list) => courseTree(list).flatMap((c) => c.groups.map((g) => [g.name, g.lessons.map((x) => x.title)]));
  const tidy = tidyCourse(saved);
  assert.deepEqual(shown(tidy), [["Module 1", ["1.1 How plants drink", "1.2 Light"]], ["Module 2: Start small", ["2.0 Tools", "2.1 Pots", "2.10 Shade"]]]);
  // later, a page shows the real names
  const seen = tidyCourse(tidy, { modules: ["Module 1: Water & light", "Module 2: Start small"], course: "Balcony Gardens & More" });
  assert.deepEqual(shown(seen)[0], ["Module 1: Water & light", ["1.1 How plants drink", "1.2 Light"]]);
  assert.equal(seen[0].course, "Balcony Gardens & More");
  assert.deepEqual(tidyCourse(seen).map((x, i) => x === seen[i]), seen.map(() => true), "nothing left to change");
  // a course without modules, and your own group names, stay as they are
  const free = [l("intro", "Intro", ""), l("next", "Next", "My favourites"), l("1.1-a", "1.1 A", "")];
  assert.deepEqual(tidyCourse(free).map((x) => x.group), ["", "My favourites", ""]);
});

test("transcripts: srt, vtt, copied from YouTube, plain text", () => {
  assert.deepEqual(parseTranscript("1\r\n00:00:01,000 --> 00:00:03,000\r\nHello <i>you</i>\r\n\r\n2\r\n00:01:05,500 --> 00:01:07,000\r\nBye"), [
    { t: 1, text: "Hello you" },
    { t: 65, text: "Bye" },
  ]);
  assert.deepEqual(parseTranscript("WEBVTT\n\n00:04.000 --> 00:06.000\nHi"), [{ t: 4, text: "Hi" }]);
  assert.deepEqual(parseTranscript("1:05\n1 minute, 5 seconds\nA loop\n1:09 repeats"), [
    { t: 65, text: "A loop" },
    { t: 69, text: "repeats" },
  ]);
  assert.deepEqual(parseTranscript("Just words"), [{ t: null, text: "Just words" }]);
});

test("times", () => {
  assert.equal(clock(65), "1:05");
  assert.equal(clock(3725), "1:02:05");
  assert.equal(parseClock("1:02:05"), 3725);
  assert.equal(parseClock("soon"), null);
});

test("captions are grouped and don't repeat", () => {
  const cues = [{ t: 0, text: "a" }, { t: 3, text: "a" }, { t: 6, text: "b" }, { t: 30, text: "c" }];
  assert.equal(transcriptText(cues), "[0:00] a b\n[0:30] c");
  assert.equal(isPartial(cues, 40), false);
  assert.equal(isPartial(cues, 600), true);
  assert.equal(isPartial([], 600), false);
});

test("splitting loses nothing", () => {
  const text = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
  const parts = splitText(text, 60);
  assert.ok(parts.every((p) => p.length <= 60));
  assert.equal(parts.join("\n"), text);
  assert.deepEqual(splitText("x".repeat(25), 10).map((p) => p.length), [10, 10, 5]);
  assert.deepEqual(splitText(""), []);
});

test("a strange answer can't break the notes", () => {
  assert.deepEqual(cleanNotes(null).concepts, []);
  const notes = cleanNotes({ concepts: [{ name: "Loop", explanation: "x", time: "later" }, { name: "no text" }, 4], remember: ["a", null, {}], terms: "oops" });
  assert.equal(notes.concepts.length, 1);
  assert.equal(notes.concepts[0].time, "");
  assert.deepEqual(notes.remember, ["a"]);
  assert.deepEqual(notes.terms, []);
  assert.deepEqual(cleanIdeas([null, { topic: "T", myWay: "M", beats: ["1", 2] }])[0].beats, ["1", "2"]);
});

test("long lessons go in parts, and invented minutes are fixed or removed", async () => {
  const calls = [];
  const ask = async ({ system, user }) => {
    calls.push(user);
    if (system.includes("mixUps")) return { summary: { oneLine: "Short", points: [{ point: "P", detail: "D" }] }, study: { important: [{ note: "N", why: "W" }, "x"] }, bigPicture: "wrong place" };
    if (system.includes("bigPicture")) return { bigPicture: "All of it", remember: ["r"], concepts: [{ name: "fake", explanation: "no" }] };
    const n = calls.length;
    return { concepts: [{ name: `C${n}`, explanation: "e", time: n === 1 ? "0:07" : "59:00" }], terms: [{ term: "API", meaning: "m" }] };
  };
  const notes = await takeNotes({ title: "T", text: "p".repeat(25_000), cues: [{ t: 5, text: "hi" }, { t: 40, text: "bye" }], program: { name: "Guitar", about: "for fun" }, settings: {}, ask });
  assert.ok(calls.every((c) => c.includes("Part of: Guitar (for fun)")), "the AI always knows the subject");
  assert.equal(calls.length, 5); // video, page in two parts, overview, summary
  assert.deepEqual(notes.concepts.map((c) => [c.name, c.time]), [["C1", "0:05"], ["C2", ""], ["C3", ""]]);
  assert.equal(notes.terms.length, 1);
  assert.equal(notes.bigPicture, "All of it");
  assert.equal(notes.summary.oneLine, "Short");
  assert.deepEqual(notes.study.important, [{ note: "N", why: "W" }]);
});

test("a list of video pieces: the lightest quality, its sound, and never a protected one", () => {
  const at = "https://cdn.dev/v/list.m3u8?key=1";
  const qualities = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900,RESOLUTION=1x1\nbig/v.m3u8\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=999,BANDWIDTH=200\nsmall/v.m3u8\n";
  assert.equal(readPlaylist(qualities, at).next, "https://cdn.dev/v/small/v.m3u8");
  const list = readPlaylist(readFileSync(new URL("fixtures/pieces.m3u8", import.meta.url), "utf8"), at);
  assert.deepEqual([list.duration, list.pieces[2]], [12, { url: "https://cdn.dev/v/piece2.ts", t: 8, length: 4 }]);
  assert.throws(() => readPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts', at), /protected/);
  assert.throws(() => readPlaylist("<html>", at), /readable/);
  const sound = tsSound(readFileSync(new URL("fixtures/piece0.ts", import.meta.url)));
  assert.ok(sound.length > 5000 && sound[0] === 0xff && (sound[1] & 0xf0) === 0xf0);
});

test("misheard lines are corrected in place, and never lost by a bad answer", async () => {
  const cues = Array.from({ length: 62 }, (_, i) => ({ t: i, text: `سطر ${i}` }));
  cues[1] = { t: 1, text: cues[0].text }; // a repetition
  const ask = async ({ user }) => {
    if (user.includes("this is the start")) return { lines: { 0: "n8n", 1: "", 2: "x".repeat(500) } };
    throw new Error("busy");
  };
  const { cues: fixed, problem } = await repairCues({ title: "T", text: "", cues, settings: {}, ask });
  assert.deepEqual(fixed[0], { t: 0, text: "n8n" });
  assert.deepEqual(fixed[1], { t: 3, text: "سطر 3" }); // 1 repeated, 2 was invented, 3 came back too long
  assert.equal(fixed.length, 60);
  assert.equal(problem.message, "busy");
});

test("DeepSeek: tries again after an empty answer, not after a bad key", async () => {
  const answer = (content) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }));
  const replies = [answer("   "), answer('{"ok":true}')];
  assert.deepEqual(await askJson({ key: "k", pause: 0, fetchImpl: async () => replies.shift() }), { ok: true });

  let calls = 0;
  const refused = async () => {
    calls++;
    return new Response("", { status: 401 });
  };
  await assert.rejects(askJson({ key: "k", pause: 0, fetchImpl: refused }), /didn't accept your key/);
  assert.equal(calls, 1);
});

test("the exported file keeps code that contains backticks", () => {
  const notes = cleanNotes({ concepts: [{ name: "Fence", explanation: "e" }], code: [{ snippet: "```js\n1\n```", meaning: "m" }] });
  const md = lessonMarkdown({ title: "T", url: "https://x.dev", course: "C", group: "G", savedAt: "2026-12-15T00:00:00Z", notes, myNotes: "", ideas: [], cues: [], text: "", until: "", worth: "" });
  assert.match(md, /C › G · 2026-12-15/);
  assert.ok(md.includes("````\n```js"));
});

test("heard minutes are right at x2, after a skip", () => {
  const marks = [{ sample: 0, t: 10, speed: 2 }, { sample: 5 * RATE, t: 100, speed: 1 }];
  assert.equal(videoTime(marks, 2 * RATE), 14);
  assert.equal(videoTime(marks, 7 * RATE), 102);
});

test("long sound is cut in a silence, and nothing is lost", () => {
  const sound = new Float32Array(25 * RATE).fill(0.5);
  sound.fill(0, 22 * RATE, 22.5 * RATE);
  const cut = quietPoint(sound) / RATE;
  assert.ok(cut > 22 && cut < 22.5);

  const recorder = new Recorder();
  let given = 0;
  for (let second = 0; second < 60; second++) {
    recorder.mark({ t: second * 2, speed: 2 });
    const piece = recorder.add(sound.slice(0, RATE));
    if (!piece) continue;
    assert.ok(Math.abs(videoTime(piece.marks, 0) - (given / RATE) * 2) < 0.01);
    given += piece.audio.length;
  }
  given += recorder.rest().audio.length;
  assert.equal(given, 60 * RATE);
});

test("hearing a part again replaces it", () => {
  const cue = (t, text) => ({ t, text });
  assert.deepEqual(mergeCues([cue(1, "a"), cue(5, "old"), cue(9, "c")], [cue(4, "b"), cue(6, "d")]).map((c) => c.text), ["a", "b", "d", "c"]);
});

test("one long block becomes sentences with their own time", () => {
  assert.deepEqual(sentences([{ timestamp: [10, null], text: " One. Two?" }], 20), [{ at: 10, text: "One." }, { at: 15, text: "Two?" }]);
  assert.deepEqual(sentences([{ timestamp: [0, 2], text: " " }], 20), []);
});

test("invented and endlessly repeated speech is dropped", () => {
  const segment = (text, more) => ({ start: 1, end: 3, text, no_speech_prob: 0, avg_logprob: -0.2, compression_ratio: 1.5, ...more });
  const heard = realSpeech([segment("مرحبا."), segment("أنت أنت أنت", { compression_ratio: 9 }), segment("Thanks for watching", { no_speech_prob: 0.9, avg_logprob: -1 })]);
  assert.deepEqual(heard, [{ at: 1, text: "مرحبا." }]);
});

test("the page's technical words become a short list", () => {
  const hint = pageWords("Water Beats Luck", `## 1. Seeds Are Not Magic\n\nPost on LinkedIn about your SaaS and your API. ${"Word ".repeat(300)}`);
  for (const w of ["Water Beats Luck", "LinkedIn", "SaaS", "API", "Seeds Are Not Magic"]) assert.ok(hint.includes(w), w);
  assert.ok(hint.length <= 400);
});

test("Groq: sends a real sound file, waits out the free limit by itself, explains a longer one", async () => {
  const sound = new Float32Array(RATE).fill(0.1);
  const limit = (seconds) => new Response("", { status: 429, headers: { "retry-after": String(seconds) } });
  const ok = () => new Response(JSON.stringify({ segments: [{ start: 0, end: 1, text: "start up" }] }));
  const run = (replies, waits = []) => {
    const sent = [];
    const fetchImpl = async (_, { body }) => {
      sent.push(body);
      return replies.shift();
    };
    const engine = groqEngine({ key: "k", language: "ar", hint: "h", wait: async (ms) => waits.push(ms), fetchImpl });
    return { result: engine.hear(sound), sent, waits };
  };
  const first = run([limit(7), ok()]);
  assert.deepEqual(await first.result, [{ at: 0, text: "start up" }]);
  assert.deepEqual(first.waits, [9000]);
  const hour = run([limit(600), limit(1200), ok()]);
  assert.deepEqual(await hour.result, [{ at: 0, text: "start up" }]);
  assert.deepEqual(hour.waits, [602_000, 1_202_000]);
  const file = new DataView(await first.sent[0].get("file").arrayBuffer());
  assert.equal(file.byteLength, 44 + RATE * 2);
  assert.equal(file.getUint32(24, true), RATE);
  assert.equal(first.sent[0].get("language"), "ar");
  await assert.rejects(run([limit(5000)]).result, /free limit.*84 min/);
  await assert.rejects(run([new Response("", { status: 401 })]).result, /didn't accept your key/);
});

test("a stuck model is unstuck, normal repetition stays", () => {
  assert.equal(unloop("وصلنا مرحلة مرحلة مرحلة عشرات"), "وصلنا مرحلة عشرات");
  assert.equal(unloop(`so ${"in this place ".repeat(60)}end`), "so in this place end");
  assert.equal(unloop("very very good, كان عندي كان عندي عقود"), "very very good, كان عندي كان عندي عقود");
});

test("an idea taught in the video and on the page becomes one entry", () => {
  const c = (name, explanation, time = "") => ({ name, explanation, why: "w", taught: "t", time });
  const merged = mergeConcepts([c("Water beats luck", "Water every day.", "7:08"), c("Choose", "x"), c("Water Beats Luck.", "Every pot leaks.")]);
  assert.deepEqual(merged.map((m) => m.name), ["Water beats luck", "Choose"]);
  assert.equal(merged[0].explanation, "Water every day.\n\nEvery pot leaks.");
  assert.equal(merged[0].why, "w");
  assert.equal(merged[0].time, "7:08");
});

test("a lesson becomes five files, and says when the video was cut", () => {
  const notes = cleanNotes({ concepts: [{ name: "Loop", explanation: "e" }], summary: { oneLine: "One", now: ["Open the editor"] }, study: { mixUps: [{ wrong: "a", right: "b" }] } });
  const files = lessonFiles({ title: "T", url: "u", course: "C", group: "", savedAt: "2026-12-15", notes, myNotes: "mine", ideas: [], heard: true, until: "17:40 of 38:12", worth: "Nothing here.", text: "## Head\n\nwritten", cues: [{ t: 0, text: "مرحبا" }, { t: 30, text: "start up" }] });
  assert.deepEqual(Object.keys(files), ["1 transcript.md", "2 explanation.md", "3 summary.md", "4 notes.md", "5 content ideas.md"]);
  assert.ok(Object.values(files).every((f) => f.includes("Only part of the video: 17:40 of 38:12")));
  assert.match(files["1 transcript.md"], /\[0:00\] مرحبا\n\n\[0:30\] start up/);
  assert.match(files["1 transcript.md"], /written on the page\n\n### Head\n\nwritten/);
  assert.match(files["3 summary.md"], /- \[ \] Open the editor/);
  assert.match(files["4 notes.md"], /mine/);
  assert.match(files["5 content ideas.md"], /Nothing here/);
});

test("a lesson with nothing to post is an answer, an empty reply is not", async () => {
  const lesson = { title: "T", notes: cleanNotes({}), myNotes: "", ideas: [] };
  const found = (answer) => findIdeas({ lesson, settings: {}, ask: async () => answer });
  assert.deepEqual(await found({ worth: "none", reason: "Too specific.", ideas: [] }), { ideas: [], worth: "Too specific." });
  await assert.rejects(found({}), /No ideas came back/);
});

test("the book keeps lessons, what you've read, and what you removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "book-"));
  const lesson = { id: "https://site.dev/a", url: "https://site.dev/a", title: "A", program: { id: "p", name: "Guitar" }, notes: {}, secret: "no" };
  const shelf = openShelf(dir);
  shelf.put({ version: "1", lesson });
  shelf.read({ id: lesson.id, read: true });
  shelf.put({ version: "2", lesson: { ...lesson, title: "B" } });
  writeFileSync(join(dir, "broken.json"), "{");
  const again = openShelf(dir); // closed and opened
  assert.deepEqual(again.lessons().map((l) => [l.title, l.read, l.course, l.program.name, l.secret]), [["B", true, "site.dev", "Guitar", undefined]]);
  again.remove({ id: lesson.id });
  assert.deepEqual(openShelf(dir).lessons(), []);
  assert.deepEqual(openShelf(dir).have(), { [lesson.id]: "2" }); // so the extension doesn't send it again
  for (const url of ["javascript:alert(1)", "https://", "", undefined]) assert.throws(() => again.put({ version: "1", lesson: { ...lesson, url } }), /isn't a lesson/);
  rmSync(dir, { recursive: true });
});

test("your own order stays, and new lessons find their place in it", () => {
  const sort = (list, saved) => inMyOrder([...list], saved && [...saved], (x) => x).join("");
  assert.equal(sort("abc"), "abc");
  assert.equal(sort("abc", "cab"), "cab");
  assert.equal(sort("abcd", "cab"), "cabd"); // usually last: last
  assert.equal(sort("abxyc", "cba"), "cbxya"); // after the one it usually follows
  assert.equal(sort("xabc", "cab"), "xcab");
  assert.equal(sort("ac", "cxa"), "ca"); // x was removed

  const dir = mkdtempSync(join(tmpdir(), "book-"));
  const shelf = openShelf(dir);
  shelf.arrange({ courses: ["b", "a"] });
  shelf.arrange({ course: "a", lessons: ["2", "1"] });
  assert.throws(() => shelf.arrange({ course: "a", lessons: [1] }), /isn't an order/);
  assert.throws(() => shelf.arrange({ lessons: ["1"] }), /Which course/);
  const again = openShelf(dir); // closed and opened
  assert.deepEqual(again.order(), { courses: ["b", "a"], lessons: { a: ["2", "1"] } });
  assert.deepEqual(again.lessons(), []);
  again.arrange({ course: "a", lessons: [] });
  assert.deepEqual(again.order().lessons, {});
  rmSync(dir, { recursive: true });
});

test("the book answers only itself and the extension, and gives only its own files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "book-"));
  const server = bookServer(openShelf(dir)).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const ask = (path, headers = {}) =>
    new Promise((ok, no) => {
      request({ port: server.address().port, host: "127.0.0.1", path, headers: { host: "127.0.0.1:4950", ...headers } }, (res) => ok(res.resume().statusCode))
        .on("error", no)
        .end();
    });
  for (const path of ["/", "/lessons", "/extension/lib/dom.js", "/book/book.js"]) assert.equal(await ask(path), 200, path);
  assert.equal(await ask("/lessons", { origin: "chrome-extension://ofiipehganfnfiiaifmgkbidaokamjgl" }), 200);
  assert.equal(await ask("/lessons", { origin: "https://site.dev" }), 403);
  assert.equal(await ask("/lessons", { origin: "chrome-extension://another" }), 403);
  assert.equal(await ask("/lessons", { host: "site.dev" }), 403);
  for (const path of ["/extension/my-voice.txt", "/my-lessons/a.json", "/package.json", "/book/../package.json", "/extension/lib/..%2f..%2fpackage.json", "/.git/config"]) assert.equal(await ask(path), 404, path);
  server.close();
  rmSync(dir, { recursive: true });
});

test("a question is answered from the lesson, at a minute that exists", async () => {
  const lesson = { title: "Small steps", notes: cleanNotes({ concepts: [{ name: "Size", explanation: "Small." }] }), cues: [{ t: 15, text: "a walker" }, { t: 70, text: "every day" }], text: "page", asked: [{ q: "Before?", a: "Yes." }] };
  let sent = "";
  const ask = async ({ user }) => {
    sent = user;
    return { answer: "Because it survives bad days.", time: "1:13", inLesson: true };
  };
  const answer = await askLesson({ lesson, settings: { key: "k", model: "m", lang: "English" }, question: "Why small?", ask });
  assert.deepEqual(answer, { q: "Why small?", a: "Because it survives bad days.", time: "1:10", inLesson: true });
  assert.ok(sent.includes("[0:15] a walker") && sent.includes("Question: Why small?") && sent.includes("- Before?"));
  assert.deepEqual(cleanAsked([{ q: "x", a: "y", time: "soon", inLesson: false }, { q: "no answer" }]), [{ q: "x", a: "y", time: "", inLesson: false }]);
});

test("an idea remembers what you did with it, and new ideas learn from what you posted", async () => {
  const [idea] = cleanIdeas([{ topic: "T", myWay: "M", status: "posted", link: "javascript:alert(1)", result: "2k views" }]);
  assert.deepEqual([idea.status, idea.link, idea.result], ["posted", "", "2k views"]);
  assert.equal(cleanIdeas([{ topic: "T", myWay: "M", status: "viral" }])[0].status, "idea");
  let sent = "";
  const lesson = { title: "L", notes: cleanNotes({}), myNotes: "", ideas: [] };
  const ask = async ({ user }) => {
    sent = user;
    return { reason: "r", ideas: [] };
  };
  await findIdeas({ lesson, settings: {}, posted: [{ ...idea, format: "reel", hook: "H" }], ask });
  assert.ok(sent.includes("- reel: T. Hook: H. How it did: 2k views"));
});

test("notes on a whole course: from the lessons' notes, kept by the book", async () => {
  const lesson = (title) => ({ title, group: "", notes: cleanNotes({ summary: { oneLine: `${title} in one line`, points: [{ point: "P", detail: "D" }] }, concepts: [{ name: `${title} idea`, explanation: "x" }] }) });
  let sent = "";
  const ask = async ({ user }) => {
    sent = user;
    return { overview: "It builds.", threads: [{ idea: "Water", lessons: ["One", "Two"], how: "More each time." }, { how: "no idea" }], gaps: [{ topic: "Soil" }], questions: [{ q: "Q", a: "A" }] };
  };
  await assert.rejects(courseNotes({ name: "C", lessons: [lesson("One")], settings: {}, ask }), /at least two lessons/);
  const notes = await courseNotes({ name: "Pots", lessons: [lesson("One"), lesson("Two")], settings: {}, ask });
  assert.ok(sent.includes("Course: Pots") && sent.includes("One in one line"));
  assert.deepEqual(notes.threads, [{ idea: "Water", how: "More each time.", lessons: ["One", "Two"] }]);
  assert.match(courseMarkdown({ name: "Pots", savedAt: "2026-12-17T10:00:00Z", notes }), /## Ideas that run through it\n\n### Water\n\n\*One → Two\*/);

  const dir = mkdtempSync(join(tmpdir(), "book-"));
  openShelf(dir).putCourse({ key: "site/pots", name: "Pots", savedAt: "2026", version: "v1", notes: { ...notes, extra: "no" } });
  const kept = openShelf(dir).courses()["site/pots"];
  assert.equal(kept.version, "v1");
  assert.equal(kept.notes.extra, undefined);
  assert.deepEqual(openShelf(dir).lessons(), [], "courses.json isn't a lesson");
  rmSync(dir, { recursive: true });
});

test("flashcards come from the notes, and come back later each time you know them", () => {
  const l = { id: "https://site.dev/a", notes: cleanNotes({ questions: [{ q: "Why?", a: "Because." }], terms: [{ term: "Habit", meaning: "Done without deciding." }], study: { mixUps: [{ wrong: "Small is slow.", right: "Small doesn't stop." }] }, concepts: [{ name: "Size", explanation: "Small.\n\nMore text.", why: "Bad days." }] }) };
  const cards = lessonCards(l);
  assert.deepEqual(cards.map((c) => [c.kind, c.front, c.back]), [["question", "Why?", "Because."], ["word", "Habit", "Done without deciding."], ["mix-up", "True or not? Small is slow.", "Small doesn't stop."], ["idea", "Explain: Size", "Small.\n\nBad days."]]);
  assert.equal(new Set(cards.map((c) => c.id)).size, 4);

  const day = 86_400_000;
  let s = nextReview(undefined, "good", 0);
  assert.deepEqual([s.interval, s.due], [1, day]);
  s = nextReview(s, "good", day);
  assert.equal(s.interval, 3);
  s = nextReview(s, "good", 4 * day);
  assert.equal(s.interval, 8); // 3 × 2.5
  const forgot = nextReview(s, "again", 12 * day);
  assert.deepEqual([forgot.reps, forgot.ease, forgot.due - 12 * day], [0, 2.3, 10 * 60_000]);
  assert.ok(nextReview(s, "easy", 0).interval > nextReview(s, "good", 0).interval);
  assert.ok(nextReview(s, "hard", 0).interval < nextReview(s, "good", 0).interval);
  assert.equal(nextReview({ ease: 1.3 }, "hard", 0).ease, 1.3, "never below 1.3");
  assert.deepEqual([after({ due: 10 * 60_000 }, 0), after({ due: day }, 0), after({ due: 3 * day }, 0), after({ due: 90 * day }, 0)], ["10 min", "1 day", "3 days", "3 months"]);

  const [q, w, m, i] = cards;
  const progress = { [q.id]: { due: 5 }, [w.id]: { due: 2 }, [m.id]: { due: 99 } };
  assert.deepEqual(toReview(cards, progress, { now: 10, fresh: 20 }).map((c) => c.id), [w.id, q.id, i.id], "due first, oldest first, then new ones");
  assert.deepEqual(toReview(cards, {}, { now: 10, fresh: 2 }).length, 2);
  assert.equal(cleanProgress({ interval: 1, ease: 2.5, reps: 1, due: "soon" }), null);
  assert.deepEqual(cleanProgress({ interval: -4, ease: 99, reps: 1, due: 5 }), { interval: 0, ease: 5, reps: 1, due: 5 });
});

test("the book keeps your flashcards, highlights and daily backups", () => {
  const dir = mkdtempSync(join(tmpdir(), "book-"));
  const lesson = { id: "https://site.dev/a", url: "https://site.dev/a", title: "A", notes: {} };
  const shelf = openShelf(dir);
  shelf.put({ version: "1", lesson });
  const card = `${lesson.id}|word|Habit`;
  assert.equal(shelf.grade({ id: card, grade: "good", now: 0 }).interval, 1);
  assert.throws(() => shelf.grade({ id: card, grade: "perfect" }), /Again, hard, good or easy/);
  assert.throws(() => shelf.grade({ id: "https://other.dev/x|word|Y", grade: "good" }), /isn't in your book/);
  assert.equal(openShelf(dir).cards()[card].reps, 1, "kept after closing");

  shelf.mark({ id: lesson.id, note: "Mine.", highlights: [{ id: "h1", part: "Summary", quote: "small steps", note: "yes", extra: "no" }, { id: "h2", quote: "  " }] });
  assert.deepEqual(openShelf(dir).marks()[lesson.id], { note: "Mine.", highlights: [{ id: "h1", part: "Summary", quote: "small steps", note: "yes", at: "" }] });
  assert.throws(() => shelf.mark({ id: "https://other.dev/x", note: "x" }), /isn't in your book/);
  shelf.mark({ id: lesson.id, note: "", highlights: [] });
  assert.deepEqual(openShelf(dir).marks(), {}, "nothing left, nothing kept");

  const backup = { app: "lessonbook", version: 1, programs: [], lessons: [{ id: "x" }], courses: [] };
  assert.equal(shelf.lastBackup().version, "");
  for (let d = 1; d <= 16; d++) shelf.backUp({ backup, today: `2026-12-${String(d).padStart(2, "0")}` });
  const files = readdirSync(join(dir, "backups"));
  assert.equal(files.length, 14);
  assert.equal(files[0], "lessonbook-2026-12-03.json");
  assert.equal(shelf.lastBackup().version, createHash("sha256").update(JSON.stringify(backup, null, 2)).digest("hex"), "the extension can tell nothing changed");
  assert.equal(shelf.backUp({ backup: { ...backup, lessons: [] }, today: "2026-12-16" }).file, "");
  assert.match(readFileSync(join(dir, "backups/lessonbook-2026-12-16.json"), "utf8"), /"id": "x"/, "an empty backup never replaces a real one");
  assert.throws(() => shelf.backUp({ backup: { lessons: [] } }), /isn't a Lessonbook backup/);
  assert.deepEqual(openShelf(dir).lessons().map((l) => l.title), ["A"], "the book's files aren't lessons");
  rmSync(dir, { recursive: true });
});

test("keys locked with a passphrase: never saved as they are, and only the right passphrase opens them", async () => {
  const keys = { key: "sk-deepseek-secret", groqKey: "gsk-groq-secret" };
  await assert.rejects(lockKeys(keys, "short"), /at least 8/);
  const { locked, secret } = await lockKeys(keys, "my long passphrase");
  assert.doesNotMatch(JSON.stringify(locked), /secret|deepseek|groq/);
  assert.deepEqual((await unlockKeys(locked, "my long passphrase")).keys, keys);
  await assert.rejects(unlockKeys(locked, "my long passphrasE"), /isn't right/);
  const changed = await seal({ key: "new", groqKey: "" }, secret, locked.salt, locked.rounds); // a new key, while unlocked
  assert.notEqual(changed.iv, locked.iv);
  assert.deepEqual((await unlockKeys(changed, "my long passphrase")).keys, { key: "new", groqKey: "" });
});
