// The long jobs: listening to a video, writing its notes, finding more ideas. They run in worker.html, not in the panel.
// Each one returns what to tell you at the end.
import { call } from "./background-call.js";
import { fillBook } from "./book.js";
import { arabicHint, groqEngine, localEngine, pageWords, usesGroq } from "./engines.js";
import { sendLessons } from "./folder.js";
import { listen } from "./listen.js";
import { courseNotes, findIdeas, needsRepair, repairCues, takeNotes } from "./notes.js";
import { courseTree, placeLesson } from "./place.js";
import { mergeCues } from "./sound.js";
import * as store from "./store.js";
import { readFile } from "./file.js";
import { readSound } from "./stream.js";
import { clock, isPartial } from "./transcript.js";

/** How far we got in the video, when it isn't all of it: "17:40 of 38:12". */
function reachedOnly({ cues, duration, heard, complete }) {
  const last = cues.findLast((c) => c.t !== null);
  const cut = heard ? !complete : isPartial(cues, duration);
  return cut && last ? `${clock(last.t)}${duration ? ` of ${clock(duration)}` : ""}` : "";
}

async function toFolder() {
  const inBook = await fillBook();
  const folder = await sendLessons();
  if (folder) return `Saved in your folder: ${folder}`;
  return inBook ? "Your notes are ready, and they're in your book." : "Your notes are ready.";
}

/** You may have written in "What I think" while this was running, so the ideas go into the newest version. */
async function saveIdeas(id, { ideas, worth }) {
  const now = await store.getLesson(id);
  if (now) await store.saveLesson({ ...now, ideas: [...ideas, ...now.ideas], worth, sent: false });
}

/** What you posted, from every lesson: new ideas learn from how it did. */
const postedIdeas = async () => (await store.allLessons()).flatMap((l) => l.ideas.filter((i) => i.status === "posted"));

export async function write({ page, signal, on }) {
  if (!page.cues.length && page.text.length < 200) throw new Error("There's almost no text on this page, and no captions. Open a lesson, or paste its transcript.");
  const place = placeLesson(page);
  const settings = await store.getSettings();
  const program = settings.programs.find((p) => p.id === page.program);
  const id = store.lessonId(page.url);
  const before = await store.getLesson(id);
  let ideas = null;
  const until = reachedOnly(page);
  const mistaken = Boolean(page.heard) && needsRepair(page.cues);
  const repaired = mistaken ? await repairCues({ ...page, title: place.title, program, settings, signal, onStep: (note) => on.state({ step: "writing", note }) }) : { cues: page.cues };
  if (repaired.problem) throw repaired.problem;
  const { cues } = repaired;
  const notes = await takeNotes({
    ...page,
    cues,
    program,
    title: place.title,
    settings,
    signal,
    onStep: (note) => on.state({ step: "writing", note }),
    onConcepts: (concepts) => {
      const soFar = { title: place.title, notes: { concepts }, myNotes: before?.myNotes ?? "", ideas: before?.ideas ?? [] };
      if (program?.content) ideas = postedIdeas().then((posted) => findIdeas({ lesson: soFar, program, settings, signal, posted })).catch((problem) => ({ problem }));
    },
  });
  const sameCourse = (await store.allLessons()).find((l) => place.courseId && l.courseId === place.courseId);
  const newest = await store.getLesson(id); // changed while the notes were made?
  await store.saveLesson({
    ...place,
    id,
    url: page.url,
    title: newest?.title || place.title,
    program: page.program ?? "",
    course: newest?.course || sameCourse?.course || place.course,
    group: newest?.group || place.group,
    savedAt: new Date().toISOString(),
    from: [page.cues.length && "the video's words", page.text && "the page's text"].filter(Boolean).join(" and "),
    notes,
    heard: Boolean(page.heard),
    heardBy: page.heard ? store.cleanHeardBy(page.heardBy) : [],
    until,
    cues,
    repaired: mistaken,
    text: page.text,
    myNotes: newest?.myNotes ?? "", // taking notes again never erases what you wrote
    ideas: newest?.ideas ?? [],
    worth: newest?.worth ?? "",
    sent: false,
  });
  await store.tidyCourses({ ...place, modules: page.modules });
  on.saved(id);
  if (ideas) on.state({ note: "The notes are ready. Looking for content ideas" });
  const found = await ideas;
  if (found?.ideas) await saveIdeas(id, found);
  on.saved(id);
  const done = await toFolder(); // the rest is worth keeping, even without ideas
  if (found?.problem) throw found.problem;
  return done;
}

/** Corrects the transcript of lessons you already have, and writes their notes again from it. What you wrote and your ideas stay. */
export async function repair({ ids, signal, on }) {
  const settings = await store.getSettings();
  for (const [n, id] of ids.entries()) {
    const lesson = await store.getLesson(id);
    if (!lesson) continue;
    const program = settings.programs.find((p) => p.id === lesson.program);
    const onStep = (note) => on.state({ note: ids.length > 1 ? `Lesson ${n + 1} of ${ids.length}. ${note}` : note });
    const { cues, problem } = await repairCues({ ...lesson, program, settings, signal, onStep });
    if (problem) throw problem;
    const notes = await takeNotes({ ...lesson, program, cues, settings, signal, onStep });
    const now = await store.getLesson(id);
    if (now) await store.saveLesson({ ...now, cues, notes, repaired: true, sent: false });
    on.saved(id);
  }
  return toFolder();
}

/** Notes on a whole course, from the notes of its lessons. */
export async function course({ key, signal, on }) {
  on.state({ note: "Reading the whole course" });
  const settings = await store.getSettings();
  const lessons = (await store.allLessons()).filter((l) => store.courseKey(l) === key);
  const [tree] = courseTree(lessons);
  if (!tree) throw new Error("This course has no lessons anymore.");
  const inOrder = tree.groups.flatMap((g) => g.lessons);
  const notes = await courseNotes({ name: tree.name, program: settings.programs.find((p) => p.id === inOrder[0].program), lessons: inOrder, settings, signal });
  await store.saveCourseNotes({ key, name: tree.name, savedAt: new Date().toISOString(), notes });
  on.saved("");
  await fillBook().catch(() => null);
  return "The notes on the whole course are ready.";
}

export async function moreIdeas({ id, signal, on }) {
  on.state({ note: "Looking for your own way to tell it" });
  const settings = await store.getSettings();
  const lesson = await store.getLesson(id);
  await saveIdeas(id, await findIdeas({ lesson, program: settings.programs.find((p) => p.id === lesson.program), settings, signal, posted: await postedIdeas() }));
  on.saved(id);
  return toFolder();
}

/** Listens to the video in its tab, then writes the notes. */
export async function hear({ page, options, signal, on }) {
  const id = store.lessonId(page.url);
  const settings = await store.getSettings();
  const before = await store.getHeard(id);
  const same = before.spoken === options.spoken;
  let cues = same ? before.cues : []; // words heard in the wrong language are no use
  const onGroq = usesGroq(options, settings);
  const by = store.cleanHeardBy([...(same ? before.by : []), onGroq ? "groq" : "local"]);
  let saving = Promise.resolve();
  const keep = (complete) => {
    const heard = { cues, complete, spoken: options.spoken, by };
    saving = saving.then(() => store.saveHeard(id, heard));
    return saving;
  };
  const engine = onGroq
    ? groqEngine({
        key: settings.groqKey,
        language: options.spoken,
        hint: options.spoken === "ar" ? arabicHint(pageWords(placeLesson(page).title, page.text)) : "",
        onWait: (s) => on.state({ wait: s > 20 ? Math.ceil(s / 60) : 0 }),
        onUsed: (s) => store.addGroqUse(s).catch(console.error),
      })
    : localEngine({ language: options.spoken, onLoading: ({ loaded, total }) => on.state({ step: "loading", loaded, total }) });
  const how = options.file ? readFile : options.quick ? readSound : listen;
  const result = await how({
    tabId: page.tabId,
    frameId: page.videoFrame,
    from: cues.at(-1)?.t ?? 0,
    options,
    engine,
    signal,
    sameLesson: async () => {
      const address = await call("address", page.tabId).catch(() => "");
      return Boolean(address) && store.lessonId(address) === id;
    },
    onControls: on.controls,
    onCues: (fresh) => {
      cues = mergeCues(cues, fresh);
      on.state({ words: cues.slice(-2).map((c) => c.text).join(" ") });
      keep(false).catch(console.error);
    },
    onState: on.state,
  }).catch((e) => {
    if (!e.gpu) throw e;
    // the big speech model needs a graphics chip this computer doesn't have: Groq can do it, if you agree
    throw Object.assign(new Error(`This computer's graphics chip can't turn this language into text. ${settings.groqKey ? "Groq can: the sound would be sent to Groq." : "Add a free Groq key in Settings, then listen again: Groq does it on its own computers."}`), {
      retry: settings.groqKey ? { engine: "groq" } : null,
    });
  });
  await keep(result.complete);
  if (!cues.length) throw new Error(options.file ? "I didn't hear anyone speak in this file. Check that it has sound." : "I didn't hear anyone speak. Check that the video has sound, then try again.");
  const { complete, why } = result;
  if (!complete && why !== "you") {
    const reason = why === "sound" ? "Chrome stopped giving me the sound" : "the lesson's tab was closed or changed";
    throw new Error(`I only reached ${clock(result.t)}${result.duration ? ` of ${clock(result.duration)}` : ""}, because ${reason}. What I heard is saved. Open the lesson again, click the Lessonbook icon, then “Take notes from this page” to continue.`);
  }
  return write({ page: { ...page, cues, heard: true, heardBy: by, complete }, signal, on });
}
