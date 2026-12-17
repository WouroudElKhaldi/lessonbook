import { askJson } from "./ai.js";
import { pageTitles, pageWords } from "./engines.js";
import { about, askMessage, askPrompt, courseMessage, coursePrompt, ideasMessage, ideasPrompt, overviewPrompt, partMessage, partPrompt, repairMessage, repairPrompt, studyPrompt } from "./prompts.js";
import { clock, parseClock, splitText, transcriptText } from "./transcript.js";

// What comes back from an AI (or from a backup file) can have any shape, so everything passes through here.
const str = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const list = (v) => (Array.isArray(v) ? v : []);
const shape = (v, fields, needed) =>
  list(v)
    .map((item) => Object.fromEntries(fields.map((f) => [f, str(item?.[f])])))
    .filter((item) => needed.every((f) => item[f]));

export const cleanNotes = (n) => ({
  bigPicture: str(n?.bigPicture),
  teacher: str(n?.teacher),
  concepts: shape(n?.concepts, ["name", "time", "explanation", "why", "taught", "unsure"], ["name", "explanation"]).map((c) => ({
    ...c,
    time: parseClock(c.time) === null ? "" : c.time,
  })),
  terms: shape(n?.terms, ["term", "meaning"], ["term", "meaning"]),
  code: shape(n?.code, ["snippet", "meaning"], ["snippet"]),
  remember: list(n?.remember).map(str).filter(Boolean),
  questions: shape(n?.questions, ["q", "a"], ["q", "a"]),
  summary: {
    oneLine: str(n?.summary?.oneLine),
    why: str(n?.summary?.why),
    points: shape(n?.summary?.points, ["point", "detail"], ["point"]),
    example: str(n?.summary?.example),
    now: list(n?.summary?.now).map(str).filter(Boolean),
  },
  study: {
    important: shape(n?.study?.important, ["note", "why"], ["note"]),
    mixUps: shape(n?.study?.mixUps, ["wrong", "right"], ["wrong", "right"]),
    missing: shape(n?.study?.missing, ["topic", "why"], ["topic"]),
    practice: list(n?.study?.practice).map(str).filter(Boolean),
    content: shape(n?.study?.content, ["note", "use"], ["note"]),
  },
});

/** The questions you asked about a lesson, with their answers. */
export const cleanAsked = (asked) =>
  shape(asked, ["q", "a", "time"], ["q", "a"]).map((x, i) => ({ ...x, time: parseClock(x.time) === null ? "" : x.time, inLesson: list(asked).filter((y) => str(y?.q) && str(y?.a))[i].inLesson !== false }));

/** What you did with an idea: nothing yet, a draft, or posted, with its link and how it did. */
export const IDEA_STATUS = ["idea", "draft", "posted"];

export const cleanIdeas = (ideas) =>
  shape(ideas, ["topic", "series", "part", "theirWay", "myWay", "why", "hook", "format", "check", "status", "link", "result"], ["topic", "myWay"]).map((idea, i) => ({
    ...idea,
    status: IDEA_STATUS.includes(idea.status) ? idea.status : "idea",
    link: /^https?:\/\//.test(idea.link) ? idea.link : "",
    beats: list(list(ideas).filter((x) => str(x?.topic) && str(x?.myWay))[i].beats).map(str).filter(Boolean),
  }));

/** The AI may invent a minute. Keep it only if it's inside the video, and move it to a moment that exists. */
function realTime(time, cues) {
  const wanted = parseClock(time);
  const times = cues.map((c) => c.t).filter((t) => t !== null);
  if (wanted === null || !times.length || wanted > times.at(-1) + 20) return "";
  return clock(times.reduce((best, t) => (Math.abs(t - wanted) < Math.abs(best - wanted) ? t : best)));
}

/** The video and the page often teach the same idea. One entry per idea, with what each of them adds. */
export function mergeConcepts(concepts) {
  const merged = new Map();
  for (const c of concepts) {
    const name = c.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const same = merged.get(name);
    if (!same) {
      merged.set(name, { ...c });
      continue;
    }
    for (const key of ["explanation", "why", "taught", "unsure"]) if (c[key] && !same[key].includes(c[key])) same[key] = [same[key], c[key]].filter(Boolean).join("\n\n");
    same.time ||= c.time;
  }
  return [...merged.values()];
}

/** Speech tools are weak in Arabic mixed with English. The other languages come out right. */
export const needsRepair = (cues) => /\p{Script=Arabic}/u.test(cues.map((c) => c.text).join(" "));

const LINES = 60; // at once: more, and the AI starts to skip some

/** Corrects the words a speech tool misheard, line by line, so every line keeps its time. What can't be corrected stays as it was. */
export async function repairCues({ title, program, text, cues, settings, signal, onStep = () => {}, ask = askJson }) {
  const { key, model } = settings;
  const heard = cues.filter((c, i) => c.text !== cues[i - 1]?.text);
  const parts = [];
  for (let i = 0; i < heard.length; i += LINES) parts.push(heard.slice(i, i + LINES));
  let done = 0;
  let problem = null;
  const step = () => onStep(`Correcting what I misheard, ${done} of ${parts.length} parts done`);
  step();
  const fixed = await Promise.all(
    parts.map(async (part, n) => {
      const before = heard.slice(Math.max(0, n * LINES - 4), n * LINES).map((c) => c.text).join(" ");
      const user = repairMessage({ title, program, text, words: pageWords(title, text), before, lines: part.map((c) => c.text) });
      try {
        const { lines } = await ask({ key, model, signal, system: repairPrompt, user });
        return part.map((c, i) => {
          const line = lines?.[i];
          // much longer than what was heard: that's a story, not a correction
          return typeof line === "string" && line.length <= c.text.length * 2 + 40 ? { ...c, text: line.trim() } : c;
        });
      } catch (e) {
        signal?.throwIfAborted();
        problem = e;
        return part;
      } finally {
        done++;
        step();
      }
    }),
  );
  const result = fixed.flat().filter((c) => c.text);
  return { cues: result.length ? result : cues, problem };
}

/** Lesson in, notes out: every part gets its own detailed notes, then one last question ties them together. */
export async function takeNotes({ title, program, text, cues, heard = false, settings, signal, onStep = () => {}, onConcepts = () => {}, ask = askJson }) {
  const parts = [
    ...splitText(transcriptText(cues)).map((t) => ({ kind: "video", text: t })),
    ...splitText(text).map((t) => ({ kind: "page", text: t })),
  ];
  const { key, model, lang } = settings;
  const all = { concepts: [], terms: [], code: [] };

  // every part at the same time: a long lesson takes about as long as a short one
  let done = 0;
  const step = () => onStep(parts.length > 1 ? `Understanding the lesson, ${done} of ${parts.length} parts done` : "Understanding the lesson");
  step();
  const answers = await Promise.all(parts.map(async (part, i) => {
    const user = partMessage({ title, program, ...part, index: i + 1, total: parts.length, titles: parts.length > 1 ? pageTitles(text) : [], heard, words: pageWords(title, text) });
    const found = cleanNotes(await ask({ key, model, signal, system: partPrompt(lang), user }));
    done++;
    step();
    return found;
  }));
  for (const [i, found] of answers.entries()) {
    const part = parts[i];
    all.concepts.push(...found.concepts.map((c) => ({ ...c, time: part.kind === "video" ? realTime(c.time, cues) : "" })));
    all.terms.push(...found.terms.filter((t) => !all.terms.some((x) => x.term.toLowerCase() === t.term.toLowerCase())));
    all.code.push(...found.code);
  }
  if (!all.concepts.length) throw new Error("I couldn't find anything to learn on this page. Is the lesson open?");

  all.concepts = mergeConcepts(all.concepts);
  onConcepts(all.concepts); // what doesn't need the rest can start now
  onStep("Putting it together");
  const user = `${about(program)}Lesson: ${title}\n\n<notes>\n${JSON.stringify(all)}\n</notes>`;
  const [overview, { summary, study }] = await Promise.all([overviewPrompt, studyPrompt].map((prompt) => ask({ key, model, signal, system: prompt(lang), user })));
  return cleanNotes({ ...overview, summary, study, ...all });
}

/** `posted`: the ideas you already posted, from every lesson, so new ones learn from how they did. */
export async function findIdeas({ lesson, program, settings, signal, posted = [], ask = askJson }) {
  const { key, model, lang, voice } = settings;
  const answer = await ask({ key, model, signal, system: ideasPrompt(lang, voice), user: ideasMessage({ ...lesson, program, posted }) });
  const ideas = cleanIdeas(answer.ideas);
  const reason = str(answer.reason);
  if (!ideas.length && !reason) throw new Error("No ideas came back this time. Try again.");
  return { ideas, worth: reason }; // no ideas at all is a possible answer
}

/** Answers a question from the lesson's own words, with the minute where it's said. */
export async function askLesson({ lesson, program, settings, question, signal, ask = askJson }) {
  const { key, model, lang } = settings;
  const answer = await ask({ key, model, signal, system: askPrompt(lang), user: askMessage({ ...lesson, program, asked: lesson.asked ?? [], question }) });
  const a = str(answer.answer);
  if (!a) throw new Error("No answer came back this time. Ask again.");
  return { q: question, a, time: realTime(str(answer.time), lesson.cues), inLesson: answer.inLesson !== false };
}

export const cleanCourseNotes = (n) => ({
  overview: str(n?.overview),
  threads: shape(n?.threads, ["idea", "how"], ["idea"]).map((t, i) => ({ ...t, lessons: list(list(n.threads).filter((x) => str(x?.idea))[i].lessons).map(str).filter(Boolean) })),
  connections: shape(n?.connections, ["from", "to", "link"], ["from", "to", "link"]),
  gaps: shape(n?.gaps, ["topic", "why"], ["topic"]),
  questions: shape(n?.questions, ["q", "a"], ["q", "a"]),
});

/** One look at all the lessons of a course, in order: what ties them together, and what's missing. */
export async function courseNotes({ name, program, lessons, settings, signal, ask = askJson }) {
  const { key, model, lang } = settings;
  const ready = lessons.filter((l) => l.notes.summary.oneLine);
  if (ready.length < 2) throw new Error("A course needs at least two lessons with notes for this.");
  const notes = cleanCourseNotes(await ask({ key, model, signal, system: coursePrompt(lang), user: courseMessage({ name, program, lessons: ready }) }));
  if (!notes.overview) throw new Error("The course notes came back empty. Try again.");
  return notes;
}
