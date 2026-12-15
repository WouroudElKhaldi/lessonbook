// Plays the lesson's video, listens to its tab, and writes down what is said.
import { Recorder, RATE, videoTime } from "./sound.js";

// Runs inside the lesson page, so it must be complete on its own. `set` is only given when something must change.
export function controlVideo(set) {
  const video = [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return null;
  if (set) {
    if (set.t !== undefined) video.currentTime = set.t;
    if (set.speed) video.playbackRate = set.speed;
    if (set.play) {
      video.muted = false; // a muted video can't be heard, not even by Lessonbook
      if (video.volume < 0.2) video.volume = 1;
      video.play().catch(() => {}); // refused until you click on the page: the panel asks you to press play
    }
    if (set.play === false) video.pause();
  }
  return { t: video.currentTime, speed: video.playbackRate, paused: video.paused, ended: video.ended, duration: Number.isFinite(video.duration) ? video.duration : 0 };
}

/**
 * Resolves when the video ends, when `finish` is called, or when the lesson is closed.
 * `onCues` gets new words as they are understood, `onState` tells how it's going.
 */
export async function listen({ tabId, frameId, from, speed, language, audible, signal, sameLesson, onCues, onState }) {
  const control = async (set = null) => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: controlVideo, args: [set] }))[0]?.result;

  // 1. the speech model, downloaded once
  const worker = new Worker(new URL("./listen-worker.js", import.meta.url), { type: "module" });
  const jobs = new Map();
  let failure = null;
  let wake = () => {};
  const ready = Promise.withResolvers();
  worker.onmessage = ({ data }) => {
    if (data.type === "loading") onState({ step: "loading", ...data });
    if (data.type === "ready") ready.resolve();
    if (data.type === "failed") fail(new Error(`The speech tool stopped: ${data.message}`));
    if (data.type === "heard") {
      const { marks } = jobs.get(data.id);
      jobs.delete(data.id);
      onCues(data.segments.map((s) => ({ t: videoTime(marks, s.at * RATE), text: s.text })));
      wake();
    }
  };
  worker.onerror = (e) => fail(new Error(`The speech tool couldn't start: ${e.message || "unknown reason"}`));
  function fail(error) {
    failure = error;
    ready.reject(error);
    wake();
  }
  ready.promise.catch(() => {}); // also thrown below, where it's handled
  signal.addEventListener("abort", () => fail(signal.reason), { once: true });

  let stream;
  const contexts = [];
  let playing = false;
  try {
    worker.postMessage({});
    await ready.promise;

    // 2. the sound of the tab
    try {
      const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
      stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: id } } });
    } catch (e) {
      throw new Error("Chrome didn't let me listen to this tab. Click the Lessonbook icon while you're on the lesson, then try again.", { cause: e });
    }
    const speakers = new AudioContext(); // capturing a tab silences it, so the sound is sent back to you here
    const volume = new GainNode(speakers);
    speakers.createMediaStreamSource(stream).connect(volume).connect(speakers.destination);
    const hear = (on) => {
      volume.gain.value = on ? 1 : 0;
    };
    hear(audible);

    const ears = new AudioContext({ sampleRate: RATE });
    contexts.push(speakers, ears);
    await Promise.all(contexts.map((c) => c.resume()));
    await ears.audioWorklet.addModule(new URL("./tap.js", import.meta.url));
    const tap = new AudioWorkletNode(ears, "tap");
    ears.createMediaStreamSource(stream).connect(tap);

    const recorder = new Recorder();
    let nextId = 0;
    const understand = (piece) => {
      if (!piece || piece.silent) return; // the model invents words when nobody speaks
      const id = nextId++;
      jobs.set(id, { marks: piece.marks });
      worker.postMessage({ id, audio: piece.audio, language }, [piece.audio.buffer]);
    };
    tap.port.onmessage = ({ data }) => playing && understand(recorder.add(data));

    // 3. follow the video until it's over
    let finished = false;
    const finish = () => {
      finished = true;
      wake();
    };
    recorder.mark({ t: from, speed }); // ready before the video starts, so the first word isn't cut
    playing = true;
    let last = await control({ t: from, speed, play: true });
    if (!last) throw new Error("The video disappeared from the page. Reload the lesson and try again.");
    while (!finished && !failure && stream.active) {
      onState({ step: "listening", ...last, waiting: jobs.size, finish, hear, setSpeed: (s) => control({ speed: s }) });
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 500);
      });
      const now = (await sameLesson()) ? await control().catch(() => null) : null;
      if (!now) break; // another lesson or another page: keep what was heard
      playing = !now.paused && !now.ended;
      if (playing) recorder.mark(now);
      last = now;
      if (now.ended) break;
    }
    playing = false;
    if (failure) throw failure;

    // 4. the words still waiting
    if (await sameLesson()) await control({ play: false }).catch(() => {});
    understand(recorder.rest());
    while (jobs.size && !failure) {
      onState({ step: "finishing", waiting: jobs.size });
      await new Promise((r) => {
        wake = r;
      });
    }
    if (failure) throw failure;
    return { ...last, complete: last.ended || (last.duration > 0 && last.duration - last.t < 15) };
  } finally {
    worker.terminate();
    sameLesson().then((same) => same && control({ play: false })).catch(() => {});
    for (const track of stream?.getTracks() ?? []) track.stop();
    for (const c of contexts) c.close();
  }
}
