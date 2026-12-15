import { askJson } from "./ai.js";
import { ideasMessage, ideasPrompt, overviewPrompt, partMessage, partPrompt } from "./prompts.js";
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
  concepts: shape(n?.concepts, ["name", "time", "explanation", "why", "taught"], ["name", "explanation"]).map((c) => ({
    ...c,
    time: parseClock(c.time) === null ? "" : c.time,
  })),
  terms: shape(n?.terms, ["term", "meaning"], ["term", "meaning"]),
  code: shape(n?.code, ["snippet", "meaning"], ["snippet"]),
  remember: list(n?.remember).map(str).filter(Boolean),
  questions: shape(n?.questions, ["q", "a"], ["q", "a"]),
});

export const cleanIdeas = (ideas) =>
  shape(ideas, ["topic", "theirWay", "myWay", "why", "hook", "format", "check"], ["topic", "myWay"]).map((idea, i) => ({
    ...idea,
    beats: list(list(ideas).filter((x) => str(x?.topic) && str(x?.myWay))[i].beats).map(str).filter(Boolean),
  }));

/** The AI may invent a minute. Keep it only if it's inside the video, and move it to a moment that exists. */
function realTime(time, cues) {
  const wanted = parseClock(time);
  const times = cues.map((c) => c.t).filter((t) => t !== null);
  if (wanted === null || !times.length || wanted > times.at(-1) + 20) return "";
  return clock(times.reduce((best, t) => (Math.abs(t - wanted) < Math.abs(best - wanted) ? t : best)));
}

/** Lesson in, notes out: every part gets its own detailed notes, then one last question ties them together. */
export async function takeNotes({ title, text, cues, heard = false, settings, signal, onStep = () => {}, ask = askJson }) {
  const parts = [
    ...splitText(transcriptText(cues)).map((t) => ({ kind: "video", text: t })),
    ...splitText(text).map((t) => ({ kind: "page", text: t })),
  ];
  const { key, model, lang } = settings;
  const all = { concepts: [], terms: [], code: [] };

  for (const [i, part] of parts.entries()) {
    onStep(parts.length > 1 ? `Understanding the lesson, part ${i + 1} of ${parts.length}` : "Understanding the lesson");
    const user = partMessage({ title, ...part, index: i + 1, total: parts.length, known: all.concepts.map((c) => c.name), heard });
    const found = cleanNotes(await ask({ key, model, signal, system: partPrompt(lang), user }));
    all.concepts.push(...found.concepts.map((c) => ({ ...c, time: part.kind === "video" ? realTime(c.time, cues) : "" })));
    all.terms.push(...found.terms.filter((t) => !all.terms.some((x) => x.term.toLowerCase() === t.term.toLowerCase())));
    all.code.push(...found.code);
  }
  if (!all.concepts.length) throw new Error("I couldn't find anything to learn on this page. Is the lesson open?");

  onStep("Putting it together");
  const overview = await ask({ key, model, signal, system: overviewPrompt(lang), user: `Lesson: ${title}\n\n<notes>\n${JSON.stringify(all)}\n</notes>` });
  return cleanNotes({ ...overview, ...all });
}

export async function findIdeas({ lesson, settings, signal, ask = askJson }) {
  const { key, model, lang, voice } = settings;
  const answer = await ask({ key, model, signal, system: ideasPrompt(lang, voice), user: ideasMessage(lesson) });
  const ideas = cleanIdeas(answer.ideas);
  if (!ideas.length) throw new Error("No ideas came back this time. Try again.");
  return ideas;
}
