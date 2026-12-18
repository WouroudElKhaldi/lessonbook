import { call } from "./lib/background-call.js";
import { BOOK, bookHas, fillBook } from "./lib/book.js";
import { h } from "./lib/dom.js";
import { engineFor, GROQ_DAY, GROQ_HOUR, groqUsage, usesGroq } from "./lib/engines.js";
import { FILE_HOST, fileAddress, fileTitle, isFileLesson, keepFile } from "./lib/file.js";
import { sendLessons } from "./lib/folder.js";
import { courseMarkdown, ideaMarkdown, lessonMarkdown } from "./lib/markdown.js";
import { askLesson, needsRepair } from "./lib/notes.js";
import { courseTree, placeLesson } from "./lib/place.js";
import { readFrame, readMenu, seekVideo } from "./lib/read-page.js";
import * as store from "./lib/store.js";
import { clock, isPartial, parseClock, parseTranscript, transcriptText, writtenBy } from "./lib/transcript.js";

const view = document.querySelector("#view");
const status = document.querySelector("#status");
let lesson = null; // the lesson on screen
let waiting = null; // a page that was read, but needs an answer before its notes are made
let job = null; // what the hidden page is doing now, if anything (worker.js)
let programs = []; // what you are following, read again every time a screen is drawn
let listening = null; // the listening screen, while a video is being heard
let reading = false; // you opened another lesson while it works

// ---------- small helpers ----------

const prose = (text) => h("p", { className: "prose", dir: "auto" }, text);
const button = (text, onclick, kind = "plain", props = {}) => h("button", { type: "button", className: kind, onclick, ...props }, text);
const programOf = (l) => programs.find((p) => p.id === l.program);
const path = (l) => h("p", { className: "quiet", dir: "auto" }, [programOf(l)?.name, l.course, l.group].filter(Boolean).join(" › "));

/** `action` is [button text, what it does], for a problem with one clear way out. */
function say(text, kind = "", action = null) {
  status.textContent = text;
  status.className = kind;
  status.hidden = !text;
  if (action) status.append(" ", button(action[0], action[1], "main"));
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

/** Your book is a website on this computer (../book), so it has to be open. */
const openBook = (page = "") =>
  safely(async () => {
    if (!(await bookHas())) throw new Error("Your book is closed. Double-click OPEN-MY-BOOK in the lessonbook folder, then try again.");
    await fillBook();
    await chrome.tabs.create({ url: `${BOOK}/${page}` });
  });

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

async function menuOf(tabId) {
  const [top] = await chrome.scripting.executeScript({ target: { tabId }, func: readMenu });
  return top.result;
}

async function readLesson() {
  const tab = await activeTab();
  const frames = (await inject(tab.id, readFrame)).filter((f) => f.result);
  const top = frames.find((f) => f.frameId === 0)?.result;
  if (!top) throw new Error("This page didn't answer. Reload it and try again.");
  const inside = frames.filter((f) => f.frameId !== 0).map((f) => f.result);
  const menu = await menuOf(tab.id);

  // the captions with the most words win, whether they were in the video or written on the page
  const size = (cues) => cues.reduce((n, c) => n + c.text.length, 0);
  const cues = [top, ...inside].flatMap((f) => [f.cues, parseTranscript(f.transcript)]).sort((a, b) => size(b) - size(a))[0];
  const withVideo = frames.filter((f) => f.result.hasVideo).sort((a, b) => b.result.duration - a.result.duration)[0];
  const alreadyRead = new Set(inside.map((f) => new URL(f.url).origin));
  return {
    ...top,
    ...menu,
    tabId: tab.id,
    videoFrame: withVideo?.frameId ?? null,
    text: [top.text, ...inside.filter((f) => !f.hasVideo && f.text.length > 300).map((f) => f.text)].join("\n\n").trim(),
    cues,
    duration: Math.max(...[top, ...inside].map((f) => f.duration)),
    hasVideo: [top, ...inside].some((f) => f.hasVideo),
    players: [...new Set(top.players)].filter((p) => !alreadyRead.has(p)),
  };
}

/** True when the DeepSeek key can be used. If not, Settings opens, to add it or to unlock it. */
async function keyReady() {
  const settings = await store.getSettings();
  if (settings.key) return true;
  await show("settings");
  say(settings.locked ? "Your keys are locked. Type your passphrase here." : "First, add your DeepSeek key here.");
  return false;
}

const start = safely(async () => {
  if (!(await keyReady())) return;
  say("Reading the page", "busy");
  await placed(await readLesson());
});

/** A recording on your computer: it's kept in the extension until its words are written down. */
const fromFile = safely(async (file) => {
  if (!file || !(await keyReady())) return;
  if (!/^(audio|video)\//.test(file.type)) throw new Error("Choose a sound or video file: .mp3, .m4a, .mp4, .webm or .wav.");
  say("Opening the file", "busy");
  const url = fileAddress(file);
  await keepFile(url, file);
  const duration = await new Promise((done) => {
    const media = h("video", { preload: "metadata", src: URL.createObjectURL(file) });
    const end = () => {
      URL.revokeObjectURL(media.src);
      done(Number.isFinite(media.duration) ? media.duration : 0);
    };
    media.onloadedmetadata = end;
    media.onerror = end;
    setTimeout(end, 5000);
  });
  await placed({ url, site: FILE_HOST, channel: "My recordings", title: fileTitle(file.name), names: [], modules: [], text: "", cues: [], duration, hasVideo: true, players: [], tabId: null, videoFrame: null, file: true });
});

/** The page is read: find its program, then go on. A course is only asked about once. */
async function placed(page) {
  const settings = await store.getSettings();
  const lessons = await store.allLessons();
  const id = store.lessonId(page.url);
  const { courseId } = placeLesson(page);
  const known = lessons.find((l) => l.id === id) ?? lessons.find((l) => courseId && l.courseId === courseId);
  if (settings.programs.some((p) => p.id === known?.program)) return proceed({ ...page, program: known.program });
  const guess = lessons.find((l) => new URL(l.url).hostname === new URL(page.url).hostname)?.program;
  waiting = { page, why: "program", guess };
  say("");
  await show("lesson");
}

/** The program is known: write the notes, or ask about the video first. */
const proceed = safely(async (page) => {
  const settings = await store.getSettings();
  const heard = await store.getHeard(store.lessonId(page.url));
  if (!page.cues.length && heard.complete && heard.spoken) return write({ ...page, cues: heard.cues, heard: true, heardBy: heard.by, complete: true });
  if (page.file) waiting = { page, why: "file", heard, settings };
  else if (!page.cues.length && (page.hasVideo || page.players.length)) waiting = { page, why: "captions", heard, settings };
  else if (isPartial(page.cues, page.duration)) waiting = { page, why: "part" };
  else return write(page);
  say("");
  await show("lesson");
});

/** Gives the finished lessons to the folder on this computer. Silent when no program is there to take them. */
const toFolder = safely(async (asked = false) => {
  await fillBook();
  const folder = await sendLessons();
  if (folder) say(`Saved in your folder: ${folder}`);
  else if (asked) say(folder === null ? "Nothing on this computer is taking lessons right now. Start Lesson Flow, then try again. Or use Download." : "Your folder already has the newest version.", folder === null ? "bad" : "");
});

// ---------- the work, done by the hidden page ----------

const tell = (what, value) => chrome.runtime.sendMessage({ to: "worker", do: what, value });
const stop = () => tell("stop");

/** Hands a job to the hidden page. Once it has started there, this panel may be closed. */
async function work(task, state) {
  waiting = null;
  reading = false;
  follow({ kind: task.kind, step: "writing", words: "", note: "", options: task.options, ...state, starting: true });
  try {
    await call("start", task);
    if (job) follow({ ...job, note: job.note || state.note, starting: false });
  } catch (e) {
    job = null;
    listening = null;
    await show("lesson");
    throw e;
  }
}
const write = safely((page) => work({ kind: "write", page }, { note: "Understanding the lesson" }));
/** `options`: { speed, spoken, audible, engine, quick, file }. What you chose is remembered, the engine for each language. */
const hearVideo = safely(async (page, options) => {
  const settings = await store.getSettings();
  const { speed, spoken, audible, engine } = options;
  await store.saveSettings({ ...settings, ...(options.file ? {} : { speed, audible }), spoken, engines: { ...settings.engines, [spoken]: engine } });
  await work({ kind: "hear", page, options }, { step: "loading" });
});

/** Shows what the hidden page says it's doing. */
function follow(state) {
  const screen = (s) => s && (s.step === "writing" ? "writing" : "listening");
  const changed = screen(job) !== screen(state);
  job = state;
  if (state.step === "writing") {
    listening = null;
    if (state.note) say(state.starting ? state.note : `${state.note}. You can close this panel.`, "busy");
  } else {
    listening ??= listeningView(state.options);
    listening.update(state);
    if (changed) say("");
  }
  if (changed) refresh();
}

/** A lesson was saved by the hidden page: show the new version. */
async function adopt(id) {
  const saved = await store.getLesson(id);
  if (!saved) return;
  if (lesson?.id === id) Object.assign(lesson, saved);
  else if (!reading) lesson = saved;
  await refresh();
}

async function finished() {
  job = null;
  listening = null;
  const outcome = await store.takeOutcome();
  await call("badge", "");
  await refresh();
  if (!outcome) return;
  const { retry } = outcome;
  say(outcome.text, outcome.bad ? "bad" : "", retry && ["Use Groq for this lesson", () => hearVideo(retry.page, retry.options)]);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.to !== "panel") return;
  if (message.state) follow(message.state);
  if (message.saved) safely(adopt)(message.saved);
  if (message.outcome) safely(finished)();
});

const jump = (time) =>
  safely(async () => {
    const seconds = parseClock(time);
    if (isFileLesson(lesson.url)) return say(`This lesson is a recording on your computer. The moment is ${time}.`);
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
const ENGINES = [["groq", "On Groq: faster, fewer mistakes"], ["local", "On my computer: private, free"]];
const LANGUAGES = [["ar", "Arabic + English"], ["en", "English"], ["fr", "French"]];
const picker = (options, value, props = {}) => h("select", props, options.map(([v, text]) => h("option", { value: v, selected: v === String(value) }, text)));
const minutes = (seconds) => `${Math.max(1, Math.round(seconds / 60))} min`;

/** "1 h 5 min", "12 min" */
const span = (seconds) => {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`;
};

/** Where Groq's free limit stands, and whether this lesson fits in it. */
function groqLine(usage, need) {
  if (!usage) return "";
  const room = Math.min(GROQ_HOUR - usage.hour, GROQ_DAY - usage.day);
  const used = `Its free plan takes about ${span(GROQ_HOUR)} of sound an hour and ${span(GROQ_DAY)} a day. You sent ${span(usage.hour)} in the last hour, ${span(usage.day)} today.`;
  if (!need || need <= room) return used;
  return `${used} This one needs about ${span(need)}, so I'll pause when the limit is full and go on by myself.`;
}

function listenForm(page, heard, settings) {
  const engines = { ...settings.engines };
  const speed = picker(SPEEDS, settings.speed);
  const spoken = picker(LANGUAGES, settings.spoken);
  const engine = picker(ENGINES, engineFor(settings.spoken, settings));
  const audible = h("input", { type: "checkbox", checked: settings.audible });
  const left = h("p", { className: "quiet" });
  const where = h("p", { className: "quiet" });
  let usage = null;
  const choices = () => ({ speed: page.file ? "1" : speed.value, spoken: spoken.value, audible: audible.checked, engine: settings.groqKey ? engine.value : "local", file: Boolean(page.file) });
  const go = button("", () => hearVideo(page, choices()), page.file ? "main" : "plain");
  const quick = button("Get the words without playing it", () => hearVideo(page, { ...choices(), quick: true }), "main");
  const count = () => {
    const from = heard.spoken === spoken.value ? (heard.cues.at(-1)?.t ?? 0) : 0;
    const rest = page.duration ? Math.max(0, page.duration - from) : 0;
    if (page.file) go.textContent = from ? `Continue from ${clock(from)}` : "Turn it into words";
    else go.textContent = from ? `Continue listening from ${clock(from)}` : "Listen to the video";
    where.textContent = usesGroq(choices(), settings)
      ? `The sound is sent to Groq.${page.file ? "" : " A faster speed uses less of its free limit."} ${groqLine(usage, rest / Number(choices().speed))}`
      : `It happens on your computer, and the sound isn't sent anywhere. The first time, it downloads a speech tool of about ${spoken.value === "en" ? "80" : "570"} MB.${spoken.value === "en" ? "" : ` Arabic mixed with English often comes out wrong this way: choose x1, or better, ${settings.groqKey ? "choose Groq" : "add a free Groq key in Settings"}.`}`;
    left.textContent = rest && !page.file ? `About ${minutes(rest / Number(speed.value))} at this speed.` : "";
  };
  speed.addEventListener("change", count);
  spoken.addEventListener("change", () => {
    engine.value = engineFor(spoken.value, { engines }); // each language keeps its own choice
    count();
  });
  engine.addEventListener("change", () => {
    engines[spoken.value] = engine.value;
    count();
  });
  count();
  if (settings.groqKey) {
    store
      .groqUses()
      .then((uses) => {
        usage = groqUsage(uses);
        count();
      })
      .catch(() => {});
  }
  return h(
    "div",
    { className: "stack" },
    h("label", {}, "They speak", spoken),
    settings.groqKey ? h("label", {}, "Turn speech into text", engine) : null,
    !page.file && h("p", {}, "The fast way: I read the video's sound directly. It doesn't work on every website."),
    !page.file && quick,
    !page.file && h("p", {}, "Or I can play it, listen, and write down what the teacher says."),
    !page.file && h("label", {}, "Video speed", speed),
    !page.file && h("label", { className: "check" }, audible, "Let me hear it too"),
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
  const speed = picker(SPEEDS, options.speed, { onchange: () => tell("speed", speed.value) });
  const audible = h("input", { type: "checkbox", checked: options.audible, onchange: () => tell("audible", audible.checked) });
  const done = button("Stop here and write my notes", () => tell("finish"), "main", { disabled: true });
  const settings = h("div", { className: "stack", hidden: true }, h("label", {}, "Video speed", speed), h("label", { className: "check" }, audible, "Let me hear it too"));
  const element = h(
    "section",
    {},
    title,
    bar,
    line,
    words,
    settings,
    h("div", { className: "row" }, done, button("Cancel", stop)),
    h("p", { className: "quiet" }, "You can close this panel and use other tabs. Only the lesson's tab must stay open. What I hear is saved as we go."),
  );
  return {
    element,
    update: (s) => {
      words.hidden = !s.words;
      words.textContent = s.words;
      done.disabled = !s.words;
      if (s.step === "loading") {
        if (!s.total) return;
        bar.value = s.loaded / s.total;
        line.textContent = `${Math.round(s.loaded / 1e6)} of ${Math.round(s.total / 1e6)} MB. Only the first time.`;
      } else if (s.step === "reading") {
        title.textContent = "Reading the video's sound";
        bar.value = s.duration ? s.t / s.duration : 0;
        line.textContent = `${clock(s.t)} of ${clock(s.duration)}, without playing it`;
      } else if (s.step === "listening") {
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
      if (s.wait) line.textContent = `Groq's free limit is reached for now. I'll go on by myself in about ${s.wait} min, nothing is lost. Keep the lesson's tab open.`;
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
  if (why === "file") {
    const cancel = () => {
      waiting = null;
      show("lesson");
    };
    return h(
      "section",
      {},
      h("h2", {}, "Turn this recording into words"),
      h("p", { dir: "auto" }, page.title, page.duration ? ` · ${clock(page.duration)}` : ""),
      listenForm(page, heard, settings),
      heard?.spoken && heard.cues.length > 0 && button("Write notes from what I already heard", () => write({ ...page, cues: heard.cues, heard: true, heardBy: heard.by })),
      button("Cancel", cancel),
    );
  }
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
    heard?.spoken && heard.cues.length > 0 && button("Write notes from what I already heard", () => write({ ...page, cues: heard.cues, heard: true, heardBy: heard.by })),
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
    c.unsure && h("div", {}, h("span", { className: "label" }, "Not sure I heard this right"), prose(c.unsure)),
  );

const STATUS = [["idea", "Not made yet"], ["draft", "Draft"], ["posted", "Posted"]];

function ideaView(idea, owner) {
  const line = (label, text) => text && h("div", {}, h("span", { className: "label" }, label), prose(text));
  const remove = async () => {
    owner.ideas = owner.ideas.filter((i) => i !== idea);
    await store.saveLesson(Object.assign(owner, { sent: false }));
    await show();
  };
  const change = (changes) =>
    safely(async () => {
      const now = await store.getLesson(owner.id); // "What I think" may have changed meanwhile
      const at = owner.ideas.indexOf(idea);
      Object.assign(idea, changes);
      await store.saveLesson({ ...now, ideas: now.ideas.map((x, n) => (n === at ? { ...x, ...changes } : x)), sent: false });
    });
  const link = h("input", { type: "url", value: idea.link, placeholder: "https://", onchange: (e) => change({ link: /^https?:\/\//.test(e.target.value.trim()) ? e.target.value.trim() : "" })() });
  const result = h("input", { value: idea.result, dir: "auto", placeholder: "3k views, lots of saves, nobody cared…", onchange: (e) => change({ result: e.target.value.trim() })() });
  const posted = h("div", { className: "stack", hidden: idea.status !== "posted" }, h("label", {}, "Link to the post", link), h("label", {}, "How it did", result));
  const status = picker(STATUS, idea.status, {
    "aria-label": "What I did with it",
    onchange: (e) => {
      posted.hidden = e.target.value !== "posted";
      change({ status: e.target.value })();
    },
  });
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
    h("label", {}, "What I did with it", status),
    posted,
    h("div", { className: "row" }, button("Copy", copy(() => ideaMarkdown(idea))), button("Remove", safely(remove), "plain danger")),
  );
}

const moreIdeas = safely((l) => work({ kind: "ideas", id: l.id }, { note: "Looking for your own way to tell it" }));

const toRepair = (l) => l.heard && !l.repaired && needsRepair(l.cues);
const repair = safely((ids) => work({ kind: "repair", ids }, { note: "Correcting what I misheard" }));

function repairOffer(l) {
  if (!toRepair(l)) return null;
  const all = safely(async () => repair((await store.allLessons()).filter(toRepair).map((x) => x.id)));
  return h(
    "div",
    { className: "stack" },
    h("p", { className: "quiet" }, `A speech tool wrote this down${l.heardBy.length ? ` ${writtenBy(l.heardBy)}` : ""}, and it misheard words. I can correct them with DeepSeek, and write the notes again. Your own notes and ideas stay.`),
    button("Correct this lesson", () => repair([l.id]), "main", { disabled: Boolean(job) }),
    button("Correct every lesson like this", all, "plain", { disabled: Boolean(job) }),
  );
}

/** Questions about the lesson, answered from its own words. Short enough to run here, without the hidden page. */
function askView(l) {
  const question = h("textarea", { "aria-label": "Your question", dir: "auto", rows: 2, placeholder: "What did they mean by…? How is this different from…?" });
  const go = button(
    "Ask",
    safely(async () => {
      const q = question.value.trim();
      if (!q) throw new Error("Write your question first.");
      const settings = await store.getSettings();
      if (!settings.key) throw new Error(settings.locked ? "Your keys are locked: unlock them in Settings first." : "Add your DeepSeek key in Settings first.");
      go.disabled = true;
      say("Looking for the answer in the lesson", "busy");
      try {
        const answer = await askLesson({ lesson: l, program: programOf(l), settings, question: q });
        const now = await store.getLesson(l.id); // you may have changed it in the meantime
        await store.saveLesson({ ...now, asked: [...now.asked, answer], sent: false });
        Object.assign(l, { asked: [...now.asked, answer] });
        say("");
        await show();
      } finally {
        go.disabled = false;
      }
    }),
    "main",
  );
  const remove = (x) =>
    safely(async () => {
      const now = await store.getLesson(l.id);
      await store.saveLesson({ ...now, asked: now.asked.filter((y) => y.q !== x.q || y.a !== x.a), sent: false });
      l.asked = l.asked.filter((y) => y !== x);
      await show();
    });
  return part(
    "Ask this lesson",
    true,
    ...[...l.asked].reverse().map((x) =>
      h(
        "article",
        { className: "concept" },
        h("header", {}, h("h3", { dir: "auto" }, x.q), x.time && button(x.time, jump(x.time), "time", { title: "Go to this moment in the video" })),
        !x.inLesson && h("span", { className: "label" }, "Not in the lesson"),
        ...x.a.split(/\n\s*\n/).map(prose),
        h("div", { className: "row" }, button("Remove", remove(x), "plain danger")),
      ),
    ),
    question,
    go,
    h("p", { className: "quiet" }, "I answer from what the teacher said, with the minute. Your question and the lesson's text go to DeepSeek."),
  );
}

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
  if (listening && !reading) return [listening.element];
  if (waiting) return [waiting.why === "program" ? programQuestion(waiting) : questionView(waiting)];
  const back = () => {
    reading = false;
    show("lesson");
  };
  const take = listening ? button("Back to listening", back, "main") : job ? button("Stop", stop) : button("Take notes from this page", start, "main");
  const picked = h("input", { type: "file", accept: "audio/*,video/*", hidden: true, "aria-label": "A recording", onchange: (e) => fromFile(e.target.files[0]) });
  const recording = !job && h("div", {}, picked, button("Use a recording from my computer", () => picked.click()));
  if (!lesson) {
    return [
      h(
        "section",
        {},
        h("h1", {}, "What did this lesson teach you?"),
        h("p", {}, "Open a lesson, then press the button. You get a short summary, every concept in full, study notes, the transcript, and your own ways to tell it."),
        take,
        recording,
        !job && h("p", { className: "quiet" }, "A recording works too: a Zoom call, a downloaded video, a voice memo. It stays on your computer."),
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

  const aFile = isFileLesson(shownLesson.url);
  const by = writtenBy(shownLesson.heardBy);
  return [
    h("div", { className: "row" }, take, recording),
    h(
      "header",
      { className: "stack" },
      path(shownLesson),
      h("h1", { className: "selected", dir: "auto" }, shownLesson.title, h("i"), h("i"), h("i"), h("i")),
      h(
        "p",
        { className: "quiet" },
        aFile ? "Made from a recording on your computer" : `Made from ${shownLesson.from}`,
        by ? `, written down ${by}. ` : ". ",
        !aFile && h("a", { href: shownLesson.url, target: "_blank", rel: "noreferrer" }, "Open the lesson"),
      ),
      button("Read it in my book", openBook(`#lesson/${encodeURIComponent(shownLesson.id)}`)),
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
      button("Find more ideas", () => moreIdeas(shownLesson), "main", { disabled: Boolean(job) }),
    ),
    (shownLesson.cues.length > 0 || shownLesson.text) &&
      fold(
        "Transcript",
        "word for word",
        repairOffer(shownLesson),
        part("What they say in the video", shownLesson.cues.length, prose(transcriptText(shownLesson.cues))),
        part("What is written on the page", shownLesson.text, prose(shownLesson.text)),
      ),
    askView(shownLesson),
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
        !aFile &&
        button(
          "Listen again",
          safely(async () => {
            await store.saveHeard(shownLesson.id, { cues: [], complete: false, spoken: "" });
            await start();
          }),
          "plain",
          { disabled: Boolean(job) },
        ),
      button("Delete", safely(remove), "plain danger", { disabled: Boolean(job) }),
    ),
  ];
}

// ---------- the other screens ----------

function openLesson(l) {
  lesson = l;
  reading = Boolean(job);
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

/** What ties a course's lessons together. Written from their notes, on request. */
function courseNotesView(key, entry, count) {
  const write = () => work({ kind: "course", key }, { note: "Reading the whole course" });
  const ask = count > 1 && button(entry ? "Write the course notes again" : "Notes on the whole course", safely(write), entry ? "plain" : "main", { disabled: Boolean(job) });
  if (!entry) return h("div", { className: "group" }, ask);
  const n = entry.notes;
  return h(
    "details",
    { className: "fold" },
    h("summary", {}, "Notes on the whole course", h("span", {}, entry.savedAt.slice(0, 10))),
    h(
      "div",
      { className: "inside" },
      ...n.overview.split(/\n\s*\n/).map(prose),
      part("Ideas that run through it", n.threads.length, ...n.threads.map((t) => h("div", {}, h("h3", { dir: "auto" }, t.idea), t.lessons.length > 0 && h("p", { className: "quiet", dir: "auto" }, t.lessons.join(" → ")), prose(t.how)))),
      part("How the lessons connect", n.connections.length, points(n.connections.map((x) => h("span", {}, pair(`${x.from} → ${x.to}.`, x.link))))),
      part("What the course leaves out", n.gaps.length, points(n.gaps.map((x) => h("span", {}, pair(x.topic, x.why))))),
      part("Test me on the whole course", n.questions.length, ...n.questions.map((q) => h("details", {}, h("summary", { dir: "auto" }, q.q), prose(q.a)))),
      h(
        "div",
        { className: "row" },
        button("Copy", copy(() => courseMarkdown(entry))),
        button("Download", () => download(`${entry.name.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)} - course.md`, courseMarkdown(entry), "text/markdown")),
        ask,
      ),
    ),
  );
}

const courseView = (c, notes) => {
  const key = store.courseKey(c.groups[0].lessons[0]);
  return h(
    "details",
    { className: "course", open: true },
    h("summary", { dir: "auto" }, c.name, " ", h("span", {}, c.count === 1 ? "1 lesson" : `${c.count} lessons`)),
    c.groups.map((g) => h("div", { className: "group" }, g.name && h("h3", { dir: "auto" }, g.name), g.lessons.map(lessonButton))),
    courseNotesView(key, notes.get(key), c.count),
  );
};

async function coursesView() {
  const lessons = await store.allLessons();
  if (!lessons.length) {
    return [h("section", {}, h("h1", {}, "No lessons yet"), h("p", {}, "The lessons you take notes from are sorted here by program, then by course."))];
  }
  const tree = h("div", { className: "stack" });
  const notes = new Map((await store.allCourseNotes()).map((c) => [c.key, c]));
  const draw = (query) => {
    const found = lessons.filter((l) => JSON.stringify([l.title, l.course, l.group, l.myNotes, l.notes]).toLowerCase().includes(query));
    const groups = [...programs, { id: "", name: "No program yet" }].map((p) => [p, found.filter((l) => (programOf(l)?.id ?? "") === p.id)]).filter(([, list]) => list.length);
    tree.replaceChildren(
      ...groups.map(([p, list]) => h("section", { className: "program" }, h("div", {}, h("h2", { dir: "auto" }, p.name), p.about && h("p", { className: "quiet", dir: "auto" }, p.about)), ...courseTree(list).map((c) => courseView(c, notes)))),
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
  return [button("Open my book", openBook(), "main"), search, tree];
}

let ideasShown = ""; // which ideas the Ideas screen shows: all of them, or one status

async function ideasView() {
  const lessons = (await store.allLessons()).filter((l) => l.ideas.length);
  if (!lessons.length) {
    return [h("section", {}, h("h1", {}, "No ideas yet"), h("p", {}, "They come with a lesson's notes, when there is something in it worth posting."))];
  }
  const everything = () => lessons.map((l) => `## ${l.title}\n\n${l.ideas.map(ideaMarkdown).join("\n\n")}`).join("\n\n");
  const all = lessons.flatMap((l) => l.ideas);
  const count = (s) => all.filter((i) => i.status === s).length;
  const list = h("div", { className: "stack" });
  const draw = (wanted) =>
    list.replaceChildren(
      ...lessons
        .map((l) => [l, l.ideas.filter((i) => !wanted || i.status === wanted)])
        .filter(([, ideas]) => ideas.length)
        .map(([l, ideas]) => h("section", {}, h("div", {}, path(l), h("h2", { dir: "auto" }, l.title)), ideas.map((i) => ideaView(i, l)))),
    );
  const filter = picker([["", `All (${all.length})`], ...STATUS.map(([v, text]) => [v, `${text} (${count(v)})`])], ideasShown, {
    "aria-label": "Show",
    onchange: (e) => {
      ideasShown = e.target.value;
      draw(ideasShown);
    },
  });
  draw(ideasShown);
  return [h("div", { className: "row" }, button("Copy all ideas", copy(everything)), filter), count("posted") > 0 && h("p", { className: "quiet" }, "New ideas learn from what you posted and how it did."), list];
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

/** Your keys with a passphrase: lock them, unlock them, or take the lock away. */
function lockView(settings) {
  const secret = (label, autocomplete) => h("label", {}, label, h("input", { type: "password", autocomplete, spellcheck: false }));
  const done = (text) => async () => {
    await show();
    say(text);
  };
  if (settings.locked && !settings.unlocked) {
    const pass = secret("Passphrase", "current-password");
    const unlock = async (e) => {
      e.preventDefault();
      say("Unlocking", "busy");
      await store.unlock(pass.querySelector("input").value);
      await done("Unlocked until Chrome closes.")();
    };
    const forget = async () => {
      if (!confirm("Delete your locked keys? You'll paste them here again. Your lessons stay.")) return;
      await store.forgetKeys();
      await done("Your keys are deleted. Add them again here.")();
    };
    return h(
      "form",
      { className: "stack", onsubmit: safely(unlock) },
      h("h2", {}, "Your keys are locked"),
      h("p", {}, "Type your passphrase. They stay unlocked until Chrome closes."),
      pass,
      h("div", { className: "row" }, h("button", { className: "main" }, "Unlock"), button("I forgot it", safely(forget), "plain danger")),
    );
  }
  if (settings.locked) {
    const lockNow = async () => {
      await store.lockNow();
      await done("Locked.")();
    };
    const remove = async () => {
      await store.removeLock();
      await done("Your keys are saved without a lock again.")();
    };
    return h(
      "section",
      {},
      h("h2", {}, "Lock"),
      h("p", {}, "Your keys are saved encrypted with your passphrase. They're unlocked until Chrome closes."),
      h("div", { className: "row" }, button("Lock now", safely(lockNow)), button("Remove the lock", safely(remove))),
    );
  }
  if (!settings.key && !settings.groqKey) return null;
  const pass = secret("Passphrase", "new-password");
  const again = secret("The same passphrase again", "new-password");
  const lock = async (e) => {
    e.preventDefault();
    const [one, two] = [pass, again].map((l) => l.querySelector("input").value);
    if (one !== two) throw new Error("The two passphrases aren't the same.");
    say("Locking", "busy");
    await store.lock(one);
    await done("Your keys are locked. You'll type your passphrase once each time Chrome opens.")();
  };
  return h(
    "form",
    { className: "stack", onsubmit: safely(lock) },
    h("h2", {}, "Lock my keys"),
    h("p", {}, "Your keys are saved in this browser without a lock. With a passphrase they're saved encrypted, and you type it once each time Chrome opens. If you forget it, you paste your keys again."),
    pass,
    again,
    h("button", { className: "main" }, "Lock my keys"),
  );
}

async function settingsView() {
  const settings = await store.getSettings();
  const lessons = await store.allLessons();
  const wipe = async () => {
    if (!confirm("Delete every lesson, transcript and idea from this browser? Your keys, programs and settings stay. Your book and the files in your own folder stay too.")) return;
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
    const now = await store.getSettings();
    await store.saveSettings({ ...now, ...data, key: (data.key ?? now.key).trim(), groqKey: (data.groqKey ?? now.groqKey).trim() }); // locked keys aren't in the form
    await show(); // a first key makes "Lock my keys" appear
    say("Saved.");
  };
  const canSeeKeys = !settings.locked || settings.unlocked;
  const restore = async (e) => {
    const added = await store.restore(await e.target.files[0].text());
    say(added === 1 ? "1 lesson added." : `${added} lessons added.`);
  };
  return [
    !canSeeKeys && lockView(settings),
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
      canSeeKeys && [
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
          "Lessonbook understands speech on your computer. With a Groq key you can choose, each time it listens, to use Groq instead: faster and fewer mistakes, but the sound is sent to Groq. ",
          h("a", { href: "https://console.groq.com/keys", target: "_blank", rel: "noreferrer" }, "Get a key"),
        ),
      ],
      h("label", {}, "AI model", choose("model", [["deepseek-flash", "Flash: fast and cheap"], ["deepseek-v4-pro", "Pro: costs more"]])),
      h("label", {}, "Write my notes in", choose("lang", [["English", "English"], ["French", "French"], ["Arabic", "Arabic"], ["same", "The lesson's language"]])),
      h("label", {}, "How I sound, and who I talk to", h("textarea", { name: "voice", dir: "auto", rows: 8, value: settings.voice })),
      h("button", { className: "main" }, "Save"),
    ),
    canSeeKeys && lockView(settings),
    h(
      "section",
      {},
      h("h2", {}, "Backup"),
      h("p", {}, "Removing the extension deletes your notes. While your book is open, a copy is saved by itself in its folder, my-lessons/backups, once a day when something changed. The last 14 days are kept. Your keys are never in it."),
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
      button("Delete all lessons", safely(wipe), "plain danger", { disabled: Boolean(job) }),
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
async function refresh() {
  if (shown === "settings") return;
  if (document.activeElement?.tagName !== "TEXTAREA") return show();
  document.activeElement.addEventListener("blur", () => setTimeout(show, 400), { once: true }); // you are writing: wait until you leave, and let your click arrive first
}

for (const t of tabs) {
  t.addEventListener("click", () => {
    if (!job) say("");
    if (t.dataset.view === "lesson") reading = false;
    show(t.dataset.view);
    scrollTo(0, 0);
  });
}

// if the open page already has notes, show them
const tab = await activeTab();
if (tab?.url?.startsWith("http")) {
  // the menu of this page may know the real names of modules that older lessons don't have
  await menuOf(tab.id)
    .then((menu) => store.tidyCourses({ ...placeLesson(menu), modules: menu.modules }))
    .catch(() => {}); // no access to this page: nothing to learn from it
  lesson = (await store.getLesson(store.lessonId(tab.url))) ?? null;
}
const atWork = await tell("state").catch(() => null); // it may have been working while this panel was closed
await show("lesson");
if (atWork) follow(atWork);
else await safely(finished)();
toFolder(); // lessons that were finished while the folder program was closed
