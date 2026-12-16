// Three pages: the shelf (every program and course), a course (its contents), and a lesson.
import { PARTS, prose } from "/book/parts.js";
import { h } from "/extension/lib/dom.js";
import { lessonMarkdown } from "/extension/lib/markdown.js";
import { courseTree } from "/extension/lib/place.js";

const EXTENSION = "ofiipehganfnfiiaifmgkbidaokamjgl";
const view = document.querySelector("#view");
const search = document.querySelector("#search");
const note = document.querySelector("#note");
let lessons = [];
let courses = []; // in order: { key, name, program, groups, lessons }
let part = "Summary";
let loaded = "";

const link = (page, id) => `#${page}/${encodeURIComponent(id)}`;
const many = (n, word) => (n === 1 ? `1 ${word}` : `${n} ${word}s`);
const readIn = (list) => list.filter((l) => l.read).length;
const button = (text, onclick, className = "plain", props = {}) => h("button", { type: "button", className, onclick, ...props }, text);

function progress(list) {
  const done = readIn(list);
  if (!done) return many(list.length, "lesson");
  return done === list.length ? `${many(done, "lesson")}, all read` : `${done} of ${list.length} read`;
}

function say(text) {
  note.textContent = text;
  note.hidden = !text;
}

async function post(where, value) {
  const res = await fetch(where, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }).catch(() => null);
  if (!res?.ok) return say("That wasn't saved. Is the book's black window still open? Double-click OPEN-MY-BOOK, then try again.");
  say("");
  await load();
}

// ---------- the shelf ----------

const cover = (c) =>
  h(
    "a",
    { className: `cover color${courses.indexOf(c) % 4}`, href: link("course", c.key) },
    h("span", { className: "title", dir: "auto" }, c.name),
    h("span", { className: "count" }, progress(c.lessons)),
  );

function shelf() {
  if (!lessons.length) return [h("h1", {}, "Your book is empty"), prose("Take notes from a lesson with Lessonbook. It will appear here by itself.")];
  const programs = [...new Map(courses.map((c) => [c.program.id, c.program])).values()];
  const last = lessons.find((l) => l.id === localStorage.getItem("last"));
  const next = last && !last.read ? last : lessons.find((l) => !l.read);
  return [
    h("header", { className: "stack" }, h("h1", {}, "Everything I'm learning"), h("p", { className: "quiet" }, `${many(lessons.length, "lesson")} in ${many(courses.length, "course")}. ${readIn(lessons)} read.`)),
    next &&
      h(
        "a",
        { className: "next", href: link("lesson", next.id) },
        h("span", { className: "label" }, next === last ? "Keep reading" : "Read next"),
        h("strong", { dir: "auto" }, next.title),
        h("span", { className: "quiet", dir: "auto" }, next.course),
      ),
    ...programs.map((p) =>
      h(
        "section",
        { className: "program" },
        h("div", {}, h("h2", { dir: "auto" }, p.name || "No program yet"), p.about && h("p", { className: "quiet", dir: "auto" }, p.about)),
        h("div", { className: "covers" }, courses.filter((c) => c.program.id === p.id).map(cover)),
      ),
    ),
  ];
}

const row = (l, under = l.notes.summary.oneLine) =>
  h(
    "a",
    { className: "line", href: link("lesson", l.id) },
    h("span", { className: "stack" }, h("strong", { dir: "auto" }, l.title), under && h("span", { className: "quiet", dir: "auto" }, under)),
    l.read && h("span", { className: "done" }, "Read"),
  );

function results(query) {
  const words = (l) => JSON.stringify([l.title, l.course, l.group, l.program.name, l.myNotes, l.notes, l.ideas, l.text, l.cues.map((c) => c.text).join(" ")]);
  const found = lessons.filter((l) => words(l).toLowerCase().includes(query));
  if (!found.length) return [h("h1", {}, "Nothing found"), prose("Try another word, or a shorter one.")];
  return [h("h1", {}, `${many(found.length, "lesson")} found`), h("div", {}, found.map((l) => row(l, [l.program.name, l.course].filter(Boolean).join(" › "))))];
}

// ---------- a course ----------

function course(c) {
  const next = c.lessons.find((l) => !l.read);
  return [
    h(
      "header",
      { className: "stack" },
      h("p", { className: "quiet", dir: "auto" }, h("a", { href: "#" }, "My book"), c.program.name && ` › ${c.program.name}`),
      h("h1", { dir: "auto" }, c.name),
      h("p", { className: "quiet" }, progress(c.lessons)),
    ),
    next && h("div", {}, h("a", { className: "go", href: link("lesson", next.id) }, readIn(c.lessons) ? "Keep reading" : "Start reading")),
    ...c.groups.map((g) => h("section", { className: "chapter" }, g.name && h("h2", { dir: "auto" }, g.name), h("div", {}, g.lessons.map((l) => row(l))))),
  ];
}

// ---------- a lesson ----------

function download(l) {
  const a = h("a", { href: URL.createObjectURL(new Blob([lessonMarkdown(l)], { type: "text/markdown" })), download: `${l.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}.md` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const contents = (c, l) =>
  h(
    "details",
    { className: "contents", open: innerWidth > 900 },
    h("summary", { dir: "auto" }, c.name),
    c.groups.map((g) =>
      h(
        "div",
        {},
        g.name && h("h3", { dir: "auto" }, g.name),
        g.lessons.map((x) => h("a", { href: link("lesson", x.id), dir: "auto", className: x.read ? "read" : "", ...(x === l && { "aria-current": "page" }) }, x.title)),
      ),
    ),
  );

function lesson(l) {
  const c = courses.find((x) => x.lessons.includes(l));
  const at = c.lessons.indexOf(l);
  const turn = (x, text) => (x ? h("a", { href: link("lesson", x.id) }, h("span", { className: "label" }, text), h("span", { dir: "auto" }, x.title)) : h("span"));
  const remove = async () => {
    if (!confirm(`Remove "${l.title}" from your book? The extension keeps its own copy.`)) return;
    await post("/remove", { id: l.id });
    if (!lessons.some((x) => x.id === l.id)) location.hash = link("course", c.key);
  };
  const choose = (name) => () => {
    part = name;
    draw();
  };
  return [
    contents(c, l),
    h(
      "article",
      {},
      h(
        "header",
        { className: "stack" },
        h("p", { className: "quiet", dir: "auto" }, h("a", { href: "#" }, "My book"), " › ", h("a", { href: link("course", c.key) }, c.name), l.group && ` › ${l.group}`),
        h("h1", { dir: "auto" }, l.title),
      ),
      l.until && h("p", { className: "taught" }, `Only part of the video: ${l.until}.`),
      h("div", { className: "parts", role: "group", "aria-label": "Parts of the lesson" }, Object.keys(PARTS).map((name) => button(name, choose(name), "", { "aria-pressed": String(name === part) }))),
      h("div", { className: "page" }, ...PARTS[part](l)),
      h("div", {}, button(l.read ? "Read. Mark as not read" : "I've read it", () => post("/read", { id: l.id, read: !l.read }), l.read ? "plain" : "main")),
      h("nav", { className: "turn", "aria-label": "Other lessons" }, turn(c.lessons[at - 1], "Before"), turn(c.lessons[at + 1], "Next")),
      h("div", { className: "row small" }, h("a", { href: l.url, target: "_blank", rel: "noreferrer" }, "Open the real lesson"), button("Download", () => download(l)), button("Remove", remove, "plain danger")),
    ),
  ];
}

// ---------- drawing ----------

function draw() {
  const query = search.value.trim().toLowerCase();
  const [page, id = ""] = location.hash.slice(1).split("/");
  const name = decodeURIComponent(id);
  const theLesson = page === "lesson" && lessons.find((l) => l.id === name);
  const theCourse = page === "course" && courses.find((c) => c.key === name);
  document.title = query ? "Search" : theLesson ? theLesson.title : theCourse ? theCourse.name : "My book";
  if (query) return view.replaceChildren(h("main", {}, ...results(query)));
  if (theLesson) {
    localStorage.setItem("last", theLesson.id);
    return view.replaceChildren(h("main", { className: "lesson" }, ...lesson(theLesson)));
  }
  view.replaceChildren(h("main", {}, ...(theCourse ? course(theCourse) : shelf())));
}

async function load() {
  const res = await fetch("/lessons").catch(() => null);
  if (!res?.ok) return say("The book is closed. Double-click OPEN-MY-BOOK to open it again.");
  const text = await res.text();
  if (text === loaded) return; // nothing new: don't close what you're reading
  loaded = text;
  const all = JSON.parse(text).sort((a, b) => a.program.name.localeCompare(b.program.name) || a.course.localeCompare(b.course));
  courses = courseTree(all).map((c) => {
    const inOrder = c.groups.flatMap((g) => g.lessons);
    return { ...c, key: inOrder[0].courseId || `name:${c.name}`, program: inOrder[0].program, lessons: inOrder };
  });
  lessons = courses.flatMap((c) => c.lessons);
  draw();
}

/** Asks the extension for what is new. Chrome lets only this page do that. */
async function fetchNew() {
  let answer = null;
  try {
    answer = await chrome.runtime.sendMessage(EXTENSION, "fill the book");
  } catch {} // another browser, or no extension here
  say(answer ? (answer.problem ?? "") : "New lessons can't come in, because the Lessonbook extension doesn't answer. Open this page in the Chrome where you use it, and reload the extension once in chrome://extensions.");
  await load();
}

let typing;
search.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(draw, 150);
});
addEventListener("hashchange", () => {
  part = "Summary";
  search.value = "";
  draw();
  scrollTo(0, 0);
});
document.querySelector(".brand").addEventListener("click", () => {
  search.value = "";
  draw();
});
addEventListener("focus", fetchNew);
await load();
fetchNew();
