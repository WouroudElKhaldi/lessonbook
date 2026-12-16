// These functions run inside the lesson page, so each one must be complete on its own: no imports, no outer variables.

export async function readFrame() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || "").replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const area = (el) => el.clientWidth * el.clientHeight;
  const biggest = (list) => [...list].sort((a, b) => area(b) - area(a))[0];
  const youtube = /(^|\.)youtube\.com$/.test(location.hostname);

  // 1. Captions that belong to the video
  const video = biggest(document.querySelectorAll("video"));
  let cues = [];
  if (video) {
    const tracks = [...video.textTracks].filter((t) => ["captions", "subtitles"].includes(t.kind));
    const lang = (document.documentElement.lang || "en").slice(0, 2);
    const track =
      tracks.find((t) => t.mode === "showing") ||
      tracks.find((t) => t.language.startsWith(lang)) ||
      tracks.find((t) => t.language.startsWith("en")) ||
      tracks[0];
    if (track) {
      const before = track.mode;
      if (before === "disabled") track.mode = "hidden"; // loads the captions without showing them
      for (let i = 0; i < 20 && !track.cues?.length; i++) await wait(200);
      cues = [...(track.cues || [])].map((c) => ({ t: c.startTime, text: clean((c.text || "").replace(/<[^>]+>/g, "")) }));
      track.mode = before;
    }
  }

  // 2. A transcript written on the page
  const SEGMENTS = "ytd-transcript-segment-renderer, transcript-segment-view-model";
  if (youtube && location.pathname === "/watch" && !document.querySelector(SEGMENTS)) {
    document.querySelector("ytd-video-description-transcript-section-renderer button")?.click();
    for (let i = 0; i < 25 && !document.querySelector(SEGMENTS); i++) await wait(200);
  }
  let transcriptEl = null;
  let transcript = [...document.querySelectorAll(SEGMENTS)].map((s) => s.innerText).join("\n");
  if (!transcript) {
    const found = document.querySelectorAll('[class*="transcript" i], [id*="transcript" i], [data-purpose*="transcript" i], [data-testid*="transcript" i]');
    transcriptEl = [...found].sort((a, b) => (b.innerText || "").length - (a.innerText || "").length)[0] || null;
    transcript = transcriptEl?.innerText || "";
    if (transcript.length < 200) [transcript, transcriptEl] = ["", null]; // a "Show transcript" button, not a transcript
  }

  // 3. The written lesson
  let text = "";
  if (youtube) {
    text = document.querySelector("ytd-watch-metadata #description-inline-expander")?.innerText || "";
  } else {
    // the site's own "write a note" and "ask a question" boxes
    const boxes = [...document.querySelectorAll("textarea, [contenteditable='true']")].map((el) => {
      let box = el;
      while (box.parentElement !== document.body && box.parentElement.innerText.length < 400) box = box.parentElement;
      return box;
    });
    const SKIP = 'nav, aside, footer, form, dialog, [role="navigation"], [role="complementary"], [aria-hidden="true"]';
    const BLOCKS = "h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, td, th, dt, dd, figcaption";
    const roots = [...document.querySelectorAll('main, [role="main"], article')].sort((a, b) => b.innerText.length - a.innerText.length);
    const root = roots[0]?.innerText.length > 300 ? roots[0] : document.body;
    const picked = [...root.querySelectorAll(BLOCKS)].filter(
      (el) => !el.closest(SKIP) && !transcriptEl?.contains(el) && !boxes.some((b) => b.contains(el)) && !el.parentElement.closest(BLOCKS) && el.checkVisibility(),
    );
    text = picked
      .map((el) => {
        if (el.tagName === "PRE") return `\`\`\`\n${el.innerText.trim()}\n\`\`\``;
        return /^H\d$/.test(el.tagName) ? `## ${clean(el.innerText)}` : clean(el.innerText);
      })
      .filter(Boolean)
      .join("\n\n");
    // some platforms write everything in plain <div>s
    if (text.length < root.innerText.length * 0.3 && !transcriptEl) text = clean(root.innerText);
  }

  const heading = youtube ? document.querySelector("ytd-watch-metadata h1") : [...document.querySelectorAll("h1")].find((h) => h.checkVisibility());
  return {
    url: location.href,
    title: clean(heading?.innerText) || clean(document.title),
    channel: youtube ? clean(document.querySelector("ytd-watch-metadata ytd-channel-name a")?.innerText) : "", // YouTube has no courses
    site: location.hostname.replace(/^www\./, ""),
    text,
    transcript: clean(transcript),
    cues: cues.filter((c) => c.text),
    hasVideo: Boolean(video),
    duration: Number.isFinite(video?.duration) ? video.duration : 0,
    // a video player from another website: Lessonbook needs your OK before it can read inside
    players: [...document.querySelectorAll("iframe")]
      .filter((f) => f.clientWidth >= 300 && f.clientHeight >= 160 && /^https:/.test(f.src) && new URL(f.src).origin !== location.origin)
      .map((f) => new URL(f.src).origin),
  };
}

/** Where the lesson sits in the course menu: its module, its neighbours and their names. Some menus are links, others are only buttons. */
export function readMenu() {
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const label = (el) => {
    const lines = (el?.innerText || "").replace(/\d+(:\d{2})+|\d+\s*\/\s*\d+/g, "").split("\n"); // without "11:15" or "3/5"
    return lines.map(clean).find((l) => /\p{L}/u.test(l)) || "";
  };
  const words = (t) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const trim = (p) => p.replace(/\/+$/, "");
  const folder = (p) => trim(p).replace(/[^/]*$/, "");
  const here = trim(location.pathname);
  const links = [...document.querySelectorAll("a[href]")].filter(
    (a) => a.origin === location.origin && here.split("/").length > 2 && folder(a.pathname) === folder(here),
  );
  const paths = [...new Set(links.map((a) => trim(a.pathname)))];

  // the lesson's own line in the menu
  let slug = here.split("/").pop();
  try {
    slug = decodeURIComponent(slug);
  } catch {}
  const isThis = (el) => words(label(el)) === words(slug);
  const marked = [...document.querySelectorAll('[aria-current="page"], [aria-current="true"], [aria-current="step"]')];
  const current =
    links.find((a) => trim(a.pathname) === here) ||
    marked.find(isThis) ||
    marked[0] ||
    [...document.querySelectorAll("button, li, [role], div, span, p")].findLast((el) => el.childElementCount === 0 && isThis(el) && getComputedStyle(el).cursor === "pointer");

  // from there, go back and up until a line that isn't a lesson: that's the module's name
  const shape = (el) => [el, ...el.children].map((x) => x.tagName).join(" ");
  const isLesson = (prev, el) => (links.includes(current) ? links.some((a) => prev.contains(a)) : shape(prev) === shape(el));
  let group = "";
  for (let el = current; el && !group && !el.matches("body, nav, aside, main"); el = el.parentElement) {
    for (let prev = el.previousElementSibling; prev && !group; prev = prev.previousElementSibling) if (!isLesson(prev, el)) group = label(prev);
  }
  if (/%|complete|^(expand|collapse|search|back)\b/i.test(group) || group.length > 90) group = "";

  // the whole menu: everything around that line, until the video or the text begins
  let box = current;
  while (box && box.parentElement !== document.body && box.parentElement && !box.parentElement.querySelector("video, iframe, main, article, pre, textarea")) box = box.parentElement;
  const inMenu = [...(box ?? document).querySelectorAll(box ? "*" : "aside *, nav *")].filter((el) => el.childElementCount < 3);
  // "Module 2: HTML for Structure", for every module, also the closed ones
  const modules = new Map();
  for (const el of inMenu.sort((a, b) => a.childElementCount - b.childElementCount)) {
    const name = label(el);
    const number = /^(?:module|unit|week|section|chapter|part|level|الوحدة|القسم)\s*(\d+)(?![\d.]*\d)/i.exec(name)?.[1];
    if (number && name.length < 120 && !modules.has(number)) modules.set(number, name);
  }
  // every short text that could be the real name of the course or of the lesson
  const names = [...inMenu, ...document.querySelectorAll("h1, h2, h3, a, aside *, nav *, header *")]
    .filter((el) => el.childElementCount < 3)
    .map((el) => label(el))
    .filter((t) => t.length > 2 && t.length < 120 && !/^\d+[.)]\s/.test(t)); // "2. Small steps" is a chapter of the text

  return {
    url: location.href,
    site: location.hostname.replace(/^www\./, ""),
    menuTitle: paths.includes(here) ? label(current) : "",
    group,
    modules: [...modules.values()],
    order: paths.includes(here) ? paths.indexOf(here) : null,
    names: [...new Set(names)].slice(0, 800),
  };
}

export function seekVideo(seconds) {
  const video = [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return false;
  video.currentTime = seconds;
  video.play().catch(() => {}); // some sites only allow play after a click on the page
  return true;
}
