// Puts every lesson in your book: the small website in ../../book, on your own computer. Nothing leaves the computer.
import * as store from "./store.js";

export const BOOK = "http://127.0.0.1:4950";

/** What the book has, as { lesson id: version }. Null when the book is closed. */
export const bookHas = () =>
  fetch(`${BOOK}/have`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

async function versionOf(text) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Sends what is new or changed. Returns how many lessons, or null when the book is closed: they go the next time it opens. */
export async function fillBook() {
  await store.tidyCourses();
  const has = await bookHas();
  if (!has) return null;
  const { programs } = await store.getSettings();
  let count = 0;
  for (const { sent, ...lesson } of await store.allLessons()) {
    const { id = "", name = "", about = "" } = programs.find((p) => p.id === lesson.program) ?? {};
    const full = { ...lesson, program: { id, name, about } };
    const version = await versionOf(JSON.stringify(full));
    if (has[lesson.id] === version) continue;
    const res = await fetch(`${BOOK}/lessons`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, lesson: full }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Your book didn't take "${lesson.title}". ${(await res.json().catch(() => ({}))).error ?? ""}`);
    count++;
  }
  await sendCourses();
  await sendBackup().catch(console.error); // a backup that fails mustn't stop your lessons from coming in
  return count;
}

/** A full backup in the book's folder, my-lessons/backups, once a day and only when something changed. Removing the extension deletes your notes: this copy stays. */
async function sendBackup() {
  const last = await fetch(`${BOOK}/backup`, { signal: AbortSignal.timeout(5_000) }).then((r) => (r.ok ? r.json() : null));
  if (!last) return; // an older book, that doesn't keep backups
  const backup = await store.backup();
  if (last.version === (await versionOf(backup))) return;
  const res = await fetch(`${BOOK}/backup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: backup, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Your book didn't keep the backup. ${(await res.json().catch(() => ({}))).error ?? ""}`);
}

/** The notes on whole courses go too. */
async function sendCourses() {
  const has = await fetch(`${BOOK}/courses`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  for (const entry of await store.allCourseNotes()) {
    const version = await versionOf(JSON.stringify(entry));
    if (has[entry.key]?.version === version) continue;
    await fetch(`${BOOK}/courses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version, ...entry }), signal: AbortSignal.timeout(15_000) });
  }
}
