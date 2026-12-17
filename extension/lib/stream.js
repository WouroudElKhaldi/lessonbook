// Reads the sound of a video without playing it. Many players (HLS) get a video as a list of small pieces: this reads
// the same list, through the player's own page, and keeps only the sound. Protected videos are left alone.
import { call } from "./background-call.js";
import { RATE, Recorder, videoTime } from "./sound.js";

// ---------- inside the player's page: these two must be complete on their own ----------

export function findPlaylists() {
  const loaded = performance.getEntriesByType("resource").map((e) => e.name);
  const written = document.documentElement.innerHTML.replaceAll("&amp;", "&").match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/g) ?? [];
  const all = [...new Set([...loaded, ...written])].filter((u) => /\.m3u8(\?|$)/.test(u));
  const video = [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  return { playlists: all, duration: Number.isFinite(video?.duration) ? video.duration : 0 };
}

export async function grab(url, asText) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return { problem: `error ${res.status}` };
    if (asText) return { data: await res.text() };
    const bytes = new Uint8Array(await res.arrayBuffer());
    let text = ""; // only text can leave the page
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { data: btoa(text) };
  } catch (e) {
    return { problem: e.message };
  }
}

// ---------- the list ----------

const attribute = (line, name) => new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find((v) => v !== undefined) ?? "";

/** A first list gives the qualities: { next }, the lightest one with sound. The second gives the pieces: { pieces, start }. */
export function readPlaylist(text, address) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const full = (uri) => new URL(uri, address).href;
  if (lines[0] !== "#EXTM3U") throw new Error("its list of pieces isn't readable");
  if (lines.some((l) => /^#EXT-X-(SESSION-)?KEY:/.test(l) && attribute(l, "METHOD") !== "NONE")) throw new Error("it's protected");
  const qualities = lines.flatMap((l, i) => (l.startsWith("#EXT-X-STREAM-INF:") ? [{ uri: lines[i + 1], weight: Number(attribute(l, "BANDWIDTH")) || 0, audio: attribute(l, "AUDIO") }] : []));
  if (qualities.length) {
    const lightest = qualities.reduce((a, b) => (b.weight < a.weight ? b : a));
    const apart = lines.filter((l) => l.startsWith("#EXT-X-MEDIA:") && attribute(l, "TYPE") === "AUDIO" && attribute(l, "URI") && attribute(l, "GROUP-ID") === lightest.audio);
    const sound = apart.find((l) => attribute(l, "DEFAULT") === "YES") ?? apart[0];
    return { next: full(sound ? attribute(sound, "URI") : lightest.uri) };
  }
  if (lines.some((l) => l.startsWith("#EXT-X-BYTERANGE"))) throw new Error("its pieces come in a way I don't know");
  const pieces = [];
  let start = "";
  let t = 0;
  let length = 0;
  for (const l of lines) {
    if (l.startsWith("#EXT-X-MAP:")) start = full(attribute(l, "URI"));
    else if (l.startsWith("#EXTINF:")) length = Number.parseFloat(l.slice(8)) || 0;
    else if (!l.startsWith("#")) {
      pieces.push({ url: full(l), t, length });
      t += length;
    }
  }
  if (!pieces.length) throw new Error("its list of pieces is empty");
  return { pieces, start, duration: t };
}

// ---------- the pieces ----------

/** Takes the sound out of an MPEG-TS piece: 188-byte packets, where two small tables say which ones are sound. */
export function tsSound(bytes) {
  const found = [];
  let table = -1;
  let sound = -1;
  let at = 0;
  while (at + 376 < bytes.length && !(bytes[at] === 0x47 && bytes[at + 188] === 0x47)) at++;
  for (; at + 188 <= bytes.length; at += 188) {
    const p = bytes.subarray(at, at + 188);
    if (p[0] !== 0x47 || !(p[3] & 0x10)) continue;
    const id = ((p[1] & 0x1f) << 8) | p[2];
    const first = Boolean(p[1] & 0x40);
    const body = p.subarray(p[3] & 0x20 ? 5 + p[4] : 4);
    if (id === 0 && first) {
      const s = body.subarray(1 + body[0]);
      const end = 3 + (((s[1] & 0x0f) << 8) | s[2]) - 4;
      for (let i = 8; i + 4 <= end; i += 4) if ((s[i] << 8) | s[i + 1]) table = ((s[i + 2] & 0x1f) << 8) | s[i + 3];
    } else if (id === table && first && sound < 0) {
      const s = body.subarray(1 + body[0]);
      const end = 3 + (((s[1] & 0x0f) << 8) | s[2]) - 4;
      for (let i = 12 + (((s[10] & 0x0f) << 8) | s[11]); i + 5 <= end; i += 5 + (((s[i + 3] & 0x0f) << 8) | s[i + 4])) {
        if (sound < 0 && [0x03, 0x04, 0x0f].includes(s[i])) sound = ((s[i + 1] & 0x1f) << 8) | s[i + 2]; // MP3 or AAC
      }
    } else if (id === sound) found.push(first ? body.subarray(9 + body[8]) : body);
  }
  return join(found);
}

function join(list) {
  const all = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of list) {
    all.set(b, at);
    at += b.length;
  }
  return all;
}

// ---------- all of it ----------

const TOGETHER = 60; // seconds of pieces turned into sound at once
const cannot = (why) => new Error(`I can't read this video's sound without playing it: ${why}. Use “Listen to the video” instead.`);

/** Gives the same answer as listen() in listen.js, without playing anything. */
export async function readSound({ tabId, frameId, from, engine, signal, sameLesson, onControls, onCues, onState }) {
  let finished = false;
  onControls({ finish: () => (finished = true) });
  const stopped = new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
  stopped.catch(() => {});
  const orStop = (promise) => Promise.race([promise, stopped]);
  const get = async (url, asText = false) => {
    for (let left = 2; ; left--) {
      const { data, problem } = await orStop(call("grab", tabId, frameId, url, asText));
      if (!problem) return asText ? data : Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      if (!left) throw new Error(problem);
      await orStop(new Promise((r) => setTimeout(r, 1500)));
    }
  };

  try {
    let list;
    try {
      const { playlists, duration } = await orStop(call("playlists", tabId, frameId));
      if (!playlists.length) throw new Error("I don't see where it comes from. Press play for a second, then try again");
      list = await firstGood(playlists, duration, get);
    } catch (e) {
      signal.throwIfAborted();
      throw cannot(e.message);
    }
    await orStop(engine.ready());

    const { pieces, duration } = list;
    const start = list.start ? await get(list.start) : null;
    const recorder = new Recorder(engine.longest);
    const understand = async (piece) => {
      if (!piece || piece.silent) return;
      const segments = await orStop(engine.hear(piece.audio));
      onCues(segments.map((s) => ({ t: videoTime(piece.marks, s.at * RATE), text: s.text })));
    };

    let reached = from;
    let next = Math.max(0, pieces.findIndex((p) => p.t + p.length > from));
    while (next < pieces.length && !finished) {
      onState({ step: "reading", t: reached, duration });
      const group = [];
      for (let length = 0; next < pieces.length && length < TOGETHER; next++) {
        group.push(pieces[next]);
        length += pieces[next].length;
      }
      let audio;
      try {
        const parts = [];
        for (const p of group) parts.push(await get(p.url)); // one at a time, gentle for the website
        const bytes = start ? join([start, ...parts]) : join(parts.map((b) => (b[0] === 0x47 ? tsSound(b) : b)));
        audio = bytes.length ? await toSamples(bytes) : new Float32Array(0);
      } catch (e) {
        signal.throwIfAborted();
        if (!(await sameLesson())) return { t: reached, duration, complete: false, why: "closed" };
        throw reached === from ? cannot(`its sound didn't open (${e.message})`) : new Error(`The video stopped answering at this point (${e.message}). What I heard is saved, try again to continue.`);
      }
      recorder.mark({ t: group[0].t, speed: 1 });
      for (let i = 0; i < audio.length; i += RATE) await understand(recorder.add(audio.slice(i, i + RATE)));
      reached = group.at(-1).t + group.at(-1).length;
    }
    onState({ step: "finishing", waiting: 1 });
    await understand(recorder.rest());
    return { t: reached, duration, complete: next >= pieces.length, why: finished ? "you" : "" };
  } finally {
    engine.stop();
  }
}

/** A page can hold several videos: the right one is as long as the video you see. */
async function firstGood(playlists, duration, get) {
  let problem = new Error("its list of pieces doesn't open");
  let other = null;
  for (const address of playlists) {
    try {
      let url = address;
      let list = readPlaylist(await get(url, true), url);
      if (list.next) {
        url = list.next;
        list = readPlaylist(await get(url, true), url);
      }
      if (!list.pieces) continue;
      if (!duration || Math.abs(list.duration - duration) < 15) return list;
      other = list;
    } catch (e) {
      problem = e;
    }
  }
  if (other && playlists.length === 1) return other;
  throw problem;
}

/** Any sound the browser knows, as one channel at the speed the speech model wants. */
async function toSamples(bytes) {
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes.buffer);
  const [left, right] = [0, 1].map((n) => (n < sound.numberOfChannels ? sound.getChannelData(n) : null));
  return right ? left.map((x, i) => (x + right[i]) / 2) : left.slice();
}
