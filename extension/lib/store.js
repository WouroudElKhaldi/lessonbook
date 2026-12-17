// Everything stays in this browser: chrome.storage.local, one entry per lesson.
import { call } from "./background-call.js";
import { cleanAsked, cleanCourseNotes, cleanIdeas, cleanNotes } from "./notes.js";
import { tidyCourse } from "./place.js";

const PREFIX = "lesson:";
const far = (method) => (value) => call("storage", method, value);
const db = chrome.storage?.local ?? { get: far("get"), set: far("set"), remove: far("remove") }; // the hidden page has no storage of its own
db.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }); // the code we run inside web pages can't read your key

const DEFAULT_VOICE = "Curious, warm and direct. Explains things like telling a friend, with sarcastic but kind humour. Simple words, short sentences.";

/** `my-voice.txt` next to the manifest is optional and never goes to Git. */
const myVoice = () =>
  fetch(chrome.runtime.getURL("my-voice.txt"))
    .then((r) => (r.ok ? r.text() : DEFAULT_VOICE))
    .catch(() => DEFAULT_VOICE);

export async function getSettings() {
  const { settings = {} } = await db.get("settings");
  return { key: "", groqKey: "", model: "deepseek-flash", lang: "English", speed: "1.5", spoken: "en", audible: true, engines: {}, ...settings, programs: cleanPrograms(settings.programs), voice: settings.voice || (await myVoice()).trim() };
}
/** What you are following: { id, name, about, content }. `content` says if you want content ideas from it. */
function cleanPrograms(list) {
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  return (Array.isArray(list) ? list : []).filter((p) => text(p?.id) && text(p?.name)).map((p) => ({ id: p.id, name: text(p.name), about: text(p.about), content: p.content !== false }));
}

/** Adds a program, or changes the one with the same id. Its lessons go to your folder again, because their place may change. */
export async function saveProgram(program) {
  const settings = await getSettings();
  const next = cleanPrograms([{ id: crypto.randomUUID(), ...program }])[0];
  if (!next) throw new Error("Give the program a name.");
  if (settings.programs.some((p) => p.id !== next.id && p.name.toLowerCase() === next.name.toLowerCase())) throw new Error("You already have a program with this name.");
  const known = settings.programs.some((p) => p.id === next.id);
  await saveSettings({ ...settings, programs: known ? settings.programs.map((p) => (p.id === next.id ? next : p)) : [...settings.programs, next] });
  if (known) await saveAll((await allLessons()).filter((l) => l.program === next.id).map((l) => ({ ...l, sent: false })));
  return next;
}
export async function deleteProgram(id) {
  const settings = await getSettings();
  if ((await allLessons()).some((l) => l.program === id)) throw new Error("This program still has lessons.");
  await saveSettings({ ...settings, programs: settings.programs.filter((p) => p.id !== id) });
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
const whole = (l) => l && { program: "", cues: [], text: "", until: "", worth: "", sent: false, heardBy: [], asked: [], ...l, notes: cleanNotes(l.notes) };
/** Who wrote down what was said: "groq", "local", or both when listening went on with the other one. */
export const cleanHeardBy = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => x === "groq" || x === "local"))] : []);

// How much sound went to Groq, so you can see where its free limit stands: [time in ms, seconds], for one day.
export async function addGroqUse(seconds) {
  const { groqUse = [] } = await db.get("groqUse");
  const now = Date.now();
  await db.set({ groqUse: [...groqUse.filter(([t]) => now - t < 86_400_000), [now, seconds]] });
}
export const groqUses = async () => (await db.get("groqUse")).groqUse ?? [];
// How the last job ended, for when the panel was closed. It's shown once.
export const saveOutcome = (outcome) => db.set({ outcome });
export async function takeOutcome() {
  const { outcome } = await db.get("outcome");
  if (outcome) await db.remove("outcome");
  return outcome ?? null;
}

export const getLesson = async (id) => whole((await db.get(PREFIX + id))[PREFIX + id]);
const saveAll = (lessons) => db.set(Object.fromEntries(lessons.map((l) => [PREFIX + l.id, l])));
export const saveLesson = (lesson) => saveAll([lesson]);
/** A course has one name and one program: changing it on one lesson changes it on all of them. */
export async function changeCourse(lesson, changes) {
  const same = lesson.courseId ? (await allLessons()).filter((l) => l.courseId === lesson.courseId) : [lesson];
  await saveAll(same.map((l) => ({ ...l, ...changes, sent: false })));
}
/** Puts lessons under their right module. `seen` is what a page's menu says about its course: { courseId, course, modules }. */
export async function tidyCourses(seen = {}) {
  const byCourse = Object.groupBy((await allLessons()).filter((l) => l.courseId), (l) => l.courseId);
  const changed = Object.entries(byCourse).flatMap(([courseId, list]) => {
    const tidy = tidyCourse(list, courseId === seen.courseId ? seen : {});
    return tidy.filter((l, i) => l !== list[i]).map((l) => ({ ...l, sent: false }));
  });
  if (changed.length) await saveAll(changed);
}
export const deleteLesson = (id) => db.remove([PREFIX + id, HEARD + id]);
export async function allLessons() {
  const all = await db.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(PREFIX))
    .map(([, v]) => whole(v))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

// Notes on a whole course, under the same key as in courseTree: its courseId, or "name:" and its name.
const COURSE = "course:";
export const courseKey = (l) => l.courseId || `name:${l.course}`;
export const getCourseNotes = async (key) => (await db.get(COURSE + key))[COURSE + key] ?? null;
export const saveCourseNotes = (entry) => db.set({ [COURSE + entry.key]: entry });
export async function allCourseNotes() {
  return Object.entries(await db.get(null))
    .filter(([k]) => k.startsWith(COURSE))
    .map(([, v]) => v);
}

// What Lessonbook heard in a video is kept, so a closed panel or new notes never mean listening again.
const HEARD = "heard:";
export const getHeard = async (id) => ({ cues: [], complete: false, spoken: "", by: [], ...(await db.get(HEARD + id))[HEARD + id] });
export const saveHeard = (id, heard) => db.set({ [HEARD + id]: heard });

const cleanCues = (cues) => (Array.isArray(cues) ? cues : []).filter((c) => typeof c?.text === "string").map((c) => ({ t: Number.isFinite(c.t) ? c.t : null, text: c.text }));

/** Every lesson, and everything heard in videos. Your keys, programs and settings stay. */
export async function deleteAllLessons() {
  const keys = Object.keys(await db.get(null)).filter((k) => k.startsWith(PREFIX) || k.startsWith(HEARD) || k.startsWith(COURSE));
  await db.remove(keys);
}

export const backup = async () => JSON.stringify({ app: "lessonbook", version: 1, programs: (await getSettings()).programs, lessons: await allLessons(), courses: await allCourseNotes() }, null, 2);

/** Adds the lessons of a backup. A lesson that's already here stays as it is, so restoring can't erase newer work. */
export async function restore(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {}
  if (data?.app !== "lessonbook" || !Array.isArray(data.lessons)) throw new Error("This isn't a Lessonbook backup file.");
  const settings = await getSettings();
  const missing = cleanPrograms(data.programs).filter((p) => !settings.programs.some((x) => x.id === p.id));
  if (missing.length) await saveSettings({ ...settings, programs: [...settings.programs, ...missing] });
  for (const c of Array.isArray(data.courses) ? data.courses : []) {
    if (typeof c?.key === "string" && c.key && !(await getCourseNotes(c.key))) await saveCourseNotes({ key: c.key, name: String(c.name ?? ""), savedAt: String(c.savedAt ?? ""), notes: cleanCourseNotes(c.notes) });
  }
  const here = new Set((await allLessons()).map((l) => l.id));
  let added = 0;
  for (const l of data.lessons) {
    if (!/^https?:\/\//.test(l?.url)) continue;
    const id = lessonId(l.url);
    if (here.has(id)) continue;
    const savedAt = Number.isNaN(Date.parse(l.savedAt)) ? new Date().toISOString() : new Date(l.savedAt).toISOString();
    const text = (v) => (typeof v === "string" ? v : "");
    await saveLesson({ id, url: l.url, title: text(l.title) || l.url, program: text(l.program), courseId: text(l.courseId), course: text(l.course) || new URL(l.url).hostname, group: text(l.group), order: Number.isInteger(l.order) ? l.order : null, savedAt, from: text(l.from), heard: l.heard === true, heardBy: cleanHeardBy(l.heardBy), repaired: l.repaired === true, until: text(l.until), worth: text(l.worth), sent: false, text: text(l.text), cues: cleanCues(l.cues), notes: cleanNotes(l.notes), myNotes: text(l.myNotes), ideas: cleanIdeas(l.ideas), asked: cleanAsked(l.asked) });
    here.add(id);
    added++;
  }
  return added;
}
