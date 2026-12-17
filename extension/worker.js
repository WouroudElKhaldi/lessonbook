// The hidden page where the work happens, one lesson at a time. The panel only shows what it says.
import { call } from "./lib/background-call.js";
import { saveOutcome } from "./lib/store.js";
import { course, hear, moreIdeas, repair, write } from "./lib/work.js";

const JOBS = { hear, write, ideas: moreIdeas, repair, course };
let job = null;
let closing = 0;

const tellPanel = (message) => chrome.runtime.sendMessage({ to: "panel", ...message }).catch(() => {}); // the panel may be closed

async function run({ kind, ...input }) {
  clearTimeout(closing);
  const stop = new AbortController();
  job = { stop, controls: {}, state: { kind, step: kind === "hear" ? "loading" : "writing", options: input.options ?? null, words: "", note: "" } };
  const on = {
    state: (changes) => {
      Object.assign(job.state, changes);
      tellPanel({ state: job.state });
    },
    saved: (lessonId) => tellPanel({ saved: lessonId }),
    controls: (controls) => {
      job.controls = controls;
    },
  };
  on.state({});
  let outcome;
  try {
    await call("badge", "…");
    await call("awake", true);
    outcome = { text: await JOBS[kind]({ ...input, signal: stop.signal, on }), bad: false };
  } catch (e) {
    const stopped = e.name === "AbortError";
    if (!stopped) console.error(e);
    outcome = stopped ? { text: kind === "hear" ? "Stopped. What I heard is saved." : "Stopped.", bad: false, stopped } : { text: e.message || "Something went wrong.", bad: true };
    // the same job again, with what the problem asks to change: the panel offers it as one button
    if (e.retry && kind === "hear") outcome.retry = { page: input.page, options: { ...input.options, ...e.retry } };
  }
  await call("awake", false).catch(() => {});
  await call("badge", outcome.bad ? "!" : outcome.stopped ? "" : "✓", outcome.bad).catch(() => {});
  await saveOutcome(outcome).catch(console.error); // for when the panel is closed
  job = null;
  tellPanel({ outcome });
  closing = setTimeout(() => call("closeWorker").catch(() => {}), 20_000); // gives the memory back
}

chrome.runtime.onMessage.addListener(({ to, do: what, value }, _sender, reply) => {
  if (to !== "worker") return;
  if (what === "start") {
    reply({ started: !job });
    if (!job) run(value);
  } else if (what === "state") reply(job?.state ?? null);
  else if (!job) return;
  else if (what === "stop") job.stop.abort();
  else if (what === "finish") job.controls.finish?.();
  else if (what === "speed") {
    job.state.options.speed = value;
    job.controls.setSpeed?.(Number(value));
  } else if (what === "audible") {
    job.state.options.audible = value;
    job.controls.hear?.(value);
  }
});
