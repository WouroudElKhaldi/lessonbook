import assert from "node:assert/strict";
import { test } from "node:test";
import { askJson } from "../extension/lib/ai.js";
import { lessonMarkdown } from "../extension/lib/markdown.js";
import { cleanIdeas, cleanNotes, takeNotes } from "../extension/lib/notes.js";
import { courseTree, placeLesson, realName, slugs } from "../extension/lib/place.js";
import { mergeCues, quietPoint, RATE, Recorder, sentences, videoTime } from "../extension/lib/sound.js";
import { clock, isPartial, parseClock, parseTranscript, splitText, transcriptText } from "../extension/lib/transcript.js";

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
    if (system.includes("bigPicture")) return { bigPicture: "All of it", remember: ["r"], concepts: [{ name: "fake", explanation: "no" }] };
    const n = calls.length;
    return { concepts: [{ name: `C${n}`, explanation: "e", time: n === 1 ? "0:07" : "59:00" }], terms: [{ term: "API", meaning: "m" }] };
  };
  const notes = await takeNotes({ title: "T", text: "p".repeat(25_000), cues: [{ t: 5, text: "hi" }, { t: 40, text: "bye" }], settings: {}, ask });
  assert.equal(calls.length, 4); // video, page in two parts, overview
  assert.deepEqual(notes.concepts.map((c) => [c.name, c.time]), [["C1", "0:05"], ["C2", ""], ["C3", ""]]);
  assert.equal(notes.terms.length, 1);
  assert.equal(notes.bigPicture, "All of it");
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
  const md = lessonMarkdown({ title: "T", url: "https://x.dev", course: "C", group: "G", savedAt: "2026-12-15T00:00:00Z", notes, myNotes: "", ideas: [] });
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
