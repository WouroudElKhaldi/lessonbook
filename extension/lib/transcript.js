const STAMP = String.raw`(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d{1,3})?`;
const ONLY_TIME = new RegExp(`^[\\[(]?${STAMP}[\\])]?$`);
const STARTS_WITH_TIME = new RegExp(`^[\\[(]?${STAMP}[\\])]?[\\s:–-]+(.+)$`);
const ARROW = new RegExp(`^${STAMP}\\s*-->`);
// YouTube writes the time again in words, for screen readers: "1 minute, 5 seconds"
const SPOKEN_TIME = /^(\d+ (hours?|minutes?|seconds?)(, )?)+$/;

const toSeconds = ([, h, m, s]) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s);

export function clock(seconds) {
  const s = Math.floor(seconds);
  const mmss = `${Math.floor((s % 3600) / 60)}:${String(s % 60).padStart(2, "0")}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mmss.padStart(5, "0")}` : mmss;
}

export function parseClock(text) {
  const m = ONLY_TIME.exec(String(text ?? "").trim());
  return m ? toSeconds(m) : null;
}

/** Reads .srt, .vtt, transcripts copied from a page, or plain text. Lines without any time get `t: null`. */
export function parseTranscript(raw) {
  const cues = [];
  let t = null;
  for (const line of String(raw).replace(/^﻿/, "").split(/\r?\n/).map((l) => l.trim())) {
    if (!line || line.startsWith("WEBVTT") || /^\d+$/.test(line) || SPOKEN_TIME.test(line)) continue;
    const alone = ARROW.exec(line) || ONLY_TIME.exec(line);
    if (alone) {
      t = toSeconds(alone);
      continue;
    }
    const inline = STARTS_WITH_TIME.exec(line);
    if (inline) t = toSeconds(inline);
    cues.push({ t, text: (inline ? inline[4] : line).replace(/<[^>]+>/g, "") });
  }
  return cues;
}

/** One line per ~20 seconds, so the AI can point at a moment without a time on every few words. */
export function transcriptText(cues, every = 20) {
  const lines = [];
  let start = null;
  let last = "";
  for (const { t, text } of cues) {
    if (text === last) continue; // rolling captions repeat themselves
    last = text;
    if (!lines.length || t === null || start === null || t - start >= every || t < start) {
      lines.push(t === null ? text : `[${clock(t)}] ${text}`);
      start = t;
    } else lines[lines.length - 1] += ` ${text}`;
  }
  return lines.join("\n");
}

/** Who turned the speech into text: "on Groq", "on your computer", or both. "" for captions. */
export function writtenBy(by = []) {
  const names = { groq: "on Groq", local: "on your computer" };
  return by.map((b) => names[b]).filter(Boolean).join(" and ");
}

/** Some players only load the captions of the part you watched. A quiet minute at the end is normal. */
export function isPartial(cues, duration) {
  const last = cues.findLast((c) => c.t !== null);
  return Boolean(duration && last) && duration - last.t > 60 && last.t / duration < 0.8;
}

/** Splits long text at line ends. A single line longer than the limit is cut. */
export function splitText(text, limit = 24_000) {
  const parts = [];
  let part = "";
  for (const line of text.split("\n").flatMap((l) => l.match(new RegExp(`[^]{1,${limit}}`, "g")) || [""])) {
    if (part && part.length + line.length + 1 > limit) {
      parts.push(part);
      part = "";
    }
    part += (part ? "\n" : "") + line;
  }
  if (part.trim()) parts.push(part);
  return parts;
}
