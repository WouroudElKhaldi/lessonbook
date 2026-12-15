// The arithmetic of listening, without any browser in it.
export const RATE = 16_000; // what the speech model expects, in samples per second

/**
 * Which second of the video a sample belongs to. `marks` say where the video was at some samples, and how fast it
 * played, so the minutes stay right at x1.5, x2, or when you skip.
 */
export function videoTime(marks, sample) {
  const mark = marks.findLast((m) => m.sample <= sample) ?? marks[0];
  return Math.max(0, mark.t + ((sample - mark.sample) / RATE) * mark.speed);
}

/** Where to cut a long sound: the quietest tenth of a second near the end, so no word is cut in two. */
export function quietPoint(audio) {
  const step = RATE / 10;
  let best = { level: Number.POSITIVE_INFINITY, at: audio.length };
  for (let at = Math.max(0, audio.length - 5 * RATE); at + step <= audio.length; at += step) {
    const l = level(audio.subarray(at, at + step));
    if (l < best.level) best = { level: l, at: at + step / 2 };
  }
  return best.at;
}

export function level(audio) {
  let sum = 0;
  for (const x of audio) sum += x * x;
  return Math.sqrt(sum / (audio.length || 1));
}

/** Collects the sound and gives it back in pieces the model can read. */
export class Recorder {
  #longest;
  #pieces = [];
  #length = 0;
  #start = 0; // how many samples were already given back
  #marks = [];

  constructor(seconds = 25) {
    this.#longest = seconds * RATE;
  }

  mark({ t, speed }) {
    const sample = this.#start + this.#length;
    if (this.#marks.at(-1)?.sample === sample) this.#marks.pop();
    this.#marks.push({ sample, t, speed });
  }

  /** Returns a piece when there is enough sound, or nothing. */
  add(piece) {
    this.#pieces.push(piece);
    this.#length += piece.length;
    return this.#length >= this.#longest ? this.#take(quietPoint) : null;
  }

  rest() {
    return this.#length > RATE / 2 ? this.#take((audio) => audio.length) : null;
  }

  #take(where) {
    const all = new Float32Array(this.#length);
    let at = 0;
    for (const p of this.#pieces) {
      all.set(p, at);
      at += p.length;
    }
    const cut = where(all);
    const marks = this.#marks.map((m) => ({ ...m, sample: m.sample - this.#start }));
    this.#start += cut;
    this.#pieces = cut < all.length ? [all.slice(cut)] : [];
    this.#length = all.length - cut;
    const current = this.#marks.findLastIndex((m) => m.sample <= this.#start);
    this.#marks = this.#marks.slice(Math.max(0, current));
    const audio = all.slice(0, cut);
    return { audio, marks: marks.length ? marks : [{ sample: 0, t: 0, speed: 1 }], silent: level(audio) < 0.001 };
  }
}

/** Whisper sometimes gets stuck: "again again again again" becomes "again". */
export const unloop = (text) => text.replace(/(?<!\S)((?:\S+\s+){0,5}?\S+)(?:\s+\1){2,}(?!\S)/gu, "$1");

/**
 * The model may return 25 seconds of speech as one block. This gives every sentence its own time, by its place in
 * the block. `chunks` come from Whisper: { timestamp: [start, end], text }, and the last end can be missing.
 */
export function sentences(chunks, seconds) {
  return chunks.flatMap(({ timestamp: [start, end], text: raw }) => {
    const text = unloop(raw);
    const from = start ?? 0;
    const length = Math.max(0, (end ?? seconds) - from);
    let passed = 0;
    return (text.match(/[^.!?؟]+[.!?؟]*/gu) ?? [])
      .map((sentence) => {
        const at = from + (passed / text.length) * length;
        passed += sentence.length;
        return { at, text: sentence.trim() };
      })
      .filter((s) => s.text);
  });
}

/** The sound as a .wav file, 16 bits. */
export function wav(audio) {
  const view = new DataView(new ArrayBuffer(44 + audio.length * 2));
  const text = (at, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + audio.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // plain samples
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, audio.length * 2, true);
  for (let i = 0; i < audio.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 32767, true);
  return view.buffer;
}

/** Adds newly heard words. Hearing a part again replaces what was there. */
export function mergeCues(before, fresh) {
  if (!fresh.length) return before;
  const times = fresh.map((c) => c.t);
  const [from, to] = [Math.min(...times), Math.max(...times)];
  return [...before.filter((c) => c.t < from || c.t > to), ...fresh].sort((a, b) => a.t - b.t);
}
