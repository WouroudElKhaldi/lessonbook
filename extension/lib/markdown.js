import { transcriptText, writtenBy } from "./transcript.js";

const section = (title, body) => (body ? `## ${title}\n\n${body}\n` : "");
const bullets = (list) => list.map((x) => `- ${x}`).join("\n");
const page = (...parts) => `${parts.filter(Boolean).join("\n").trim()}\n`;
// a snippet can contain ``` itself, so the fence around it must be longer
const fence = (code) => {
  const ticks = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}\n${code}\n${ticks}`;
};

export const ideaMarkdown = (i) =>
  [
    `### ${i.topic}`,
    i.series && `**Series:** ${i.series}${i.part && `, part ${i.part}`}`,
    i.format && `**Format:** ${i.format}`,
    i.hook && `**Hook:** ${i.hook}`,
    i.theirWay && `**Their way (don't reuse it):** ${i.theirWay}`,
    `**My way:** ${i.myWay}`,
    i.why && `**Why it matters:** ${i.why}`,
    i.beats.map((b, n) => `${n + 1}. ${b}`).join("\n"),
    i.check && `**Check first:** ${i.check}`,
    i.status && i.status !== "idea" && `**Status:** ${i.status}${i.link ? ` · ${i.link}` : ""}${i.result ? ` · ${i.result}` : ""}`,
  ]
    .filter(Boolean)
    .join("\n\n");

/** One lesson, five files: what was said, the long explanation, the short one, study notes, and content ideas. */
export function lessonFiles({ title, url, course, group, savedAt, notes, myNotes, ideas, cues, text, heard, heardBy = [], until, worth, asked = [] }) {
  const top = (name) => `# ${title}: ${name}\n\n${[course, group].filter(Boolean).join(" › ")} · ${savedAt.slice(0, 10)} · ${url}\n${until && `\n> Only part of the video: ${until}.\n`}`;
  const { summary, study } = notes;
  const concepts = notes.concepts.map((c) =>
    [`### ${c.name}${c.time ? ` (${c.time})` : ""}`, c.explanation, c.why && `**Why it matters:** ${c.why}`, c.taught && `**How they explained it:** ${c.taught}`, c.unsure && `**Not sure I heard this right:** ${c.unsure}`]
      .filter(Boolean)
      .join("\n\n"),
  );
  const spoken = transcriptText(cues).split("\n").join("\n\n");
  return {
    "1 transcript.md": page(
      top("transcript"),
      section("What they say in the video", spoken && (heard ? `*Written down by a speech tool${heardBy.length ? ` ${writtenBy(heardBy)}` : ""}, so some words are wrong.*\n\n${spoken}` : spoken)),
      section("What is written on the page", text.replace(/^## /gm, "### ")),
    ),
    "2 explanation.md": page(
      top("the full explanation"),
      section("The big picture", notes.bigPicture),
      section("The concepts", concepts.join("\n\n")),
      section("How this person teaches", notes.teacher),
      section("Words", bullets(notes.terms.map((t) => `**${t.term}:** ${t.meaning}`))),
      section("Code and formulas", notes.code.map((c) => `${fence(c.snippet)}\n\n${c.meaning}`).join("\n\n")),
    ),
    "3 summary.md": page(
      top("summary"),
      summary.oneLine && `**${summary.oneLine}**\n`,
      section("Why it matters", summary.why),
      section("The points", summary.points.map((p, n) => `${n + 1}. **${p.point}.** ${p.detail}`).join("\n")),
      section("For example", summary.example),
      section("Do this now", summary.now.map((x) => `- [ ] ${x}`).join("\n")),
    ),
    "4 notes.md": page(
      top("notes"),
      section("Important", bullets(study.important.map((x) => `**${x.note}** ${x.why}`))),
      section("Easy to mix up", bullets(study.mixUps.map((x) => `People think: ${x.wrong}\n  In fact: ${x.right}`))),
      section("Remember", bullets(notes.remember)),
      section("What the lesson leaves out", bullets(study.missing.map((x) => `**${x.topic}** ${x.why}`))),
      section("Practice", study.practice.map((x) => `- [ ] ${x}`).join("\n")),
      section("Test me", notes.questions.map((q) => `**${q.q}**\n\n${q.a}`).join("\n\n")),
      section("Could interest other people", bullets(study.content.map((x) => `**${x.note}** ${x.use}`))),
      section("What I wrote", myNotes),
      section("Questions I asked", asked.map((x) => `**${x.q}**${x.time ? ` (${x.time})` : ""}\n\n${x.a}`).join("\n\n")),
    ),
    "5 content ideas.md": page(top("content ideas"), section("Is it worth posting?", worth), section("Ideas", ideas.map(ideaMarkdown).join("\n\n")), !worth && !ideas.length && "No content ideas for this lesson."),
  };
}

export const lessonMarkdown = (lesson) => Object.values(lessonFiles(lesson)).join("\n---\n\n");

/** The notes on a whole course, as one file. */
export function courseMarkdown({ name, savedAt, notes: n }) {
  return page(
    `# ${name}: the whole course\n\n${savedAt.slice(0, 10)}\n`,
    section("Overview", n.overview),
    section("Ideas that run through it", n.threads.map((t) => `### ${t.idea}\n\n${t.lessons.length ? `*${t.lessons.join(" → ")}*\n\n` : ""}${t.how}`).join("\n\n")),
    section("How the lessons connect", bullets(n.connections.map((c) => `**${c.from} → ${c.to}:** ${c.link}`))),
    section("What the course leaves out", bullets(n.gaps.map((g) => `**${g.topic}** ${g.why}`))),
    section("Test me on the whole course", n.questions.map((q) => `**${q.q}**\n\n${q.a}`).join("\n\n")),
  );
}
