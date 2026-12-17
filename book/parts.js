// The five parts of a lesson, as pages to read.
import { h } from "/extension/lib/dom.js";
import { transcriptText, writtenBy } from "/extension/lib/transcript.js";

export const prose = (text) => h("p", { className: "prose", dir: "auto" }, text);
const list = (items, tag = "ul") => h(tag, { dir: "auto" }, items.map((i) => h("li", {}, i)));
const strong = (a, b) => h("span", {}, h("strong", {}, a), b ? ` ${b}` : "");
const section = (title, show, ...content) => show && h("section", {}, h("h2", {}, title), ...content);
const labelled = (label, text, className = "") => text && h("div", { className }, h("span", { className: "label" }, label), prose(text));
const foldable = (title, extra, ...content) => h("details", { className: "idea" }, h("summary", { dir: "auto" }, title, extra), h("div", { className: "stack" }, ...content));

/** Opens or closes every idea in the same section. */
function openAll() {
  const b = h("button", { type: "button", className: "plain" }, "Open all");
  b.addEventListener("click", () => {
    const all = [...b.closest("section").querySelectorAll(".idea")];
    const open = !all.every((d) => d.open);
    for (const d of all) d.open = open;
    b.textContent = open ? "Close all" : "Open all";
  });
  return h("div", { className: "row" }, b);
}

export const PARTS = {
  Summary: ({ notes: { summary: s, bigPicture } }) =>
    s.oneLine
      ? [
          h("p", { className: "one", dir: "auto" }, s.oneLine),
          s.why && prose(s.why),
          section("The points", s.points.length, list(s.points.map((p) => strong(`${p.point}.`, p.detail)), "ol")),
          labelled("For example", s.example, "taught"),
          section("Do this now", s.now.length, list(s.now)),
        ]
      : [prose(bigPicture || "This lesson has no summary yet. Take its notes again in Lessonbook.")],
  Explanation: ({ notes: n }) => [
    section("The big picture", n.bigPicture, prose(n.bigPicture)),
    section(
      "The ideas, one by one",
      n.concepts.length,
      openAll(),
      ...n.concepts.map((c) =>
        foldable(c.name, c.time && h("span", { className: "quiet" }, c.time), prose(c.explanation), labelled("Why it matters", c.why), labelled("How they explained it", c.taught, "taught"), labelled("Not sure I heard this right", c.unsure)),
      ),
    ),
    section("How this person teaches", n.teacher, prose(n.teacher)),
    section("Words", n.terms.length, h("dl", { dir: "auto" }, n.terms.map((t) => h("div", {}, h("dt", {}, t.term), h("dd", {}, t.meaning))))),
    section("Code and formulas", n.code.length, ...n.code.map((c) => h("div", { className: "stack" }, h("pre", { tabIndex: 0 }, c.snippet), prose(c.meaning)))),
  ],
  Notes: ({ notes: { study: s, remember, questions }, myNotes, asked = [] }) => [
    section("What I think", myNotes, prose(myNotes)),
    section("Questions I asked", asked.length, ...asked.map((x) => foldable(x.q, x.time && h("span", { className: "quiet" }, x.time), ...x.a.split(/\n\s*\n/).map(prose)))),
    section("Important", s.important.length, list(s.important.map((x) => strong(x.note, x.why)))),
    section("Easy to mix up", s.mixUps.length, ...s.mixUps.map((x) => h("div", { className: "taught stack" }, labelled("People think", x.wrong), labelled("In fact", x.right)))),
    section("Remember", remember.length, list(remember)),
    section("What the lesson leaves out", s.missing.length, list(s.missing.map((x) => strong(x.topic, x.why)))),
    section("Practice", s.practice.length, list(s.practice, "ol")),
    section("Test me", questions.length, ...questions.map((q) => foldable(q.q, "", prose(q.a)))),
  ],
  "Content ideas": ({ worth, ideas }) => [
    section("Is it worth posting?", worth, prose(worth)),
    ...ideas.map((i) =>
      foldable(
        i.topic,
        h("span", { className: "quiet" }, [i.status === "posted" ? "Posted" : i.status === "draft" ? "Draft" : "", i.format, i.series && `${i.series}${i.part && `, part ${i.part}`}`].filter(Boolean).join(" · ")),
        labelled("Hook", i.hook),
        labelled("My way", i.myWay, "taught"),
        i.beats.length > 0 && list(i.beats, "ol"),
        labelled("Their way (don't reuse it)", i.theirWay),
        labelled("Why it matters", i.why),
        labelled("Check first", i.check),
        labelled("How it did", i.result),
        i.link && h("a", { href: i.link, target: "_blank", rel: "noreferrer" }, "See the post"),
      ),
    ),
    !worth && !ideas.length && prose("No content ideas for this lesson."),
  ],
  Transcript: ({ cues, text, heard, heardBy = [] }) => [
    section("What they say in the video", cues.length, heard && h("p", { className: "quiet" }, `Written down by a speech tool${heardBy.length ? ` ${writtenBy(heardBy)}` : ""}, so some words are wrong.`), ...transcriptText(cues).split("\n").map(prose)),
    section("What is written on the page", text, prose(text)),
    !cues.length && !text && prose("The transcript wasn't saved for this lesson."),
  ],
};
