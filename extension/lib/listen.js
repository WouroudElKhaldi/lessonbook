// Plays the lesson's video, listens to its tab, and writes down what is said.
import { call } from "./background-call.js";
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
 * Resolves when the video ends, when `finish` is called, or when the lesson is closed. `why` says which one it was.
 * `onCues` gets new words as they are understood, `onState` tells how it's going, `onControls` gets the buttons.
 */
export async function listen({ tabId, frameId, from, options, engine, signal, sameLesson, onControls, onCues, onState }) {
  const control = (set = null) => call("video", tabId, frameId, set);

  let jobs = 0; // pieces of sound that are still being turned into words
  let failure = null;
  let wake = () => {};
  const fail = (error) => {
    failure ??= error;
    wake();
  };
  signal.addEventListener("abort", () => fail(signal.reason), { once: true });

  let stream;
  const contexts = [];
  let playing = false;
  try {
    // 1. the speech tool
    await Promise.race([engine.ready(), new Promise((_, stop) => signal.addEventListener("abort", () => stop(signal.reason), { once: true }))]);

    // 2. the sound of the tab
    try {
      const id = await call("tabSound", tabId);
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
    hear(options.audible);

    const ears = new AudioContext({ sampleRate: RATE });
    contexts.push(speakers, ears);
    await Promise.all(contexts.map((c) => c.resume()));
    await ears.audioWorklet.addModule(new URL("./tap.js", import.meta.url));
    const tap = new AudioWorkletNode(ears, "tap");
    ears.createMediaStreamSource(stream).connect(tap);

    const recorder = new Recorder(engine.longest);
    const understand = (piece) => {
      if (!piece || piece.silent) return; // the model invents words when nobody speaks
      jobs++;
      engine
        .hear(piece.audio)
        .then((segments) => onCues(segments.map((s) => ({ t: videoTime(piece.marks, s.at * RATE), text: s.text }))))
        .catch(fail)
        .finally(() => {
          jobs--;
          wake();
        });
    };
    let beat = 0;
    tap.port.onmessage = ({ data }) => {
      if (playing) understand(recorder.add(data));
      if (performance.now() - beat > 450) wake(); // Chrome slows the timers of hidden pages down, but not the sound
    };

    // 3. follow the video until it's over
    let finished = false;
    let away = 0; // since when the page doesn't answer
    const finish = () => {
      finished = true;
      wake();
    };
    onControls({ finish, hear, setSpeed: (s) => control({ speed: s }) });
    const speed = Number(options.speed);
    recorder.mark({ t: from, speed }); // ready before the video starts, so the first word isn't cut
    playing = true;
    let last = await control({ t: from, speed, play: true });
    if (!last) throw new Error("The video disappeared from the page. Reload the lesson and try again.");
    while (!finished && !failure && stream.active) {
      onState({ step: "listening", ...last, waiting: jobs });
      beat = performance.now();
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 500);
      });
      const now = (await sameLesson()) ? await control().catch(() => null) : null;
      if (!now) {
        // a page that is busy can miss an answer. Only a long silence means the lesson was closed
        away ||= performance.now();
        if (performance.now() - away > 2000) playing = false;
        if (performance.now() - away > 10_000) break;
        continue;
      }
      away = 0;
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
    while (jobs && !failure) {
      onState({ step: "finishing", waiting: jobs });
      await new Promise((r) => {
        wake = r;
      });
    }
    if (failure) throw failure;
    const complete = last.ended || (last.duration > 0 && last.duration - last.t < 15);
    return { ...last, complete, why: finished ? "you" : stream.active ? "closed" : "sound" };
  } finally {
    engine.stop();
    sameLesson().then((same) => same && control({ play: false })).catch(() => {});
    for (const track of stream?.getTracks() ?? []) track.stop();
    for (const c of contexts) c.close();
  }
}
