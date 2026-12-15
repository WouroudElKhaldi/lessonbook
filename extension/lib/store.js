// Everything stays in this browser: chrome.storage.local, one entry per lesson.
import { cleanIdeas, cleanNotes } from "./notes.js";

const PREFIX = "lesson:";
const db = chrome.storage.local;
db.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }); // the code we run inside web pages can't read your key

const DEFAULT_VOICE = "Curious, warm and direct. Explains things like telling a friend, with sarcastic but kind humour. Simple words, short sentences.";

/** `my-voice.txt` next to the manifest is optional and never goes to Git. */
const myVoice = () =>
  fetch(chrome.runtime.getURL("my-voice.txt"))
    .then((r) => (r.ok ? r.text() : DEFAULT_VOICE))
    .catch(() => DEFAULT_VOICE);

export async function getSettings() {
  const { settings = {} } = await db.get("settings");
  return { key: "", groqKey: "", model: "deepseek-flash", lang: "English", speed: "1.5", spoken: "en", audible: true, ...settings, voice: settings.voice || (await myVoice()).trim() };
}
export const saveSettings = (settings) => db.set({ settings });

/** The same lesson must give the same address, whatever minute the video was at. */
export function lessonId(address) {
  const url = new URL(address);
  for (const p of ["t", "start", "si"]) url.searchParams.delete(p);
  for (const p of [...url.searchParams.keys()]) if (p.startsWith("utm_")) url.searchParams.delete(p);
  if (!/^#[/!]/.test(url.hash)) url.hash = ""; // some platforms keep the lesson in "#/lesson/3"
  return url.href;
}

// lessons saved by an older version don't have every part yet
const whole = (l) => l && { cues: [], text: "", until: "", worth: "", sent: false, ...l, notes: cleanNotes(l.notes) };
export const getLesson = async (id) => whole((await db.get(PREFIX + id))[PREFIX + id]);
export const saveLesson = (lesson) => db.set({ [PREFIX + lesson.id]: lesson });
/** A course has one name: renaming it on one lesson renames it on all of them. */
export async function renameCourse(lesson, course) {
  const same = lesson.courseId ? (await allLessons()).filter((l) => l.courseId === lesson.courseId) : [lesson];
  await db.set(Object.fromEntries(same.map((l) => [PREFIX + l.id, { ...l, course, sent: false }])));
}
export const deleteLesson = (id) => db.remove([PREFIX + id, HEARD + id]);
export async function allLessons() {
  const all = await db.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(PREFIX))
    .map(([, v]) => whole(v))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

// What Lessonbook heard in a video is kept, so a closed panel or new notes never mean listening again.
const HEARD = "heard:";
export const getHeard = async (id) => (await db.get(HEARD + id))[HEARD + id] ?? { cues: [], complete: false, spoken: "" };
export const saveHeard = (id, heard) => db.set({ [HEARD + id]: heard });

const cleanCues = (cues) => (Array.isArray(cues) ? cues : []).filter((c) => typeof c?.text === "string").map((c) => ({ t: Number.isFinite(c.t) ? c.t : null, text: c.text }));

export const backup = async () => JSON.stringify({ app: "lessonbook", version: 1, lessons: await allLessons() }, null, 2);

/** Adds the lessons of a backup. A lesson that's already here stays as it is, so restoring can't erase newer work. */
export async function restore(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {}
  if (data?.app !== "lessonbook" || !Array.isArray(data.lessons)) throw new Error("This isn't a Lessonbook backup file.");
  const here = new Set((await allLessons()).map((l) => l.id));
  let added = 0;
  for (const l of data.lessons) {
    if (!/^https?:\/\//.test(l?.url)) continue;
    const id = lessonId(l.url);
    if (here.has(id)) continue;
    const savedAt = Number.isNaN(Date.parse(l.savedAt)) ? new Date().toISOString() : new Date(l.savedAt).toISOString();
    const text = (v) => (typeof v === "string" ? v : "");
    await saveLesson({ id, url: l.url, title: text(l.title) || l.url, courseId: text(l.courseId), course: text(l.course) || new URL(l.url).hostname, group: text(l.group), order: Number.isInteger(l.order) ? l.order : null, savedAt, from: text(l.from), heard: l.heard === true, until: text(l.until), worth: text(l.worth), sent: false, text: text(l.text), cues: cleanCues(l.cues), notes: cleanNotes(l.notes), myNotes: text(l.myNotes), ideas: cleanIdeas(l.ideas) });
    here.add(id);
    added++;
  }
  return added;
}
