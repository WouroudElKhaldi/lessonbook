// Three pages: the shelf (every program and course), a course (its contents), and a lesson.
import { arrange } from "/book/order.js";
import { exportLesson, FORMATS, wholeLesson } from "/book/export.js";
import { PARTS, prose } from "/book/parts.js";
import { inMyOrder } from "/book/sort.js";
import { h } from "/extension/lib/dom.js";
import { courseTree } from "/extension/lib/place.js";

const EXTENSION = "ofiipehganfnfiiaifmgkbidaokamjgl";
const view = document.querySelector("#view");
const search = document.querySelector("#search");
const note = document.querySelector("#note");
let lessons = [];
let courses = []; // in order: { key, name, program, color, groups, lessons }
let arranging = false;
let part = "Summary";
let loaded = "";
let courseNotes = {}; // notes on whole courses, by course key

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

// ---------- your own order ----------

let saving = Promise.resolve(); // one at a time, so the last move wins

function saveOrder(value) {
  saving = saving.then(async () => {
    const res = await fetch("/order", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }).catch(() => null);
    say(res?.ok ? "" : "That order wasn't saved. Close the book's black window, double-click OPEN-MY-BOOK, refresh this page, and try again.");
  });
  return saving;
}

const arrangeButton = () =>
  button("Change the order", () => {
    arranging = true;
    draw();
  });

/** `value` makes what is saved from a list of ids. */
function arrangePage(title, sections, value) {
  const stop = async () => {
    await saving;
    arranging = false;
    await load();
    draw();
  };
  const reset = async () => {
    await saveOrder(value([]));
    await load();
  };
  return [
    h("header", { className: "stack" }, h("h1", { dir: "auto" }, title), h("p", { className: "quiet" }, "Drag a line, or use its arrows. It saves by itself.")),
    h("div", { className: "row" }, button("Done", stop, "main"), button("Back to the usual order", reset)),
    arrange(sections, (ids) => saveOrder(value(ids))),
  ];
}

// ---------- the shelf ----------

const cover = (c) =>
  h(
    "a",
    { className: `cover color${c.color}`, href: link("course", c.key) },
    h("span", { className: "title", dir: "auto" }, c.name),
    h("span", { className: "count" }, progress(c.lessons)),
  );

function shelf() {
  if (!lessons.length) return [h("h1", {}, "Your book is empty"), prose("Take notes from a lesson with Lessonbook. It will appear here by itself.")];
  const programs = [...new Map(courses.map((c) => [c.program.id, c.program])).values()];
  if (arranging) {
    const sections = programs.map((p) => ({ name: p.name || "No program yet", items: courses.filter((c) => c.program.id === p.id).map((c) => ({ id: c.key, name: c.name })) }));
    return arrangePage("Order of my courses", sections, (ids) => ({ courses: ids }));
  }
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
    courses.length > 1 && h("div", {}, arrangeButton()),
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
  if (arranging) {
    const sections = c.groups.map((g) => ({ name: g.name, items: g.lessons.map((l) => ({ id: l.id, name: l.title })) }));
    return arrangePage(c.name, sections, (ids) => ({ course: c.key, lessons: ids }));
  }
  const next = c.lessons.find((l) => !l.read);
  return [
    h(
      "header",
      { className: "stack" },
      h("p", { className: "quiet", dir: "auto" }, h("a", { href: "#" }, "My book"), c.program.name && ` › ${c.program.name}`),
      h("h1", { dir: "auto" }, c.name),
      h("p", { className: "quiet" }, progress(c.lessons)),
    ),
    h(
      "div",
      { className: "row" },
      next && h("a", { className: "go", href: link("lesson", next.id) }, readIn(c.lessons) ? "Keep reading" : "Start reading"),
      c.lessons.length > 1 && arrangeButton(),
    ),
    wholeCourse(courseNotes[c.key]),
    ...c.groups.map((g) => h("section", { className: "chapter" }, g.name && h("h2", { dir: "auto" }, g.name), h("div", {}, g.lessons.map((l) => row(l))))),
  ];
}

/** The notes on the whole course, made in the extension from the Courses screen. */
function wholeCourse(entry) {
  if (!entry) return null;
  const n = entry.notes;
  const item = (title, ...rest) => h("li", {}, h("strong", { dir: "auto" }, title), ...rest.filter(Boolean).map((x) => ` ${x}`));
  return h(
    "details",
    { className: "course-notes" },
    h("summary", {}, "About the whole course"),
    ...n.overview.split(/\n\s*\n/).map(prose),
    n.threads.length > 0 && h("section", {}, h("h2", {}, "Ideas that run through it"), ...n.threads.map((t) => h("div", {}, h("h3", { dir: "auto" }, t.idea), t.lessons.length > 0 && h("p", { className: "quiet", dir: "auto" }, t.lessons.join(" → ")), prose(t.how)))),
    n.connections.length > 0 && h("section", {}, h("h2", {}, "How the lessons connect"), h("ul", { dir: "auto" }, n.connections.map((x) => item(`${x.from} → ${x.to}.`, x.link)))),
    n.gaps.length > 0 && h("section", {}, h("h2", {}, "What the course leaves out"), h("ul", { dir: "auto" }, n.gaps.map((x) => item(x.topic, x.why)))),
    n.questions.length > 0 && h("section", {}, h("h2", {}, "Test me on the whole course"), ...n.questions.map((q) => h("details", { className: "idea" }, h("summary", { dir: "auto" }, q.q), prose(q.a)))),
  );
}

// ---------- a lesson ----------

const exportButton = (l, format) =>
  button(format, async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = "One moment…";
    say("");
    await exportLesson(l, format).catch((problem) => say(problem.message));
    b.disabled = false;
    b.textContent = format;
  });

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
      h("div", { className: "row small", role: "group", "aria-label": "Export this lesson" }, "Export this lesson:", Object.keys(FORMATS).map((format) => exportButton(l, format))),
      h("div", { className: "row small" }, !l.url.startsWith("https://lessonbook.invalid/") && h("a", { href: l.url, target: "_blank", rel: "noreferrer" }, "Open the real lesson"), button("Remove", remove, "plain danger")),
    ),
  ];
}

// ---------- drawing ----------

function draw() {
  const query = search.value.trim().toLowerCase();
  const [page, id = ""] = location.hash.slice(1).split("/");
  const name = decodeURIComponent(id);
  const theLesson = page === "lesson" && lessons.find((l) => l.id === name);
  const toPrint = page === "print" && lessons.find((l) => l.id === name); // what the PDF is made from
  if (toPrint) return view.replaceChildren(h("main", {}, wholeLesson(toPrint)));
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
  const order = await fetch("/order")
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  courseNotes = await fetch("/courses")
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  const now = text + JSON.stringify(order) + JSON.stringify(courseNotes);
  if (now === loaded) return; // nothing new: don't close what you're reading
  loaded = now;
  const all = JSON.parse(text).sort((a, b) => a.program.name.localeCompare(b.program.name) || a.course.localeCompare(b.course));
  const usual = courseTree(all).map((c, n) => {
    const list = c.groups.flatMap((g) => g.lessons);
    const key = list[0].courseId || `name:${c.name}`;
    const groups = [...Map.groupBy(inMyOrder(list, order.lessons?.[key], (l) => l.id), (l) => l.group)].map(([name, of]) => ({ name, lessons: of }));
    return { key, name: c.name, program: list[0].program, color: n % 4, groups, lessons: groups.flatMap((g) => g.lessons) };
  });
  courses = inMyOrder(usual, order.courses, (c) => c.key);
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
  arranging = false;
  search.value = "";
  draw();
  scrollTo(0, 0);
});
document.querySelector(".brand").addEventListener("click", () => {
  arranging = false;
  search.value = "";
  draw();
});
addEventListener("focus", fetchNew);
await load();
fetchNew();
