// The panel is opened by hand, not with openPanelOnActionClick: handling the click ourselves is what gives
// Lessonbook access to the page you clicked on (activeTab), and to no other page.
import { BOOK, fillBook } from "./lib/book.js";
import { controlVideo } from "./lib/listen.js";
import { findPlaylists, grab } from "./lib/stream.js";

chrome.action.onClicked.addListener((tab) => chrome.sidePanel.open({ windowId: tab.windowId }));

// Listening and writing happen in worker.html, a hidden page. It goes on when you close the panel.
let opening = null;
async function openWorker() {
  if (await chrome.offscreen.hasDocument()) return;
  opening ??= chrome.offscreen
    .createDocument({ url: "worker.html", reasons: ["USER_MEDIA", "WORKERS"], justification: "Listens to the lesson and writes the notes while the panel is closed." })
    .finally(() => {
      opening = null;
    });
  await opening;
}

const STORAGE = new Set(["get", "set", "remove"]);
const calls = {
  storage: (method, value, area = "local") => {
    if (!STORAGE.has(method) || (area !== "local" && area !== "session")) throw new Error("Not allowed.");
    return chrome.storage[area][method](value);
  },
  address: async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href }))[0]?.result,
  video: async (tabId, frameId, set) => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: controlVideo, args: [set] }))[0]?.result,
  playlists: async (tabId, frameId) => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: findPlaylists }))[0]?.result,
  grab: async (tabId, frameId, url, asText) => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: grab, args: [url, asText] }))[0]?.result,
  tabSound: (tabId) => chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }),
  /** A sleeping laptop hears nothing. The screen may still turn off. */
  awake: (on) => (on ? chrome.power.requestKeepAwake("system") : chrome.power.releaseKeepAwake()),
  badge: async (text, bad = false) => {
    await chrome.action.setBadgeBackgroundColor({ color: bad ? "#ff7e6b" : "#b79bf5" });
    await chrome.action.setBadgeText({ text });
  },
  start: async (job) => {
    await openWorker();
    const answer = await chrome.runtime.sendMessage({ to: "worker", do: "start", value: job });
    if (!answer?.started) throw new Error("Lessonbook is still busy with another lesson.");
  },
  closeWorker: () => chrome.offscreen.closeDocument(),
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.to !== "background" || !sender.url?.startsWith(chrome.runtime.getURL(""))) return; // only the extension's own pages, never code inside a web page
  Promise.resolve()
    .then(() => calls[message.name](...message.args))
    .then(
      (value) => reply({ ok: true, value }),
      (e) => reply({ ok: false, message: e.message }),
    );
  return true; // the answer comes later
});

// Your book asks for new lessons when you open it, so the panel doesn't have to be open.
chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (sender.origin !== BOOK || message !== "fill the book") return;
  fillBook().then(
    (count) => reply({ count }),
    (e) => reply({ problem: e.message }),
  );
  return true;
});
