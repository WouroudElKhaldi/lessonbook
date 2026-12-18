// Flashcards from the notes you already have, shown again just before you'd forget them (spaced repetition, like SM-2).
// No browser and no server in here, so the tests can use it too.

const DAY = 86_400_000;
const firstParagraph = (text) => text.split(/\n\s*\n/)[0];

/** Every card of a lesson: its questions, its words, what people mix up, and each idea. */
export function lessonCards(l) {
  const n = l.notes;
  const card = (kind, front, back) => ({ id: `${l.id}|${kind}|${front}`, lesson: l.id, kind, front, back });
  const all = [
    ...n.questions.map((q) => card("question", q.q, q.a)),
    ...n.terms.map((t) => card("word", t.term, t.meaning)),
    ...n.study.mixUps.map((m) => card("mix-up", `True or not? ${m.wrong}`, m.right)),
    ...n.concepts.map((c) => card("idea", `Explain: ${c.name}`, [firstParagraph(c.explanation), c.why].filter(Boolean).join("\n\n"))),
  ];
  return [...new Map(all.filter((c) => c.front.trim() && c.back.trim()).map((c) => [c.id, c])).values()]; // the same word twice is one card
}

export const GRADES = ["again", "hard", "good", "easy"];

/** What happens to a card after you answer: when it comes back, and how fast the gaps grow. */
export function nextReview(state, grade, now = Date.now()) {
  const s = { interval: 0, ease: 2.5, reps: 0, ...state };
  if (grade === "again") return { interval: 0, ease: Math.max(1.3, s.ease - 0.2), reps: 0, due: now + 10 * 60_000 };
  let interval;
  let ease = s.ease;
  if (grade === "hard") {
    interval = Math.max(1, Math.round(s.interval * 1.2));
    ease = Math.max(1.3, ease - 0.15);
  } else if (grade === "good") interval = s.reps === 0 ? 1 : s.reps === 1 ? 3 : Math.round(s.interval * ease);
  else {
    interval = s.reps === 0 ? 3 : Math.round(Math.max(1, s.interval) * ease * 1.3);
    ease += 0.15;
  }
  return { interval, ease: Math.round(ease * 100) / 100, reps: s.reps + 1, due: now + interval * DAY };
}

/** "10 min", "1 day", "3 days", "2 months": when the card comes back. */
export function after(state, now = Date.now()) {
  const minutes = Math.round((state.due - now) / 60_000);
  if (minutes < 60 * 20) return `${Math.max(1, minutes)} min`;
  const days = Math.round(minutes / 1440);
  if (days < 45) return days === 1 ? "1 day" : `${days} days`;
  return `${Math.round(days / 30)} months`;
}

/** The cards to see now: the ones that are due, oldest first, then up to `fresh` new ones in the lessons' order. */
export function toReview(cards, progress, { now = Date.now(), fresh = 20 } = {}) {
  const due = cards.filter((c) => progress[c.id] && progress[c.id].due <= now).sort((a, b) => progress[a.id].due - progress[b.id].due);
  const unseen = cards.filter((c) => !progress[c.id]).slice(0, fresh);
  return [...due, ...unseen];
}

/** Only what a saved card can be: numbers in their range. */
export function cleanProgress(state) {
  const num = (v, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
  const s = { interval: num(state?.interval, 0, 36_500), ease: num(state?.ease, 1.3, 5), reps: num(state?.reps, 0, 10_000), due: num(state?.due, 0, 8.64e15) };
  return Object.values(s).includes(null) ? null : s;
}
