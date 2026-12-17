// Takes a lesson out of the book, as a PDF, a Word file or Markdown.
import { docx } from "/book/docx.js";
import { PARTS } from "/book/parts.js";
import { h } from "/extension/lib/dom.js";
import { lessonMarkdown } from "/extension/lib/markdown.js";

/** The whole lesson on one page: every part, everything open. */
export function wholeLesson(l) {
  const empty = { "Content ideas": !l.worth && !l.ideas.length, Transcript: !l.cues.length && !l.text };
  const page = h(
    "article",
    { className: "whole" },
    h(
      "header",
      { className: "stack" },
      h("h1", { className: "title", dir: "auto" }, l.title),
      h("p", { className: "quiet", dir: "auto" }, [l.program.name, l.course, l.group].filter(Boolean).join(" › ")),
      h("p", { className: "quiet" }, l.url),
      l.until && h("p", { className: "quiet" }, `Only part of the video: ${l.until}.`),
    ),
    ...Object.keys(PARTS)
      .filter((name) => !empty[name])
      .map((name) => [name, PARTS[name](l).filter(Boolean)])
      .filter(([, content]) => content.length)
      .map(([name, content]) => h("div", { className: "page" }, h("h1", {}, name), ...content)),
  );
  for (const b of page.querySelectorAll("button")) b.parentElement.remove(); // "Open all" and its row
  for (const d of page.querySelectorAll("details")) d.open = true;
  return page;
}

async function pdf(l) {
  const res = await fetch("/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: l.id }) }).catch(() => null);
  if (res?.ok) return res.blob();
  const restart = "Close the book's black window, double-click OPEN-MY-BOOK, and try again.";
  throw new Error(res && res.status !== 404 ? (await res.json()).error : `The PDF wasn't made. ${restart}`);
}

/** The button's name, then what makes the file. */
export const FORMATS = {
  PDF: ["pdf", pdf],
  Word: ["docx", (l) => docx(wholeLesson(l))],
  Markdown: ["md", (l) => new Blob([lessonMarkdown(l)], { type: "text/markdown" })],
};

export async function exportLesson(l, format) {
  const [ending, make] = FORMATS[format];
  const name = l.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "lesson";
  const a = h("a", { href: URL.createObjectURL(await make(l)), download: `${name}.${ending}` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
