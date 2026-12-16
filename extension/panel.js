import { arabicHint, groqEngine, localEngine, pageWords } from "./lib/engines.js";
import { sendLessons } from "./lib/folder.js";
import { listen } from "./lib/listen.js";
import { ideaMarkdown, lessonMarkdown } from "./lib/markdown.js";
import { findIdeas, takeNotes } from "./lib/notes.js";
import { courseTree, placeLesson } from "./lib/place.js";
import { readFrame, seekVideo } from "./lib/read-page.js";
import { mergeCues } from "./lib/sound.js";
import * as store from "./lib/store.js";
import { clock, isPartial, parseClock, parseTranscript, transcriptText } from "./lib/transcript.js";

const view = document.querySelector("#view");
const status = document.querySelector("#status");
let lesson = null; // the lesson on screen
let waiting = null; // a page that was read, but needs an answer before its notes are made
let running = null; // AbortController while the AI works, or while Lessonbook listens
let programs = []; // what you are following, read again every time a screen is drawn
let listening = null; // the listening screen, while a video is being heard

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
const programOf = (l) => programs.find((p) => p.id === l.program);
const path = (l) => h("p", { className: "quiet", dir: "auto" }, [programOf(l)?.name, l.course, l.group].filter(Boolean).join(" › "));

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
  const withVideo = frames.filter((f) => f.result.hasVideo).sort((a, b) => b.result.duration - a.result.duration)[0];
  const alreadyRead = new Set(inside.map((f) => new URL(f.url).origin));
  return {
    ...top,
    tabId: tab.id,
    videoFrame: withVideo?.frameId ?? null,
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
  // a course is only asked about once
  const lessons = await store.allLessons();
  const id = store.lessonId(page.url);
  const { courseId } = placeLesson(page);
  const known = lessons.find((l) => l.id === id) ?? lessons.find((l) => courseId && l.courseId === courseId);
  if (settings.programs.some((p) => p.id === known?.program)) return proceed({ ...page, program: known.program });
  const guess = lessons.find((l) => new URL(l.url).hostname === new URL(page.url).hostname)?.program;
  waiting = { page, why: "program", guess };
  say("");
  await show("lesson");
});

/** The program is known: write the notes, or ask about the video first. */
const proceed = safely(async (page) => {
  const settings = await store.getSettings();
  const heard = await store.getHeard(store.lessonId(page.url));
  if (!page.cues.length && heard.complete && heard.spoken) return write({ ...page, cues: heard.cues, heard: true, complete: true });
  if (!page.cues.length && (page.hasVideo || page.players.length)) waiting = { page, why: "captions", heard, settings };
  else if (isPartial(page.cues, page.duration)) waiting = { page, why: "part" };
  else return write(page);
  say("");
  await show("lesson");
});

/** How far we got in the video, when it isn't all of it: "17:40 of 38:12". */
function reachedOnly({ cues, duration, heard, complete }) {
  const last = cues.findLast((c) => c.t !== null);
  const cut = heard ? !complete : isPartial(cues, duration);
  return cut && last ? `${clock(last.t)}${duration ? ` of ${clock(duration)}` : ""}` : "";
}

/** Gives the finished lessons to the folder on this computer. Silent when no program is there to take them. */
const toFolder = safely(async (asked = false) => {
  const folder = await sendLessons();
  if (folder) say(`Saved in your folder: ${folder}`);
  else if (asked) say(folder === null ? "Nothing on this computer is taking lessons right now. Start Lesson Flow, then try again. Or use Download." : "Your folder already has the newest version.", folder === null ? "bad" : "");
});

const write = safely(async (page) => {
  if (!page.cues.length && page.text.length < 200) throw new Error("There's almost no text on this page, and no captions. Open a lesson, or paste its transcript.");
  waiting = null;
  running = new AbortController();
  await show("lesson");
  try {
    const place = placeLesson(page);
    const settings = await store.getSettings();
    const program = settings.programs.find((p) => p.id === page.program);
    const id = store.lessonId(page.url);
    const before = await store.getLesson(id);
    let ideas = null;
    const notes = await takeNotes({
      ...page,
      program,
      title: place.title,
      settings,
      signal: running.signal,
      onStep: (step) => say(`${step}. Keep this panel open.`, "busy"),
      onConcepts: (concepts) => {
        const soFar = { title: place.title, notes: { concepts }, myNotes: before?.myNotes ?? "", ideas: before?.ideas ?? [] };
        if (program?.content) ideas = findIdeas({ lesson: soFar, program, settings, signal: running.signal }).catch((problem) => ({ problem }));
      },
    });
    const sameCourse = (await store.allLessons()).find((l) => place.courseId && l.courseId === place.courseId);
    lesson = {
      ...place,
      id,
      url: page.url,
      title: before?.title || place.title,
      program: page.program ?? "",
      course: before?.course || sameCourse?.course || place.course,
      group: before?.group || place.group,
      savedAt: new Date().toISOString(),
      from: [page.cues.length && "the video's words", page.text && "the page's text"].filter(Boolean).join(" and "),
      notes,
      heard: Boolean(page.heard),
      until: reachedOnly(page),
      cues: page.cues,
      text: page.text,
      myNotes: before?.myNotes ?? "", // taking notes again never erases what you wrote
      ideas: before?.ideas ?? [],
      worth: before?.worth ?? "",
      sent: false,
    };
    await store.saveLesson(lesson);
    await refresh();
    if (ideas) say("The notes are ready. Looking for content ideas, keep this panel open.", "busy");
    const { ideas: fresh, worth, problem } = (await ideas) ?? {};
    if (fresh) await store.saveLesson(Object.assign(lesson, { ideas: [...fresh, ...lesson.ideas], worth }));
    say("");
    await toFolder(); // the rest is worth keeping, even without ideas
    if (problem) throw problem;
  } finally {
    running = null;
    await refresh();
  }
});

/** Listens to the video in its tab, then writes the notes. */
const hearVideo = safely(async (page, options) => {
  const id = store.lessonId(page.url);
  const settings = { ...(await store.getSettings()), ...options };
  await store.saveSettings(settings);
  const online = usesGroq(options.spoken, settings);
  const before = await store.getHeard(id);
  let cues = before.spoken === options.spoken ? before.cues : []; // words heard in the wrong language are no use
  waiting = null;
  running = new AbortController();
  listening = listeningView(options);
  await show("lesson");
  say("");
  let saving = Promise.resolve();
  const keep = (complete) => {
    const heard = { cues, complete, spoken: options.spoken };
    saving = saving.then(() => store.saveHeard(id, heard));
    return saving;
  };
  let result;
  const awake = await navigator.wakeLock?.request("screen").catch(() => null); // a sleeping laptop hears nothing
  try {
    result = await listen({
      tabId: page.tabId,
      frameId: page.videoFrame,
      from: cues.at(-1)?.t ?? 0,
      speed: Number(options.speed),
      engine: online
        ? groqEngine({ key: settings.groqKey, language: options.spoken, hint: options.spoken === "ar" ? arabicHint(pageWords(placeLesson(page).title, page.text)) : "" })
        : localEngine({ language: options.spoken, onLoading: (p) => listening?.update({ ...p, step: "loading" }) }),
      audible: options.audible,
      signal: running.signal,
      sameLesson: async () => {
        const url = (await inject(page.tabId, () => location.href).catch(() => [])).find((f) => f.frameId === 0)?.result;
        return Boolean(url) && store.lessonId(url) === id;
      },
      onCues: (fresh) => {
        cues = mergeCues(cues, fresh);
        listening?.heard(cues);
        keep(false).catch(console.error);
      },
      onState: (state) => listening?.update(state),
    });
    await keep(result.complete);
  } finally {
    awake?.release();
    running = null;
    listening = null;
    await show("lesson");
  }
  if (!cues.length) throw new Error("I didn't hear anyone speak. Check that the video has sound, then try again.");
  const { complete, why } = result;
  if (!complete && why !== "you") {
    waiting = { page, why: "captions", heard: { cues, complete, spoken: options.spoken }, settings };
    await show("lesson");
    const reason = why === "sound" ? "Chrome stopped giving me the sound" : "the lesson's page was closed or changed";
    return say(`I only reached ${clock(result.t)}${result.duration ? ` of ${clock(result.duration)}` : ""}, because ${reason}. What I heard is saved. Open the lesson, click the Lessonbook icon, and continue.`, "bad");
  }
  await write({ ...page, cues, heard: true, complete });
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

const SPEEDS = [["1", "x1"], ["1.5", "x1.5"], ["2", "x2"]];
const LANGUAGES = [["ar", "Arabic + English"], ["en", "English"], ["fr", "French"]];
const picker = (options, value, props = {}) => h("select", props, options.map(([v, text]) => h("option", { value: v, selected: v === String(value) }, text)));
/** English is easy enough for any computer. For the rest, Groq is better, if you chose to add a key. */
const usesGroq = (spoken, settings) => spoken !== "en" && Boolean(settings.groqKey);
const minutes = (seconds) => `${Math.max(1, Math.round(seconds / 60))} min`;

function listenForm(page, heard, settings) {
  const speed = picker(SPEEDS, settings.speed);
  const spoken = picker(LANGUAGES, settings.spoken);
  const audible = h("input", { type: "checkbox", checked: settings.audible });
  const left = h("p", { className: "quiet" });
  const where = h("p", { className: "quiet" });
  const go = button("", () => hearVideo(page, { speed: speed.value, spoken: spoken.value, audible: audible.checked }), "main");
  const count = () => {
    const from = heard.spoken === spoken.value ? (heard.cues.at(-1)?.t ?? 0) : 0;
    go.textContent = from ? `Continue listening from ${clock(from)}` : "Listen to the video";
    where.textContent = usesGroq(spoken.value, settings)
      ? "The sound is sent to Groq, because you added its key in Settings. A faster speed uses less of its free limit."
      : `It happens on your computer, and the sound isn't sent anywhere. The first time, it downloads a speech tool of about ${spoken.value === "en" ? "80" : "570"} MB.${spoken.value === "en" ? "" : " x1 or x1.5 gives better notes than x2."}`;
    left.textContent = page.duration ? `About ${minutes((page.duration - from) / Number(speed.value))} at this speed.` : "";
  };
  speed.addEventListener("change", count);
  spoken.addEventListener("change", count);
  count();
  return h(
    "div",
    { className: "stack" },
    h("p", {}, "I can play it, listen, and write down what the teacher says."),
    h("div", { className: "pair" }, h("label", {}, "Video speed", speed), h("label", {}, "They speak", spoken)),
    h("label", { className: "check" }, audible, "Let me hear it too"),
    left,
    go,
    where,
  );
}

/** The screen while it listens. It's updated in place, twice a second. */
function listeningView(options) {
  const title = h("h2", {}, "Getting the speech tool ready");
  const bar = h("progress", { max: 1, value: 0, "aria-label": "Progress" });
  const line = h("p", { className: "quiet" });
  const words = h("p", { className: "prose taught", dir: "auto", hidden: true });
  let controls = null;
  const speed = picker(SPEEDS, options.speed, { onchange: () => controls?.setSpeed(Number(speed.value)) });
  const audible = h("input", { type: "checkbox", checked: options.audible, onchange: () => controls?.hear(audible.checked) });
  const done = button("Stop here and write my notes", () => controls?.finish(), "main", { disabled: true });
  const settings = h("div", { className: "stack", hidden: true }, h("label", {}, "Video speed", speed), h("label", { className: "check" }, audible, "Let me hear it too"));
  const element = h(
    "section",
    {},
    title,
    bar,
    line,
    words,
    settings,
    h("div", { className: "row" }, done, button("Cancel", () => running?.abort())),
    h("p", { className: "quiet" }, "Keep this panel and the lesson's tab open. You can use other tabs. What I hear is saved as we go."),
  );
  return {
    element,
    heard: (cues) => {
      words.hidden = false;
      words.textContent = cues.slice(-2).map((c) => c.text).join(" ");
      done.disabled = false;
    },
    update: (s) => {
      if (s.step === "loading") {
        bar.value = s.loaded / s.total;
        line.textContent = `${Math.round(s.loaded / 1e6)} of ${Math.round(s.total / 1e6)} MB. Only the first time.`;
      } else if (s.step === "listening") {
        controls = s;
        settings.hidden = false;
        title.textContent = s.paused ? "Press play on the video" : "Listening";
        bar.value = s.duration ? s.t / s.duration : 0;
        line.textContent = `${clock(s.t)}${s.duration ? ` of ${clock(s.duration)}` : ""} at x${s.speed}`;
      } else {
        settings.hidden = true;
        done.disabled = true;
        title.textContent = "Writing down the last words";
        bar.removeAttribute("value");
        line.textContent = s.waiting === 1 ? "1 piece left" : `${s.waiting} pieces left`;
      }
    },
  };
}

/** The fields of a program. `read` gives back what you typed. */
function programFields(p = { name: "", about: "", content: true }) {
  const name = h("input", { value: p.name, dir: "auto", placeholder: "Guitar from zero" });
  const about = h("input", { value: p.about, dir: "auto", placeholder: "learning guitar, for fun" });
  const content = h("input", { type: "checkbox", checked: p.content });
  return {
    element: h(
      "div",
      { className: "stack" },
      h("label", {}, "Name", name),
      h("label", {}, "What you learn in it", about),
      h("label", { className: "check" }, content, "Find content ideas in its lessons"),
    ),
    read: () => ({ ...p, name: name.value, about: about.value, content: content.checked }),
  };
}

function programQuestion({ page, guess }) {
  const place = placeLesson(page);
  const fresh = programFields();
  const choice = picker([...programs.map((p) => [p.id, p.name]), ["", "A new program"]], guess || programs[0]?.id || "", { onchange: () => (fresh.element.hidden = Boolean(choice.value)) });
  fresh.element.hidden = Boolean(choice.value);
  const next = safely(async () => {
    const program = choice.value || (await store.saveProgram(fresh.read())).id;
    await proceed({ ...page, program });
  });
  return h(
    "section",
    {},
    h("h2", {}, programs.length ? "Which program is this lesson from?" : "What are you learning here?"),
    path(place),
    h("p", {}, place.courseId ? "I'll remember it for this whole course." : "A program is anything you follow: an accelerator, a course, a YouTube channel."),
    programs.length > 0 && h("label", {}, "Program", choice),
    fresh.element,
    button("Continue", next, "main"),
  );
}

/** Before spending anything: what's missing, and the ways to fix it. */
function questionView({ page, why, heard, settings }) {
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
    h("h2", {}, noCaptions ? "This video has no captions" : "I only have part of the video"),
    h(
      "p",
      {},
      noCaptions
        ? "Without its words, I can't know how the teacher explained things out loud."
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
    noCaptions && page.videoFrame !== null && listenForm(page, heard, settings),
    heard?.spoken && heard.cues.length > 0 && button("Write notes from what I already heard", () => write({ ...page, cues: heard.cues, heard: true })),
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
    await store.saveLesson(Object.assign(owner, { sent: false }));
    await show();
  };
  return h(
    "article",
    { className: "concept" },
    h("h3", { dir: "auto" }, idea.topic),
    h("p", { className: "quiet", dir: "auto" }, [idea.format, idea.series && `${idea.series}${idea.part && `, part ${idea.part}`}`].filter(Boolean).join(" · ")),
    line("Hook", idea.hook),
    line("Their way", idea.theirWay),
    h("div", { className: "taught" }, line("My way", idea.myWay)),
    line("Why it matters", idea.why),
    idea.beats.length > 0 && h("ol", { dir: "auto" }, idea.beats.map((b) => h("li", {}, b))),
    line("Check first", idea.check),
    h("div", { className: "row" }, button("Copy", copy(() => ideaMarkdown(idea))), button("Remove", safely(remove), "plain danger")),
  );
}

async function addIdeas(target, signal) {
  const settings = await store.getSettings();
  const { ideas, worth } = await findIdeas({ lesson: target, program: settings.programs.find((p) => p.id === target.program), settings, signal });
  await store.saveLesson(Object.assign(target, { ideas: [...ideas, ...target.ideas], worth, sent: false }));
}

const moreIdeas = safely(async () => {
  const target = lesson;
  running = new AbortController();
  await show("lesson");
  say("Looking for your own way to tell it. Keep this panel open.", "busy");
  try {
    await addIdeas(target, running.signal);
    say("");
    await toFolder();
  } finally {
    running = null;
    await refresh();
  }
});

const field = (label, value, save) => h("label", {}, label, h("input", { value, dir: "auto", onchange: safely((e) => save(e.target.value.trim())) }));
const part = (title, show, ...content) => show && h("section", {}, h("h2", {}, title), ...content);
const points = (list) => h("ul", { dir: "auto" }, list.map((x) => h("li", {}, x)));
const pair = (strong, rest) => [h("strong", {}, strong), rest ? ` ${rest}` : ""];

/** The long parts stay closed until you want them, and stay open while you work on the lesson. */
const opened = new Set();
const fold = (title, hint, ...content) =>
  h(
    "details",
    { className: "fold", open: opened.has(title), ontoggle: (e) => opened[e.target.open ? "add" : "delete"](title) },
    h("summary", {}, title, h("span", {}, hint)),
    h("div", { className: "inside" }, ...content),
  );

function lessonView() {
  if (listening) return [listening.element];
  if (waiting) return [waiting.why === "program" ? programQuestion(waiting) : questionView(waiting)];
  const take = running ? button("Stop", () => running?.abort()) : button("Take notes from this page", start, "main");
  if (!lesson) {
    return [
      h(
        "section",
        {},
        h("h1", {}, "What did this lesson teach you?"),
        h("p", {}, "Open a lesson, then press the button. You get a short summary, every concept in full, study notes, the transcript, and your own ways to tell it."),
        take,
      ),
    ];
  }

  const shownLesson = lesson;
  const { notes } = shownLesson;
  const { summary, study } = notes;
  const save = (changes) => store.saveLesson(Object.assign(shownLesson, changes, { sent: false }));
  const rename = (key) => async (value) => {
    if (value || key === "group") await save({ [key]: value });
    if ((key === "course" || key === "program") && value) await store.changeCourse(shownLesson, { [key]: value });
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
        h("summary", {}, "Change the program, course or title"),
        h(
          "div",
          { className: "stack" },
          h("label", {}, "Program", picker([...(programOf(shownLesson) ? [] : [["", "None yet"]]), ...programs.map((p) => [p.id, p.name])], shownLesson.program, { onchange: safely((e) => rename("program")(e.target.value)) })),
          field("Course", shownLesson.course, rename("course")),
          field("Group", shownLesson.group, rename("group")),
          field("Lesson", shownLesson.title, rename("title")),
        ),
      ),
    ),
    shownLesson.until && h("p", { className: "taught" }, `Only part of the video: ${shownLesson.until}. Press “Take notes from this page” on the lesson to continue.`),
    summary.oneLine
      ? h(
          "section",
          {},
          h("h2", {}, "Summary"),
          h("p", { className: "one", dir: "auto" }, summary.oneLine),
          summary.why && prose(summary.why),
          h("ol", { dir: "auto" }, summary.points.map((p) => h("li", {}, pair(`${p.point}.`, p.detail)))),
          summary.example && h("div", { className: "taught" }, h("span", { className: "label" }, "For example"), prose(summary.example)),
          summary.now.length > 0 && h("div", {}, h("span", { className: "label" }, "Do this now"), points(summary.now)),
        )
      : h("p", { className: "taught" }, "These notes are from an older version. Take notes from this page again to get the summary, the study notes and the transcript."),
    fold(
      "Full explanation",
      notes.concepts.length === 1 ? "1 idea" : `${notes.concepts.length} ideas`,
      part("The big picture", notes.bigPicture, prose(notes.bigPicture)),
      part("The concepts", true, ...notes.concepts.map(conceptView)),
      part("How this person teaches", notes.teacher, prose(notes.teacher)),
      part("Words", notes.terms.length, h("dl", { dir: "auto" }, notes.terms.map((t) => h("div", {}, h("dt", {}, t.term), h("dd", {}, t.meaning))))),
      part("Code and formulas", notes.code.length, ...notes.code.map((c) => h("div", { className: "stack" }, h("pre", { tabIndex: 0 }, c.snippet), prose(c.meaning)))),
    ),
    fold(
      "Study notes",
      "and questions",
      part("Important", study.important.length, points(study.important.map((x) => h("span", {}, pair(x.note, x.why))))),
      part("Easy to mix up", study.mixUps.length, ...study.mixUps.map((x) => h("div", {}, h("p", { className: "quiet", dir: "auto" }, `People think: ${x.wrong}`), prose(`In fact: ${x.right}`)))),
      part("Remember", notes.remember.length, points(notes.remember)),
      part("What the lesson leaves out", study.missing.length, points(study.missing.map((x) => h("span", {}, pair(x.topic, x.why))))),
      part("Practice", study.practice.length, points(study.practice)),
      part("Test me", notes.questions.length, ...notes.questions.map((q) => h("details", {}, h("summary", { dir: "auto" }, q.q), prose(q.a)))),
      part("Could interest other people", study.content.length, points(study.content.map((x) => h("span", {}, pair(x.note, x.use))))),
    ),
    (programOf(shownLesson)?.content || shownLesson.ideas.length > 0) && fold(
      "Content ideas",
      shownLesson.ideas.length ? String(shownLesson.ideas.length) : "",
      shownLesson.worth && prose(shownLesson.worth),
      ...shownLesson.ideas.map((i) => ideaView(i, shownLesson)),
      button("Find more ideas", moreIdeas, "main", { disabled: Boolean(running) }),
    ),
    (shownLesson.cues.length > 0 || shownLesson.text) &&
      fold(
        "Transcript",
        "word for word",
        part("What they say in the video", shownLesson.cues.length, prose(transcriptText(shownLesson.cues))),
        part("What is written on the page", shownLesson.text, prose(shownLesson.text)),
      ),
    part(
      "What I think",
      true,
      h("textarea", {
        "aria-label": "My notes",
        dir: "auto",
        value: shownLesson.myNotes,
        placeholder: "What surprised you? What does it remind you of? This also feeds your ideas.",
        oninput: safely((e) => save({ myNotes: e.target.value })),
      }),
    ),
    h(
      "div",
      { className: "row" },
      button("Save in my folder", () => toFolder(true)),
      button("Copy everything", copy(() => lessonMarkdown(shownLesson))),
      button("Download", () => download(`${shownLesson.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)}.md`, lessonMarkdown(shownLesson), "text/markdown")),
      shownLesson.heard &&
        button(
          "Listen again",
          safely(async () => {
            await store.saveHeard(shownLesson.id, { cues: [], complete: false, spoken: "" });
            await start();
          }),
          "plain",
          { disabled: Boolean(running) },
        ),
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
    return [h("section", {}, h("h1", {}, "No lessons yet"), h("p", {}, "The lessons you take notes from are sorted here by program, then by course."))];
  }
  const tree = h("div", { className: "stack" });
  const draw = (query) => {
    const found = lessons.filter((l) => JSON.stringify([l.title, l.course, l.group, l.myNotes, l.notes]).toLowerCase().includes(query));
    const groups = [...programs, { id: "", name: "No program yet" }].map((p) => [p, found.filter((l) => (programOf(l)?.id ?? "") === p.id)]).filter(([, list]) => list.length);
    tree.replaceChildren(
      ...groups.map(([p, list]) => h("section", { className: "program" }, h("div", {}, h("h2", { dir: "auto" }, p.name), p.about && h("p", { className: "quiet", dir: "auto" }, p.about)), ...courseTree(list).map(courseView))),
      ...(found.length ? [] : [h("p", {}, "Nothing found. Try another word.")]),
    );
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
    return [h("section", {}, h("h1", {}, "No ideas yet"), h("p", {}, "They come with a lesson's notes, when there is something in it worth posting."))];
  }
  const everything = () => lessons.map((l) => `## ${l.title}\n\n${l.ideas.map(ideaMarkdown).join("\n\n")}`).join("\n\n");
  return [
    button("Copy all ideas", copy(everything)),
    ...lessons.map((l) => h("section", {}, h("div", {}, path(l), h("h2", { dir: "auto" }, l.title)), l.ideas.map((i) => ideaView(i, l)))),
  ];
}

/** One program in the settings: open it to change it. */
function programEditor(p, count) {
  const fields = programFields(p);
  const save = safely(async () => {
    await store.saveProgram(fields.read());
    await show();
    say("Saved.");
    await toFolder();
  });
  const remove = safely(async () => {
    await store.deleteProgram(p.id);
    await show();
  });
  return h(
    "details",
    {},
    h("summary", { dir: "auto" }, p ? p.name : "Add a program"),
    h(
      "div",
      { className: "stack" },
      fields.element,
      h("div", { className: "row" }, button(p ? "Save this program" : "Add it", save, "main"), p && !count && button("Remove", remove, "plain danger")),
      p && count > 0 && h("p", { className: "quiet" }, count === 1 ? "It has 1 lesson." : `It has ${count} lessons.`),
    ),
  );
}

async function settingsView() {
  const settings = await store.getSettings();
  const lessons = await store.allLessons();
  const wipe = async () => {
    if (!confirm("Delete every lesson, transcript and idea from this browser? Your keys, programs and settings stay. Files in your own folder stay too.")) return;
    await store.deleteAllLessons();
    lesson = null;
    waiting = null;
    await show();
    say("Every lesson is deleted.");
  };
  const choose = (name, options) => h("select", { name }, options.map(([value, text]) => h("option", { value, selected: settings[name] === value }, text)));
  const save = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    await store.saveSettings({ ...(await store.getSettings()), ...data, key: data.key.trim(), groqKey: data.groqKey.trim() });
    say("Saved.");
  };
  const restore = async (e) => {
    const added = await store.restore(await e.target.files[0].text());
    say(added === 1 ? "1 lesson added." : `${added} lessons added.`);
  };
  return [
    h(
      "section",
      {},
      h("h2", {}, "My programs"),
      h("p", {}, "Anything you follow: an accelerator, a course, a YouTube channel. Each one keeps its own lessons."),
      settings.programs.map((p) => programEditor(p, lessons.filter((l) => l.program === p.id).length)),
      programEditor(),
    ),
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
      h("label", {}, "Groq key (optional)", h("input", { name: "groqKey", type: "password", value: settings.groqKey, autocomplete: "off", spellcheck: false })),
      h(
        "p",
        { className: "quiet" },
        "Lessonbook understands Arabic on your computer. With a Groq key it's faster and makes fewer mistakes, but the sound of those videos is sent to Groq. ",
        h("a", { href: "https://console.groq.com/keys", target: "_blank", rel: "noreferrer" }, "Get a key"),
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
    h(
      "section",
      {},
      h("h2", {}, "Start fresh"),
      h("p", {}, lessons.length === 1 ? "You have 1 lesson saved here." : `You have ${lessons.length} lessons saved here.`),
      button("Delete all lessons", safely(wipe), "plain danger", { disabled: Boolean(running) }),
    ),
  ];
}

// ---------- moving between screens ----------

const VIEWS = { lesson: lessonView, courses: coursesView, ideas: ideasView, settings: settingsView };
const tabs = document.querySelectorAll("nav button");
let shown = "lesson";

async function show(name = shown) {
  shown = name;
  programs = (await store.getSettings()).programs;
  for (const t of tabs) t.setAttribute("aria-current", t.dataset.view === name ? "page" : "false");
  const content = await VIEWS[name]();
  if (shown === name) view.replaceChildren(...content.filter(Boolean));
}

/** Something finished while you may be on another screen: don't pull you away from it, and don't touch a form. */
const refresh = () => shown !== "settings" && show();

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
toFolder(); // lessons that were finished while the folder program was closed
