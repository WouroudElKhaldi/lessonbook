// Turns speech into text on this computer, with Whisper. The sound never leaves the browser.
import { env, pipeline } from "../vendor/transformers.min.js";
import { RATE, sentences } from "./sound.js";

env.allowLocalModels = false;
env.useWasmCache = false; // the engine is already inside the extension
env.backends.onnx.wasm.wasmPaths = new URL("../vendor/", import.meta.url).href;

const files = new Map();
let model = null;

const load = () =>
  pipeline("automatic-speech-recognition", "onnx-community/whisper-base", {
    device: "wasm",
    dtype: "q8",
    progress_callback: (p) => {
      if (p.status !== "progress" || !p.total) return;
      files.set(p.file, p);
      const sum = (key) => [...files.values()].reduce((n, f) => n + f[key], 0);
      postMessage({ type: "loading", loaded: sum("loaded"), total: sum("total") });
    },
  });

self.onmessage = async ({ data: { id, audio, language } }) => {
  try {
    model ??= load();
    const recognise = await model;
    if (!audio) return postMessage({ type: "ready" });
    const seconds = audio.length / RATE;
    const { chunks = [] } = await recognise(audio, { return_timestamps: true, language, task: "transcribe" });
    postMessage({ type: "heard", id, segments: sentences(chunks, seconds) });
  } catch (e) {
    model = null; // the next try starts clean, for example after the internet came back
    postMessage({ type: "failed", message: String(e?.message || e) });
  }
};
