// Every lesson on one big page, in a normal tab. It only reads: changes are made in the panel.
import { h } from "./lib/dom.js";
import { lessonMarkdown } from "./lib/markdown.js";
import { courseTree } from "./lib/place.js";
import * as store from "./lib/store.js";
import { transcriptText } from "./lib/transcript.js";

const tree = document.querySelector("#tree");
const main = document.querySelector("#lesson");
const search = document.querySelector("#search");
let lessons = [];
let programs = [];
let part = "Summary";

const link = (id) => `#${encodeURIComponent(id)}`;
const openId = () => decodeURIComponent(location.hash.slice(1));
const prose = (text) => h("p", { className: "prose", dir: "auto" }, text);
const list = (items, tag = "ul") => h(tag, { dir: "auto" }, items.map((i) => h("li", {}, i)));
const strong = (a, b) => [h("strong", {}, a), b ? ` ${b}` : ""];
const section = (title, show, ...content) => show && h("section", {}, h("h2", {}, title), ...content);
const labelled = (label, text, className = "") => text && h("div", { className }, h("span", { className: "label" }, label), prose(text));
const foldable = (title, extra, ...content) => h("details", { className: "idea" }, h("summary", { dir: "auto" }, title, extra), h("div", { className: "stack" }, ...content));

function openAll() {
  const b = h("button", { type: "button", className: "plain" }, "Open all");
  b.addEventListener("click", () => {
    const all = [...main.querySelectorAll(".idea")];
    const open = !all.every((d) => d.open);
    for (const d of all) d.open = open;
    b.textContent = open ? "Close all" : "Open all";
  });
  return h("div", { className: "row" }, b);
}

const PARTS = {
  Summary: ({ notes: { summary: s, bigPicture } }) =>
    s.oneLine
      ? [
          h("p", { className: "one", dir: "auto" }, s.oneLine),
          s.why && prose(s.why),
          section("The points", s.points.length, list(s.points.map((p) => h("span", {}, strong(`${p.point}.`, p.detail))), "ol")),
          labelled("For example", s.example, "taught"),
          section("Do this now", s.now.length, list(s.now)),
        ]
      : [prose(bigPicture || "This lesson has no summary yet. Take its notes again in the panel.")],
  Explanation: ({ notes: n }) => [
    section("The big picture", n.bigPicture, prose(n.bigPicture)),
    section(
      "The ideas, one by one",
      n.concepts.length,
      openAll(),
      ...n.concepts.map((c) =>
        foldable(c.name, c.time && h("span", { className: "time" }, c.time), prose(c.explanation), labelled("Why it matters", c.why), labelled("How they explained it", c.taught, "taught")),
      ),
    ),
    section("How this person teaches", n.teacher, prose(n.teacher)),
    section("Words", n.terms.length, h("dl", { dir: "auto" }, n.terms.map((t) => h("div", {}, h("dt", {}, t.term), h("dd", {}, t.meaning))))),
    section("Code and formulas", n.code.length, ...n.code.map((c) => h("div", { className: "stack" }, h("pre", { tabIndex: 0 }, c.snippet), prose(c.meaning)))),
  ],
  Notes: ({ notes: { study: s, remember, questions }, myNotes }) => [
    section("Important", s.important.length, list(s.important.map((x) => h("span", {}, strong(x.note, x.why))))),
    section("Easy to mix up", s.mixUps.length, ...s.mixUps.map((x) => h("div", { className: "taught" }, labelled("People think", x.wrong), labelled("In fact", x.right)))),
    section("Remember", remember.length, list(remember)),
    section("What the lesson leaves out", s.missing.length, list(s.missing.map((x) => h("span", {}, strong(x.topic, x.why))))),
    section("Practice", s.practice.length, list(s.practice, "ol")),
    section("Test me", questions.length, ...questions.map((q) => foldable(q.q, "", prose(q.a)))),
    section("What I think", myNotes, prose(myNotes)),
  ],
  "Content ideas": ({ worth, ideas }) => [
    section("Is it worth posting?", worth, prose(worth)),
    ...ideas.map((i) =>
      foldable(
        i.topic,
        h("span", { className: "quiet" }, [i.format, i.series && `${i.series}${i.part && `, part ${i.part}`}`].filter(Boolean).join(" · ")),
        labelled("Hook", i.hook),
        labelled("My way", i.myWay, "taught"),
        i.beats.length > 0 && list(i.beats, "ol"),
        labelled("Their way (don't reuse it)", i.theirWay),
        labelled("Why it matters", i.why),
        labelled("Check first", i.check),
      ),
    ),
    !worth && !ideas.length && prose("No content ideas for this lesson."),
  ],
  Transcript: ({ cues, text, heard }) => [
    section("What they say in the video", cues.length, heard && h("p", { className: "quiet" }, "Written down by a speech tool, so some words are wrong."), ...transcriptText(cues).split("\n").map(prose)),
    section("What is written on the page", text, prose(text)),
    !cues.length && !text && prose("The transcript wasn't saved for this lesson."),
  ],
};

function download(l) {
  const a = h("a", { href: URL.createObjectURL(new Blob([lessonMarkdown(l)], { type: "text/markdown" })), download: `${l.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}.md` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function drawLesson() {
  const l = lessons.find((x) => x.id === openId()) ?? lessons[0];
  for (const a of tree.querySelectorAll("a")) a.toggleAttribute("aria-current", a.getAttribute("href") === (l && link(l.id)));
  if (!l) {
    document.title = "My lessons";
    return main.replaceChildren(h("h1", {}, "No lessons yet"), prose("Open a lesson, click the Lessonbook icon, then “Take notes from this page”. It will appear here."));
  }
  document.title = l.title;
  const place = [programs.find((p) => p.id === l.program)?.name, l.course, l.group].filter(Boolean).join(" › ");
  const choose = (name) => () => {
    part = name;
    drawLesson();
  };
  main.replaceChildren(
    h("header", { className: "stack" }, h("p", { className: "quiet", dir: "auto" }, place), h("h1", { dir: "auto" }, l.title)),
    h(
      "div",
      { className: "row" },
      h("a", { href: l.url, target: "_blank", rel: "noreferrer" }, "Open the lesson"),
      h("button", { type: "button", className: "plain", onclick: () => download(l) }, "Download"),
    ),
    ...(l.until ? [h("p", { className: "taught" }, `Only part of the video: ${l.until}.`)] : []),
    h("div", { className: "parts", role: "group", "aria-label": "Parts of the lesson" }, Object.keys(PARTS).map((name) => h("button", { type: "button", "aria-pressed": String(name === part), onclick: choose(name) }, name))),
    h("div", { className: "page" }, ...PARTS[part](l)),
  );
}

function drawTree() {
  const query = search.value.trim().toLowerCase();
  const found = lessons.filter((l) => JSON.stringify([l.title, l.course, l.group, l.myNotes, l.notes, l.text, l.cues.map((c) => c.text)]).toLowerCase().includes(query));
  const known = (l) => (programs.some((p) => p.id === l.program) ? l.program : "");
  const groups = [...programs, { id: "", name: "No program yet" }].map((p) => [p, found.filter((l) => known(l) === p.id)]).filter(([, of]) => of.length);
  tree.replaceChildren(
    ...groups.map(([p, of]) =>
      h(
        "section",
        {},
        h("h2", { dir: "auto" }, p.name),
        courseTree(of).map((c) => h("div", {}, h("h3", { dir: "auto" }, c.name), c.groups.map((g) => h("div", {}, g.name && h("h4", { dir: "auto" }, g.name), g.lessons.map((l) => h("a", { href: link(l.id), dir: "auto" }, l.title)))))),
      ),
    ),
    ...(query && !found.length ? [h("p", { className: "quiet" }, "Nothing found. Try another word.")] : []),
  );
}

async function load() {
  lessons = await store.allLessons();
  programs = (await store.getSettings()).programs;
  drawTree();
  drawLesson();
}

search.addEventListener("input", () => {
  drawTree();
  for (const a of tree.querySelectorAll("a")) a.toggleAttribute("aria-current", a.getAttribute("href") === location.hash);
});
addEventListener("hashchange", () => {
  part = "Summary";
  drawLesson();
  scrollTo(0, 0);
});
chrome.storage.onChanged.addListener((changes) => {
  if (Object.keys(changes).some((k) => k.startsWith("lesson:") || k === "settings")) load(); // a lesson just finished
});
load();
