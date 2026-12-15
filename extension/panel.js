import { ideaMarkdown, lessonMarkdown } from "./lib/markdown.js";
import { findIdeas, takeNotes } from "./lib/notes.js";
import { courseTree, placeLesson } from "./lib/place.js";
import { readFrame, seekVideo } from "./lib/read-page.js";
import * as store from "./lib/store.js";
import { clock, isPartial, parseClock, parseTranscript } from "./lib/transcript.js";

const view = document.querySelector("#view");
const status = document.querySelector("#status");
let lesson = null; // the lesson on screen
let waiting = null; // a page that was read, but needs an answer before its notes are made
let running = null; // AbortController while the AI works

// ---------- small helpers ----------

/** Builds an element. Text always goes in as text, never as HTML: it comes from web pages and from an AI. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter(Boolean));
  return el;
}
const prose = (text) => h("p", { className: "prose", dir: "auto" }, text);
const button = (text, onclick, kind = "plain", props = {}) => h("button", { type: "button", className: kind, onclick, ...props }, text);
const path = (l) => h("p", { className: "quiet", dir: "auto" }, [l.course, l.group].filter(Boolean).join(" › "));

function say(text, kind = "") {
  status.textContent = text;
  status.className = kind;
  status.hidden = !text;
}

/** Runs something that can fail, and tells what went wrong in the panel. */
const safely =
  (fn) =>
  async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      if (e.name === "AbortError") return say("Stopped.");
      console.error(e);
      say(e.message || "Something went wrong.", "bad");
    }
  };

const copy = (text) =>
  safely(async () => {
    await navigator.clipboard.writeText(text());
    say("Copied.");
  });

function download(name, text, type) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- reading the page ----------

const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

async function inject(tabId, func, args = []) {
  try {
    return await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
  } catch {
    throw new Error("I can't see this page yet. Open your lesson, click the Lessonbook icon in the toolbar, then try again.");
  }
}

async function readLesson() {
  const tab = await activeTab();
  const frames = (await inject(tab.id, readFrame)).filter((f) => f.result);
  const top = frames.find((f) => f.frameId === 0)?.result;
  if (!top) throw new Error("This page didn't answer. Reload it and try again.");
  const inside = frames.filter((f) => f.frameId !== 0).map((f) => f.result);

  // the captions with the most words win, whether they were in the video or written on the page
  const size = (cues) => cues.reduce((n, c) => n + c.text.length, 0);
  const cues = [top, ...inside].flatMap((f) => [f.cues, parseTranscript(f.transcript)]).sort((a, b) => size(b) - size(a))[0];
  const alreadyRead = new Set(inside.map((f) => new URL(f.url).origin));
  return {
    ...top,
    text: [top.text, ...inside.filter((f) => !f.hasVideo && f.text.length > 300).map((f) => f.text)].join("\n\n").trim(),
    cues,
    duration: Math.max(...[top, ...inside].map((f) => f.duration)),
    hasVideo: [top, ...inside].some((f) => f.hasVideo),
    players: [...new Set(top.players)].filter((p) => !alreadyRead.has(p)),
  };
}

const start = safely(async () => {
  const settings = await store.getSettings();
  if (!settings.key) {
    await show("settings");
    return say("First, add your DeepSeek key here.");
  }
  say("Reading the page", "busy");
  const page = await readLesson();
  if (!page.cues.length && (page.hasVideo || page.players.length)) waiting = { page, why: "captions" };
  else if (isPartial(page.cues, page.duration)) waiting = { page, why: "part" };
  else return write(page);
  say("");
  await show("lesson");
});

const write = safely(async (page) => {
  if (!page.cues.length && page.text.length < 200) throw new Error("There's almost no text on this page, and no captions. Open a lesson, or paste its transcript.");
  waiting = null;
  running = new AbortController();
  await show("lesson");
  try {
    const place = placeLesson(page);
    const notes = await takeNotes({
      ...page,
      title: place.title,
      settings: await store.getSettings(),
      signal: running.signal,
      onStep: (step) => say(`${step}. Keep this panel open.`, "busy"),
    });
    const id = store.lessonId(page.url);
    const before = await store.getLesson(id);
    const sameCourse = (await store.allLessons()).find((l) => place.courseId && l.courseId === place.courseId);
    lesson = {
      ...place,
      id,
      url: page.url,
      title: before?.title || place.title,
      course: before?.course || sameCourse?.course || place.course,
      group: before?.group || place.group,
      savedAt: new Date().toISOString(),
      from: [page.cues.length && "the video's words", page.text && "the page's text"].filter(Boolean).join(" and "),
      notes,
      myNotes: before?.myNotes ?? "", // taking notes again never erases what you wrote
      ideas: before?.ideas ?? [],
    };
    await store.saveLesson(lesson);
    say("");
  } finally {
    running = null;
    await show("lesson");
  }
});

const jump = (time) =>
  safely(async () => {
    const seconds = parseClock(time);
    const tab = await activeTab();
    let open = "";
    try {
      open = (await inject(tab.id, () => location.href)).find((f) => f.frameId === 0)?.result;
    } catch {} // another page is open: handled below
    if (open && store.lessonId(open) === lesson.id) {
      const moved = await inject(tab.id, seekVideo, [seconds]);
      if (moved.some((f) => f.result)) return say("");
      throw new Error(`I can't move this video. Go to ${time} yourself.`);
    }
    const url = new URL(lesson.url);
    if (/(^|\.)youtube\.com$/.test(url.hostname)) url.searchParams.set("t", `${seconds}s`);
    await chrome.tabs.create({ url: url.href });
    say(`The lesson is opening in a new tab. The moment you want is ${time}.`);
  });

// ---------- the lesson screen ----------

/** Before spending anything: what's missing, and the ways to fix it. */
function questionView({ page, why }) {
  const paste = h("textarea", { "aria-label": "Transcript", placeholder: "Paste the transcript here" });
  const file = h("input", {
    type: "file",
    accept: ".srt,.vtt,.txt",
    "aria-label": "Captions file",
    onchange: safely(async () => {
      paste.value = await file.files[0].text();
    }),
  });
  const reached = page.cues.findLast((c) => c.t !== null)?.t ?? 0;
  const noCaptions = why === "captions";
  return h(
    "section",
    {},
    h("h2", {}, noCaptions ? "I can't find the words of the video" : "I only have part of the video"),
    h(
      "p",
      {},
      noCaptions
        ? "Without them I can write notes from the page's text, but I won't know how the teacher explained things out loud."
        : `The captions stop at ${clock(reached)} of ${clock(page.duration)}. Some players load them while you watch: play the end of the video, then try again.`,
    ),
    page.players.map((origin) =>
      button(
        `Let Lessonbook read the video from ${new URL(origin).hostname}`,
        safely(async () => {
          if (await chrome.permissions.request({ origins: [`${origin}/*`] })) await start();
        }),
        "main",
      ),
    ),
    h("div", { className: "row" }, button("Try again", start), button(noCaptions ? "Use only the page's text" : "Continue with this part", () => write(page))),
    h(
      "details",
      {},
      h("summary", {}, "I have the transcript"),
      h(
        "div",
        { className: "stack" },
        paste,
        file,
        button(
          "Use this transcript",
          safely(async () => {
            const cues = parseTranscript(paste.value);
            if (!cues.length) throw new Error("Paste the transcript first, or choose its file.");
            await write({ ...page, cues });
          }),
          "main",
        ),
      ),
    ),
  );
}

const conceptView = (c) =>
  h(
    "article",
    { className: "concept" },
    h("header", {}, h("h3", { dir: "auto" }, c.name), c.time && button(c.time, jump(c.time), "time", { title: "Go to this moment in the video" })),
    prose(c.explanation),
    c.why && h("div", {}, h("span", { className: "label" }, "Why it matters"), prose(c.why)),
    c.taught && h("div", { className: "taught" }, h("span", { className: "label" }, "How they explained it"), prose(c.taught)),
  );

function ideaView(idea, owner) {
  const line = (label, text) => text && h("div", {}, h("span", { className: "label" }, label), prose(text));
  const remove = async () => {
    owner.ideas = owner.ideas.filter((i) => i !== idea);
    await store.saveLesson(owner);
    await show();
  };
  return h(
    "article",
    { className: "concept" },
    h("h3", { dir: "auto" }, idea.topic),
    line("Hook", idea.hook),
    line("Their way", idea.theirWay),
    h("div", { className: "taught" }, line("My way", idea.myWay)),
    line("Why it matters", idea.why),
    idea.beats.length > 0 && h("ol", { dir: "auto" }, idea.beats.map((b) => h("li", {}, b))),
    line("Format", idea.format),
    line("Check first", idea.check),
    h("div", { className: "row" }, button("Copy", copy(() => ideaMarkdown(idea))), button("Remove", safely(remove), "plain danger")),
  );
}

const moreIdeas = safely(async () => {
  const target = lesson;
  running = new AbortController();
  await show("lesson");
  say("Looking for your own way to tell it. Keep this panel open.", "busy");
  try {
    const found = await findIdeas({ lesson: target, settings: await store.getSettings(), signal: running.signal });
    target.ideas = [...found, ...target.ideas];
    await store.saveLesson(target);
    say("");
  } finally {
    running = null;
    await show();
  }
});

const field = (label, value, save) => h("label", {}, label, h("input", { value, dir: "auto", onchange: safely((e) => save(e.target.value.trim())) }));
const part = (title, show, ...content) => show && h("section", {}, h("h2", {}, title), ...content);

function lessonView() {
  if (waiting) return [questionView(waiting)];
  const take = running ? button("Stop", () => running?.abort()) : button("Take notes from this page", start, "main");
  if (!lesson) {
    return [
      h(
        "section",
        {},
        h("h1", {}, "What did this lesson teach you?"),
        h("p", {}, "Open a lesson, then press the button. You get every concept in full, how the teacher explained it, and then your own way to tell it."),
        take,
      ),
    ];
  }

  const shownLesson = lesson;
  const { notes } = shownLesson;
  const save = (changes) => store.saveLesson(Object.assign(shownLesson, changes));
  const rename = (key) => async (value) => {
    if (value || key === "group") await save({ [key]: value });
    if (key === "course" && value) await store.renameCourse(shownLesson, value);
    await show();
  };
  const remove = async () => {
    if (!confirm(`Delete your notes and ideas for "${shownLesson.title}"?`)) return;
    await store.deleteLesson(shownLesson.id);
    lesson = null;
    await show("courses");
  };

  return [
    take,
    h(
      "header",
      { className: "stack" },
      path(shownLesson),
      h("h1", { className: "selected", dir: "auto" }, shownLesson.title, h("i"), h("i"), h("i"), h("i")),
      h("p", { className: "quiet" }, `Made from ${shownLesson.from}. `, h("a", { href: shownLesson.url, target: "_blank", rel: "noreferrer" }, "Open the lesson")),
      h(
        "details",
        {},
        h("summary", {}, "Change the course, group or title"),
        h(
          "div",
          { className: "stack" },
          field("Course", shownLesson.course, rename("course")),
          field("Group", shownLesson.group, rename("group")),
          field("Lesson", shownLesson.title, rename("title")),
        ),
      ),
    ),
    part("The big picture", notes.bigPicture, prose(notes.bigPicture)),
    part("The concepts", true, ...notes.concepts.map(conceptView)),
    part("How this person teaches", notes.teacher, prose(notes.teacher)),
    part("Words", notes.terms.length, h("dl", { dir: "auto" }, notes.terms.map((t) => h("div", {}, h("dt", {}, t.term), h("dd", {}, t.meaning))))),
    part("Code and formulas", notes.code.length, ...notes.code.map((c) => h("div", { className: "stack" }, h("pre", { tabIndex: 0 }, c.snippet), prose(c.meaning)))),
    part("Remember", notes.remember.length, h("ul", { dir: "auto" }, notes.remember.map((r) => h("li", {}, r)))),
    part("Test me", notes.questions.length, ...notes.questions.map((q) => h("details", {}, h("summary", { dir: "auto" }, q.q), prose(q.a)))),
    part(
      "My notes",
      true,
      h("textarea", {
        "aria-label": "My notes",
        dir: "auto",
        value: shownLesson.myNotes,
        placeholder: "What surprised you? What does it remind you of? This also feeds your ideas.",
        oninput: safely((e) => save({ myNotes: e.target.value })),
      }),
    ),
    part(
      "My way",
      true,
      h("p", {}, "They explained it their way. Find a new, funnier one that sounds like you."),
      button(shownLesson.ideas.length ? "Find 4 more ideas" : "Find my way to tell it", moreIdeas, "main", { disabled: Boolean(running) }),
      ...shownLesson.ideas.map((i) => ideaView(i, shownLesson)),
    ),
    h(
      "div",
      { className: "row" },
      button("Copy everything", copy(() => lessonMarkdown(shownLesson))),
      button("Download", () => download(`${shownLesson.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}.md`, lessonMarkdown(shownLesson), "text/markdown")),
      button("Delete", safely(remove), "plain danger", { disabled: Boolean(running) }),
    ),
  ];
}

// ---------- the other screens ----------

function openLesson(l) {
  lesson = l;
  waiting = null;
  show("lesson");
  scrollTo(0, 0);
}

const lessonButton = (l) =>
  h(
    "button",
    { type: "button", dir: "auto", onclick: () => openLesson(l) },
    l.title,
    l.ideas.length > 0 && h("span", {}, l.ideas.length === 1 ? "1 idea" : `${l.ideas.length} ideas`),
  );

const courseView = (c) =>
  h(
    "details",
    { className: "course", open: true },
    h("summary", { dir: "auto" }, c.name, " ", h("span", {}, c.count === 1 ? "1 lesson" : `${c.count} lessons`)),
    c.groups.map((g) => h("div", { className: "group" }, g.name && h("h3", { dir: "auto" }, g.name), g.lessons.map(lessonButton))),
  );

async function coursesView() {
  const lessons = await store.allLessons();
  if (!lessons.length) {
    return [h("section", {}, h("h1", {}, "No lessons yet"), h("p", {}, "The lessons you take notes from are sorted here by course, then by group."))];
  }
  const tree = h("div", { className: "stack" });
  const draw = (query) => {
    const found = lessons.filter((l) => JSON.stringify([l.title, l.course, l.group, l.myNotes, l.notes]).toLowerCase().includes(query));
    tree.replaceChildren(...courseTree(found).map(courseView), ...(found.length ? [] : [h("p", {}, "Nothing found. Try another word.")]));
  };
  draw("");
  const search = h("input", {
    type: "search",
    placeholder: "Search in all your notes",
    "aria-label": "Search in all your notes",
    oninput: (e) => draw(e.target.value.trim().toLowerCase()),
  });
  return [search, tree];
}

async function ideasView() {
  const lessons = (await store.allLessons()).filter((l) => l.ideas.length);
  if (!lessons.length) {
    return [h("section", {}, h("h1", {}, "No ideas yet"), h("p", {}, "Open a lesson's notes and press “Find my way to tell it”."))];
  }
  const everything = () => lessons.map((l) => `## ${l.title}\n\n${l.ideas.map(ideaMarkdown).join("\n\n")}`).join("\n\n");
  return [
    button("Copy all ideas", copy(everything)),
    ...lessons.map((l) => h("section", {}, h("div", {}, path(l), h("h2", { dir: "auto" }, l.title)), l.ideas.map((i) => ideaView(i, l)))),
  ];
}

async function settingsView() {
  const settings = await store.getSettings();
  const choose = (name, options) => h("select", { name }, options.map(([value, text]) => h("option", { value, selected: settings[name] === value }, text)));
  const save = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    await store.saveSettings({ ...data, key: data.key.trim() });
    say("Saved.");
  };
  const restore = async (e) => {
    const added = await store.restore(await e.target.files[0].text());
    say(added === 1 ? "1 lesson added." : `${added} lessons added.`);
  };
  return [
    h(
      "form",
      { className: "stack", onsubmit: safely(save) },
      h("label", {}, "DeepSeek key", h("input", { name: "key", type: "password", value: settings.key, autocomplete: "off", spellcheck: false })),
      h(
        "p",
        { className: "quiet" },
        "Saved only in this browser. When you press the button, the lesson's text goes to DeepSeek and nowhere else. ",
        h("a", { href: "https://platform.deepseek.com/api_keys", target: "_blank", rel: "noreferrer" }, "Get a key"),
      ),
      h("label", {}, "AI model", choose("model", [["deepseek-flash", "Flash: fast and cheap"], ["deepseek-v4-pro", "Pro: costs more"]])),
      h("label", {}, "Write my notes in", choose("lang", [["English", "English"], ["French", "French"], ["Arabic", "Arabic"], ["same", "The lesson's language"]])),
      h("label", {}, "How I sound, and who I talk to", h("textarea", { name: "voice", dir: "auto", rows: 8, value: settings.voice })),
      h("button", { className: "main" }, "Save"),
    ),
    h(
      "section",
      {},
      h("h2", {}, "Backup"),
      h("p", {}, "Removing the extension deletes your notes. Save a copy from time to time. Your key isn't in it."),
      button(
        "Save a backup",
        safely(async () => download(`lessonbook-${new Date().toISOString().slice(0, 10)}.json`, await store.backup(), "application/json")),
      ),
      h("label", {}, "Restore a backup", h("input", { type: "file", accept: ".json", onchange: safely(restore) })),
    ),
  ];
}

// ---------- moving between screens ----------

const VIEWS = { lesson: lessonView, courses: coursesView, ideas: ideasView, settings: settingsView };
const tabs = document.querySelectorAll("nav button");
let shown = "lesson";

async function show(name = shown) {
  shown = name;
  for (const t of tabs) t.setAttribute("aria-current", t.dataset.view === name ? "page" : "false");
  const content = await VIEWS[name]();
  if (shown === name) view.replaceChildren(...content.filter(Boolean));
}

for (const t of tabs) {
  t.addEventListener("click", () => {
    if (!running) say("");
    show(t.dataset.view);
    scrollTo(0, 0);
  });
}

// if the open page already has notes, show them
const tab = await activeTab();
if (tab?.url?.startsWith("http")) lesson = (await store.getLesson(store.lessonId(tab.url))) ?? null;
show("lesson");
