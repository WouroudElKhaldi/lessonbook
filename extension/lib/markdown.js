const section = (title, body) => (body ? `## ${title}\n\n${body}\n` : "");
// a snippet can contain ``` itself, so the fence around it must be longer
const fence = (code) => {
  const ticks = "`".repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}\n${code}\n${ticks}`;
};

export const ideaMarkdown = (i) =>
  [
    `### ${i.topic}`,
    i.hook && `**Hook:** ${i.hook}`,
    i.theirWay && `**Their way:** ${i.theirWay}`,
    `**My way:** ${i.myWay}`,
    i.why && `**Why it matters:** ${i.why}`,
    i.beats.map((b, n) => `${n + 1}. ${b}`).join("\n"),
    i.format && `**Format:** ${i.format}`,
    i.check && `**Check first:** ${i.check}`,
  ]
    .filter(Boolean)
    .join("\n\n");

export function lessonMarkdown({ title, url, course, group, savedAt, notes, myNotes, ideas }) {
  const concepts = notes.concepts.map((c) =>
    [`### ${c.name}${c.time ? ` (${c.time})` : ""}`, c.explanation, c.why && `**Why it matters:** ${c.why}`, c.taught && `**How they explained it:** ${c.taught}`]
      .filter(Boolean)
      .join("\n\n"),
  );
  return [
    `# ${title}\n\n${[course, group].filter(Boolean).join(" › ")} · ${savedAt.slice(0, 10)} · ${url}\n`,
    section("The big picture", notes.bigPicture),
    section("The concepts", concepts.join("\n\n")),
    section("How this person teaches", notes.teacher),
    section("Words", notes.terms.map((t) => `- **${t.term}:** ${t.meaning}`).join("\n")),
    section("Code and formulas", notes.code.map((c) => `${fence(c.snippet)}\n\n${c.meaning}`).join("\n\n")),
    section("Remember", notes.remember.map((r) => `- ${r}`).join("\n")),
    section("Test me", notes.questions.map((q) => `**${q.q}**\n\n${q.a}`).join("\n\n")),
    section("My notes", myNotes),
    section("My way", ideas.map(ideaMarkdown).join("\n\n")),
  ]
    .filter(Boolean)
    .join("\n");
}
