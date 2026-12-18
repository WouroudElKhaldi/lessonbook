// Your book: every lesson of every program, as a website on your own computer. Only this computer can open it.
// node book/server.mjs, or double-click OPEN-MY-BOOK.cmd
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { cleanAsked, cleanCourseNotes, cleanIdeas, cleanNotes } from "../extension/lib/notes.js";
import { cleanProgress, GRADES, nextReview } from "./cards.js";

const PORT = Number(process.env.BOOK_PORT ?? 4950); // the extension only knows 4950, the tests use another one
const HERE = `http://127.0.0.1:${PORT}`;
const EXTENSION = "chrome-extension://ofiipehganfnfiiaifmgkbidaokamjgl"; // fixed by the "key" in its manifest
const root = path.join(import.meta.dirname, "..");
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2", png: "image/png" };
// the only files it gives: nothing else in this folder can be asked for
const FILES = /^\/(book\/[\w-]+\.(js|css)|extension\/(panel\.css|lib\/[\w-]+\.js|fonts\/[\w-]+\.woff2|icons\/\d+\.png))$/;

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const text = (v) => (typeof v === "string" ? v : "");
const isWeb = (v) => /^https?:\/\//.test(text(v)) && URL.canParse(v);

/** Only what we expect, in the shape we expect. */
function readLesson(l) {
  if (!isWeb(l?.id) || !isWeb(l.url) || !text(l.title).trim()) fail(400, "This isn't a lesson from Lessonbook.");
  return {
    ...Object.fromEntries(["id", "url", "title", "courseId", "group", "savedAt", "until", "worth", "text", "myNotes"].map((k) => [k, text(l[k])])),
    course: text(l.course) || new URL(l.url).hostname,
    program: { id: text(l.program?.id), name: text(l.program?.name), about: text(l.program?.about) },
    order: Number.isInteger(l.order) ? l.order : null,
    heard: l.heard === true,
    heardBy: (Array.isArray(l.heardBy) ? l.heardBy : []).filter((x) => x === "groq" || x === "local"),
    cues: (Array.isArray(l.cues) ? l.cues : []).filter((c) => typeof c?.text === "string").map((c) => ({ t: Number.isFinite(c.t) ? c.t : null, text: c.text })),
    notes: cleanNotes(l.notes),
    ideas: cleanIdeas(l.ideas),
    asked: cleanAsked(l.asked),
  };
}

/** What you marked in a lesson yourself: { note, highlights: [{ id, part, quote, note, at }] }. Kept apart from what the AI wrote. */
export function cleanMarks(m) {
  const short = (v, max) => text(v).slice(0, max);
  const highlights = (Array.isArray(m?.highlights) ? m.highlights : [])
    .filter((x) => text(x?.quote).trim() && text(x.id))
    .slice(0, 500)
    .map((x) => ({ id: short(x.id, 64), part: short(x.part, 40), quote: short(x.quote, 2000), note: short(x.note, 20_000), at: short(x.at, 40) }));
  return { note: short(m?.note, 100_000), highlights };
}

function readOrder({ courses, lessons }) {
  const ids = (v) => (Array.isArray(v) && v.every((id) => typeof id === "string") ? v : fail(400, "This isn't an order."));
  return { courses: ids(courses), lessons: Object.fromEntries(Object.entries(lessons).filter(([, v]) => ids(v).length)) };
}

/** The lessons in a folder: one file each, { id, version, read, lesson }. A removed lesson keeps its file without the lesson, so it doesn't come back by itself. */
export function openShelf(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (id) => path.join(dir, `${createHash("sha256").update(id).digest("hex").slice(0, 24)}.json`);
  const shelf = new Map();
  const orderFile = path.join(dir, "order.json");
  const coursesFile = path.join(dir, "courses.json");
  let courseNotes = {}; // notes on whole courses: { key: { key, name, savedAt, version, notes } }
  try {
    courseNotes = JSON.parse(fs.readFileSync(coursesFile, "utf8"));
  } catch {} // none yet
  const cardsFile = path.join(dir, "cards.json");
  let cards = {}; // the flashcards you answered: { card id: { interval, ease, reps, due } }
  try {
    cards = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(cardsFile, "utf8"))).flatMap(([id, s]) => (cleanProgress(s) ? [[id, cleanProgress(s)]] : [])));
  } catch {} // none yet
  const marksFile = path.join(dir, "marks.json");
  let marks = {}; // your highlights and notes, by lesson id
  try {
    marks = JSON.parse(fs.readFileSync(marksFile, "utf8"));
  } catch {} // none yet
  const backups = path.join(dir, "backups");
  const backupFiles = () => (fs.existsSync(backups) ? fs.readdirSync(backups).filter((n) => /^lessonbook-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort() : []);
  const hash = (t) => createHash("sha256").update(t).digest("hex");
  let order = { courses: [], lessons: {} }; // your own order: course keys, and lesson ids for each course
  try {
    order = readOrder(JSON.parse(fs.readFileSync(orderFile, "utf8")));
  } catch (e) {
    if (e.code !== "ENOENT") console.log("I couldn't read your order, so everything is in the usual order.");
  }
  for (const name of fs.readdirSync(dir).filter((n) => /^[0-9a-f]{24}\.json$/.test(n))) {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      shelf.set(entry.id, entry);
    } catch {
      console.log(`I couldn't read ${name}, so I skipped it.`);
    }
  }
  const write = (file, value) => {
    fs.writeFileSync(`${file}.new`, typeof value === "string" ? value : JSON.stringify(value)); // a crash in the middle can't break the old file
    fs.renameSync(`${file}.new`, file);
  };
  const save = (entry) => {
    write(fileOf(entry.id), entry);
    shelf.set(entry.id, entry);
  };
  const find = (id) => (shelf.get(id)?.lesson ? shelf.get(id) : fail(404, "This lesson isn't in your book."));
  return {
    have: () => Object.fromEntries([...shelf.values()].map((e) => [e.id, e.version])),
    find,
    lessons: () => [...shelf.values()].filter((e) => e.lesson).map((e) => ({ ...e.lesson, read: e.read })),
    put({ version, lesson }) {
      const clean = readLesson(lesson);
      save({ id: clean.id, version: text(version), read: shelf.get(clean.id)?.read === true, lesson: clean });
    },
    read: ({ id, read }) => save({ ...find(id), read: read === true }),
    order: () => order,
    /** { courses: [keys] } for the shelf, { course: key, lessons: [ids] } for one course. An empty list is the usual order again. */
    arrange({ courses, course, lessons }) {
      const next = readOrder(courses ? { ...order, courses } : { ...order, lessons: { ...order.lessons, [text(course) || fail(400, "Which course?")]: lessons } });
      write(orderFile, next);
      order = next;
    },
    remove: ({ id }) => save({ id, version: find(id).version, read: false }),
    courses: () => courseNotes,
    putCourse({ key, name, savedAt, version, notes }) {
      if (!text(key)) fail(400, "Which course?");
      courseNotes = { ...courseNotes, [key]: { key, name: text(name), savedAt: text(savedAt), version: text(version), notes: cleanCourseNotes(notes) } };
      write(coursesFile, courseNotes);
    },
    cards: () => cards,
    /** You answered a card. When it comes back is worked out here, so the page can't save nonsense. */
    grade({ id, grade, now = Date.now() }) {
      if (!GRADES.includes(grade)) fail(400, "Again, hard, good or easy?");
      find(text(id).split("|")[0]); // only cards of lessons that are in the book
      cards = { ...cards, [id]: nextReview(cards[id], grade, now) };
      write(cardsFile, cards);
      return cards[id];
    },
    marks: () => marks,
    mark({ id, note, highlights }) {
      find(id);
      const clean = cleanMarks({ note, highlights });
      marks = { ...marks, [id]: clean };
      if (!clean.note && !clean.highlights.length) delete marks[id];
      write(marksFile, marks);
    },
    /** The version of the newest backup, so the same one isn't sent again. */
    lastBackup: () => {
      const last = backupFiles().at(-1);
      return { version: last ? hash(fs.readFileSync(path.join(backups, last), "utf8")) : "" };
    },
    /** One backup a day, in backups/, and the last 14 days are kept. An empty one never replaces a real one. */
    backUp({ backup, today = new Date().toLocaleDateString("sv") }) {
      if (backup?.app !== "lessonbook" || !Array.isArray(backup.lessons)) fail(400, "This isn't a Lessonbook backup.");
      if (!backup.lessons.length) return { file: "" };
      fs.mkdirSync(backups, { recursive: true });
      const name = `lessonbook-${today}.json`;
      write(path.join(backups, name), JSON.stringify(backup, null, 2));
      for (const old of backupFiles().slice(0, -14)) fs.rmSync(path.join(backups, old));
      return { file: path.join(backups, name) };
    },
  };
}

async function body(req, limit = 30e6) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) fail(413, "This is too big.");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) ?? {};
  } catch {
    return fail(400, "I couldn't read this.");
  }
}

function findChrome() {
  const { ProgramFiles, "ProgramFiles(x86)": x86, LOCALAPPDATA } = process.env;
  const windows = [ProgramFiles, x86, LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, "Google/Chrome/Application/chrome.exe"));
  return [...windows, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((f) => fs.existsSync(f));
}

/** A hidden Chrome, with an empty profile of its own, prints the lesson's page. */
async function makePdf(id) {
  const chrome = findChrome() ?? fail(501, "A PDF needs Google Chrome, and I didn't find it on this computer.");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "lessonbook-pdf-"));
  const file = path.join(dir, "lesson.pdf");
  const options = ["--headless", "--disable-gpu", "--no-first-run", `--user-data-dir=${path.join(dir, "profile")}`, "--no-pdf-header-footer", "--virtual-time-budget=10000", `--print-to-pdf=${file}`];
  try {
    await promisify(execFile)(chrome, [...options, `${HERE}/#print/${encodeURIComponent(id)}`], { timeout: 60_000 });
    return await fs.promises.readFile(file);
  } catch (e) {
    console.error(e);
    return fail(500, "Chrome couldn't make the PDF. Try again, or export it as Word.");
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); // Chrome can be slow to let go
  }
}

export function bookServer(shelf) {
  const routes = {
    "GET /have": () => shelf.have(),
    "GET /lessons": () => shelf.lessons(),
    "POST /lessons": async (req) => shelf.put(await body(req)),
    "GET /order": () => shelf.order(),
    "POST /order": async (req) => shelf.arrange(await body(req)),
    "POST /read": async (req) => shelf.read(await body(req)),
    "POST /pdf": async (req) => makePdf(shelf.find((await body(req)).id).id),
    "POST /remove": async (req) => shelf.remove(await body(req)),
    "GET /courses": () => shelf.courses(),
    "POST /courses": async (req) => shelf.putCourse(await body(req)),
    "GET /cards": () => shelf.cards(),
    "POST /cards": async (req) => {
      const { id, grade } = await body(req);
      return shelf.grade({ id, grade });
    },
    "GET /marks": () => shelf.marks(),
    "POST /marks": async (req) => shelf.mark(await body(req)),
    "GET /backup": () => shelf.lastBackup(),
    "POST /backup": async (req) => shelf.backUp({ backup: await body(req, 300e6) }),
  };
  return http.createServer(async (req, res) => {
    const reply = (status, type, data) =>
      res
        .writeHead(status, {
          "content-type": /^(image|font|application\/pdf)/.test(type) ? type : `${type}; charset=utf-8`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        })
        .end(data);
    try {
      // other websites must not read your lessons or change them
      const { origin, host } = req.headers;
      if (host !== `127.0.0.1:${PORT}` || (origin && origin !== HERE && origin !== EXTENSION)) fail(403, "Not allowed.");
      const { pathname } = new URL(req.url, HERE);
      const route = routes[`${req.method} ${pathname}`];
      if (route) {
        const answer = (await route(req)) ?? { ok: true };
        return Buffer.isBuffer(answer) ? reply(200, "application/pdf", answer) : reply(200, "application/json", JSON.stringify(answer));
      }
      if (req.method !== "GET") fail(404, "Not found.");
      const file = pathname === "/" ? "/book/index.html" : FILES.test(pathname) ? pathname : fail(404, "Not found.");
      const data = await fs.promises.readFile(path.join(root, file)).catch(() => fail(404, "Not found."));
      reply(200, TYPES[file.split(".").pop()], data);
    } catch (e) {
      if (!e.status) console.error(e);
      reply(e.status ?? 500, "application/json", JSON.stringify({ error: e.status ? e.message : "The book had a problem. Look at its window." }));
    }
  });
}

/** Your lessons come from the extension, so the book opens in Chrome, even when another browser is your usual one. */
function openBrowser() {
  if (process.platform !== "win32") return;
  const chrome = findChrome();
  spawn(chrome ?? "explorer.exe", [HERE], { detached: true, stdio: "ignore" })
    .on("error", () => console.log(`Open ${HERE} in Chrome.`))
    .unref();
}

if (import.meta.main) {
  const dir = process.env.LESSONS ?? path.join(root, "my-lessons");
  const open = process.argv.includes("--open");
  bookServer(openShelf(dir))
    .on("error", (e) => {
      if (e.code !== "EADDRINUSE") throw e;
      console.log("Your book is already open.");
      if (open) openBrowser();
    })
    .listen(PORT, "127.0.0.1", () => {
      console.log(`Your book is open: ${HERE}\nKeep this window open while you read.\n\nYour lessons are in ${dir}`);
      if (open) openBrowser();
    });
}
