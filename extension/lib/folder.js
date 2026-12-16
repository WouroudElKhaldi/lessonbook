// Sends finished lessons to a small program on your own computer, if you run one. Nothing leaves the computer.
import { lessonFiles } from "./markdown.js";
import * as store from "./store.js";

const HERE = "http://127.0.0.1:4949/lesson";
const ready = (l) => !l.sent && l.notes.summary.oneLine; // lessons made by an older version have no summary yet

async function send(lesson, program) {
  const { id, url, title, course, courseId, group, order, savedAt, until } = lesson;
  const body = JSON.stringify({ app: "lessonbook", version: 1, id, url, title, program: program?.name ?? "", about: program?.about ?? "", content: program?.content ?? true, course, courseId, group, order, savedAt, until, oneLine: lesson.notes.summary.oneLine, files: lessonFiles(lesson) });
  let res;
  try {
    res = await fetch(HERE, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(15_000) });
  } catch {
    return null; // it isn't open: the lesson waits here until it is
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Your folder didn't take this lesson. ${answer.error ?? ""}`);
  return answer.folder;
}

/** Sends everything that is new or changed. Returns the folder of the last one, or "" when there was nothing to send, or null when nobody answers. */
export async function sendLessons() {
  const { programs } = await store.getSettings();
  let folder = "";
  for (const lesson of (await store.allLessons()).filter(ready)) {
    folder = await send(lesson, programs.find((p) => p.id === lesson.program));
    if (folder === null) return null;
    const now = await store.getLesson(lesson.id); // you may have written something in the meantime
    if (now && JSON.stringify(now) === JSON.stringify(lesson)) await store.saveLesson({ ...now, sent: true });
  }
  return folder;
}
