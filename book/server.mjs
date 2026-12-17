// Your book: every lesson of every program, as a website on your own computer. Only this computer can open it.
// node book/server.mjs, or double-click OPEN-MY-BOOK.cmd
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { cleanIdeas, cleanNotes } from "../extension/lib/notes.js";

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
    cues: (Array.isArray(l.cues) ? l.cues : []).filter((c) => typeof c?.text === "string").map((c) => ({ t: Number.isFinite(c.t) ? c.t : null, text: c.text })),
    notes: cleanNotes(l.notes),
    ideas: cleanIdeas(l.ideas),
  };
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
  let order = { courses: [], lessons: {} }; // your own order: course keys, and lesson ids for each course
  try {
    order = readOrder(JSON.parse(fs.readFileSync(orderFile, "utf8")));
  } catch (e) {
    if (e.code !== "ENOENT") console.log("I couldn't read your order, so everything is in the usual order.");
  }
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "order.json")) {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      shelf.set(entry.id, entry);
    } catch {
      console.log(`I couldn't read ${name}, so I skipped it.`);
    }
  }
  const write = (file, value) => {
    fs.writeFileSync(`${file}.new`, JSON.stringify(value)); // a crash in the middle can't break the old file
    fs.renameSync(`${file}.new`, file);
  };
  const save = (entry) => {
    write(fileOf(entry.id), entry);
    shelf.set(entry.id, entry);
  };
  const find = (id) => (shelf.get(id)?.lesson ? shelf.get(id) : fail(404, "This lesson isn't in your book."));
  return {
    have: () => Object.fromEntries([...shelf.values()].map((e) => [e.id, e.version])),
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
  };
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 30e6) fail(413, "This lesson is too big.");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) ?? {};
  } catch {
    return fail(400, "I couldn't read this.");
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
    "POST /remove": async (req) => shelf.remove(await body(req)),
  };
  return http.createServer(async (req, res) => {
    const reply = (status, type, data) =>
      res
        .writeHead(status, {
          "content-type": /^(image|font)/.test(type) ? type : `${type}; charset=utf-8`,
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
      if (route) return reply(200, "application/json", JSON.stringify((await route(req)) ?? { ok: true }));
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
  const { ProgramFiles, "ProgramFiles(x86)": x86, LOCALAPPDATA } = process.env;
  const chrome = [ProgramFiles, x86, LOCALAPPDATA]
    .filter(Boolean)
    .map((d) => path.join(d, "Google/Chrome/Application/chrome.exe"))
    .find((f) => fs.existsSync(f));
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
