// Two ways to turn speech into text. Both have `ready()`, `hear(audio)` and `stop()`, and `longest` in seconds.
import { RATE, sentences, wav } from "./sound.js";

/** Whisper inside the browser: private and free. */
export function localEngine({ language, onLoading }) {
  const worker = new Worker(new URL("./listen-worker.js", import.meta.url), { type: "module" });
  const jobs = new Map();
  let next = 0;
  const failAll = (message, gpu = false) => {
    for (const job of jobs.values()) job.reject(Object.assign(new Error(message), { gpu }));
    jobs.clear();
  };
  worker.onmessage = ({ data }) => {
    if (data.type === "loading") return onLoading(data);
    if (data.type === "failed") return failAll(`The speech tool stopped: ${data.message}`, data.code === "gpu");
    jobs.get(data.id)?.resolve(data.segments);
    jobs.delete(data.id);
  };
  worker.onerror = (e) => failAll(`The speech tool couldn't start. Is extension/vendor there? (npm run vendor) ${e.message || ""}`);
  const send = (audio) =>
    new Promise((resolve, reject) => {
      const id = next++;
      jobs.set(id, { resolve, reject });
      worker.postMessage({ id, audio, language }, audio ? [audio.buffer] : []);
    });
  // Whisper reads 30 s at once. Full pieces are faster, and have fewer cuts
  return { longest: 29, ready: () => send(null), hear: send, stop: () => worker.terminate() };
}

/** Groq only if you added a key and chose it on the listen screen. Otherwise it stays on your computer. */
export const usesGroq = (options, settings) => Boolean(settings.groqKey) && options.engine !== "local";

/** What you chose for each language. English is easy enough for any computer, the others are better on Groq. */
export const DEFAULT_ENGINES = { en: "local", ar: "groq", fr: "groq" };
export const engineFor = (spoken, settings) => settings.engines?.[spoken] ?? DEFAULT_ENGINES[spoken] ?? "groq";

// The free plan's limits for Whisper, as Groq's own page gave them in December 2026. Your account's page has the real ones.
export const GROQ_HOUR = 7200;
export const GROQ_DAY = 28_800;
export const GROQ_LEAST = 10; // Groq counts at least 10 seconds for each piece of sound

/** How much sound went to Groq in the last hour and the last day, in seconds. `uses` are [time in ms, seconds]. */
export function groqUsage(uses, now = Date.now()) {
  const since = (ms) => uses.filter(([t]) => now - t < ms).reduce((n, [, s]) => n + s, 0);
  return { hour: since(3_600_000), day: since(86_400_000) };
}

const GROQ = "https://api.groq.com/openai/v1/audio/transcriptions";

/** The full-size Whisper on Groq's computers: faster, and better with mixed languages. The sound is sent to Groq. */
export function groqEngine({ key, language, hint, patience = 3700, onWait = () => {}, onUsed = () => {}, fetchImpl = (...args) => fetch(...args), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const stopped = new AbortController();
  let queue = Promise.resolve(); // one at a time: the free plan counts requests per minute

  async function request(audio, lastTry = false, waits = 0) {
    const body = new FormData();
    body.append("file", new Blob([wav(audio)], { type: "audio/wav" }), "lesson.wav");
    for (const [k, v] of Object.entries({ model: "whisper-large-v3", language, prompt: hint, response_format: "verbose_json", temperature: "0" })) body.append(k, v);
    let res;
    try {
      res = await fetchImpl(GROQ, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body, signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(120_000)]) });
    } catch (e) {
      stopped.signal.throwIfAborted();
      if (lastTry) throw new Error("I can't reach Groq. What I heard is saved: check your internet, then continue.", { cause: e });
      await wait(3000);
      return request(audio, true);
    }
    if (res.ok) {
      onUsed(Math.max(GROQ_LEAST, audio.length / RATE));
      return realSpeech((await res.json()).segments);
    }
    if (res.status === 401) throw new Error("Groq didn't accept your key. Check it in Settings.");
    const pause = Number(res.headers.get("retry-after")) || 5;
    // the free plan counts sound per hour: wait for it, as often as needed
    if (res.status === 429 && pause <= patience && waits < 6) {
      onWait(pause);
      await wait((pause + 2) * 1000);
      onWait(0);
      return request(audio, lastTry, waits + 1);
    }
    if (!lastTry && res.status >= 500) {
      await wait(pause * 1000);
      return request(audio, true, waits);
    }
    if (res.status === 429) throw new Error(`You reached Groq's free limit. What I heard is saved: continue in about ${Math.ceil(pause / 60)} min.`);
    throw new Error(`Groq answered with error ${res.status}. What I heard is saved, try again later.`);
  }

  return {
    longest: 90,
    ready: async () => {},
    hear: (audio) => {
      const result = queue.then(() => request(audio));
      queue = result.catch(() => {});
      return result;
    },
    stop: () => stopped.abort(),
  };
}

/** Whisper invents words in silence, and sometimes repeats itself without end. Its own numbers give it away. */
export function realSpeech(segments = []) {
  const good = segments.filter((s) => !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.7) && !(s.compression_ratio > 2.4));
  return sentences(good.map((s) => ({ timestamp: [s.start, s.end], text: s.text ?? "" })), 0);
}

export const pageTitles = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].replace(/^\d+[.)]\s*/, "")).slice(0, 40);

/** The names and technical words of the lesson's page, so they are spelled right. */
export function pageWords(title, text) {
  const headings = pageTitles(text);
  const special = text.match(/\b(?:[A-Z]{2,}\w*|[A-Z][a-z]+[A-Z]\w*)\b/g) ?? []; // API, SaaS, LinkedIn, JavaScript
  let words = "";
  for (const w of new Set([title, ...special, ...headings])) if (w && words.length + w.length < 350) words += `${words && ", "}${w}`;
  return words;
}

/** Groq's model continues in the style of its hint: Lebanese, with English words written in English. */
export const arabicHint = (words) => `شرح باللهجة اللبنانية مع كلمات تقنية بالإنجليزي: ${words}.`;
