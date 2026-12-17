// A recording on your computer (a Zoom call, a downloaded video), turned into words without any web page.
// The panel keeps the file in this extension's own IndexedDB, and the hidden page reads it from there. Nothing is uploaded,
// except the sound to Groq if you chose Groq.
import { RATE, Recorder, videoTime } from "./sound.js";

/** Files have no web address, so they get one that can never open: the same file gives the same lesson. */
export const FILE_HOST = "lessonbook.invalid";
export const fileAddress = (file) => `https://${FILE_HOST}/file/${encodeURIComponent(file.name)}?size=${file.size}`;
export const isFileLesson = (url) => {
  try {
    return new URL(url).hostname === FILE_HOST;
  } catch {
    return false;
  }
};
export const fileTitle = (name) => name.replace(/\.[^.]{1,5}$/, "").replace(/[_-]+/g, " ").trim() || name;

function open() {
  return new Promise((ok, no) => {
    const req = indexedDB.open("lessonbook-files", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });
}

async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((ok, no) => {
      const t = db.transaction("files", mode);
      const req = action(t.objectStore("files"));
      t.oncomplete = () => ok(req?.result);
      t.onerror = () => no(t.error);
    });
  } finally {
    db.close();
  }
}

export const keepFile = (key, blob) => run("readwrite", (s) => s.put(blob, key));
export const getFile = (key) => run("readonly", (s) => s.get(key));
export const dropFile = (key) => run("readwrite", (s) => s.delete(key));

/** Gives the same answer as listen() in listen.js. The whole file is read at once, so very long videos need a lot of memory. */
export async function readFile({ page, from, engine, signal, onControls, onCues, onState }) {
  let finished = false;
  onControls({ finish: () => (finished = true) });
  try {
    const blob = await getFile(page.url);
    if (!blob) throw new Error("I don't have this file anymore. Choose it again.");
    await engine.ready();
    let audio;
    try {
      const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer());
      const [left, right] = [0, 1].map((n) => (n < sound.numberOfChannels ? sound.getChannelData(n) : null));
      audio = right ? left.map((x, i) => (x + right[i]) / 2) : left;
    } catch (e) {
      throw new Error("I can't read the sound of this file. Try an .mp3, .m4a, .mp4, .webm or .wav file, or a shorter one.", { cause: e });
    }
    const duration = audio.length / RATE;
    const recorder = new Recorder(engine.longest);
    const understand = async (piece) => {
      if (!piece || piece.silent) return;
      signal.throwIfAborted();
      const segments = await engine.hear(piece.audio);
      onCues(segments.map((s) => ({ t: videoTime(piece.marks, s.at * RATE), text: s.text })));
    };
    let t = Math.min(from, duration);
    recorder.mark({ t, speed: 1 });
    for (let at = Math.floor(t * RATE), n = 0; at < audio.length && !finished; at += RATE, n++) {
      signal.throwIfAborted();
      t = at / RATE;
      if (n % 10 === 0) onState({ step: "reading", t, duration });
      await understand(recorder.add(audio.slice(at, at + RATE)));
    }
    onState({ step: "finishing", waiting: 1 });
    await understand(recorder.rest());
    const complete = !finished;
    if (complete) await dropFile(page.url).catch(() => {}); // the words are saved: the file isn't needed anymore
    return { t: complete ? duration : t, duration, complete, why: finished ? "you" : "" };
  } finally {
    engine.stop();
  }
}
