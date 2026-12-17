// Turns speech into text on this computer, with Whisper. The sound never leaves the browser.
import { env, pipeline } from "../vendor/transformers.min.js";
import { RATE, sentences } from "./sound.js";

env.allowLocalModels = false;
env.useWasmCache = false; // the engine is already inside the extension
env.backends.onnx.wasm.wasmPaths = new URL("../vendor/", import.meta.url).href;

// Measured on an i5 laptop with Intel Iris Xe graphics. The small model gets almost every English word right, even at
// x2, but writes nonsense for Arabic. The large one understands Levantine Arabic, and needs the graphics chip.
// whisper-small is lighter, but takes the same time there and gets almost twice as many Arabic words wrong.
const SMALL = ["onnx-community/whisper-base", { device: "wasm", dtype: "q8" }];
const LARGE = ["onnx-community/whisper-large-v3-turbo", { device: "webgpu", dtype: { encoder_model: "q4f16", decoder_model_merged: "q4f16" } }];

const files = new Map();
let model = null;

async function load(language) {
  const [name, options] = language === "en" ? SMALL : LARGE;
  if (options.device === "webgpu") {
    const gpu = await navigator.gpu?.requestAdapter();
    if (!gpu?.features.has("shader-f16")) throw Object.assign(new Error("this computer's graphics chip can't run it for this language."), { code: "gpu" });
  }
  return pipeline("automatic-speech-recognition", name, {
    ...options,
    progress_callback: (p) => {
      if (p.status !== "progress" || !p.total) return;
      files.set(p.file, p);
      const sum = (key) => [...files.values()].reduce((n, f) => n + f[key], 0);
      postMessage({ type: "loading", loaded: sum("loaded"), total: sum("total") });
    },
  });
}

self.onmessage = async ({ data: { id, audio, language } }) => {
  try {
    model ??= load(language);
    const recognise = await model;
    if (!audio) return postMessage({ type: "heard", id, segments: [] }); // only getting ready
    const seconds = audio.length / RATE;
    const { chunks = [] } = await recognise(audio, { return_timestamps: true, language, task: "transcribe" });
    postMessage({ type: "heard", id, segments: sentences(chunks, seconds) });
  } catch (e) {
    model = null; // the next try starts clean, for example after the internet came back
    postMessage({ type: "failed", message: String(e?.message || e), code: e?.code ?? "" });
  }
};
