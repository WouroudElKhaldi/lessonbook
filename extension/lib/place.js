// Where a lesson belongs: course > group > lesson. The address says which course and lesson, the page has their real names.
const COURSE = /^(courses?|learn|class|classes|programs?|paths?|tracks?)$/;
const GROUP = /^(modules?|sections?|units?|weeks?)$/;
const NOT_A_NAME = /^(home|learn|lectures?|lessons?|chapters?|videos?|watch|view|\d+|[0-9a-f-]{20,})$/i;

const words = (s) =>
  s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

const readable = (slug) => {
  const text = words(slug).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function slugs(address) {
  const { pathname, hash } = new URL(address);
  const route = /^#!?\//.test(hash) ? hash.replace(/^#!?/, "") : ""; // some platforms keep the lesson in "#/lesson/3"
  const parts = `${pathname}/${route}`.split("/").filter(Boolean).map(decode);
  const after = (pattern, from = 0) => parts.findIndex((_, n) => n > from && pattern.test(parts[n - 1]));
  const course = after(COURSE);
  const group = course < 0 ? -1 : after(GROUP, course + 1);
  const lesson = parts.findLastIndex((p, i) => i > Math.max(course, group) && !NOT_A_NAME.test(p));
  return { course: parts[course] ?? "", group: parts[group] ?? "", lesson: course < 0 ? "" : (parts[lesson] ?? "") };
}

/** The text on the page that looks most like the slug: "garden-basics" finds "Garden Basics: Growing Your First Plants". */
export function realName(slug, names) {
  const wanted = words(slug);
  if (!wanted.length) return "";
  let best = { score: 0.6, name: "" };
  for (const name of names) {
    const has = words(name);
    const common = wanted.filter((w) => has.includes(w)).length / wanted.length;
    const score = common - Math.max(0, has.length - wanted.length) * 0.01; // between two matches, the shorter one
    if (score > best.score) best = { score, name };
  }
  return best.name;
}

const ICONS = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F|\u200D|\s)+/u;
const NUMBER = /^\d+(\.\d+)+(?!\d)/; // "2.2.1 Links practice"
const MODULE = /^(\p{L}+)\s*(\d+)(?![\d.]*\d)/u; // "Module 2: HTML for structure"
const same = (a, b) => words(a).join(" ") === words(b).join(" ");

/** The lesson's own number in the course, from its title or its address: "2.2.1", or "". */
const numberOf = ({ title, url }) => NUMBER.exec(title.replace(ICONS, ""))?.[0] ?? (url ? (NUMBER.exec(slugs(url).lesson)?.[0] ?? "") : "");

/** "🌱 How plants drink" is called "1.1 How plants drink" in its course. */
function plainTitle(title, url) {
  const text = title.replace(ICONS, "");
  if (!text || text === title) return title;
  const number = numberOf({ title: text, url });
  return number && !/^\d/.test(text) ? `${number} ${text}` : text;
}

/**
 * Puts right what one page alone can't know. `seen` is what the course's menu says now: { modules, course }.
 * A lesson is never the module of the next lesson, and lesson 2.3 belongs to Module 2. Courses without modules stay as they are.
 */
export function tidyCourse(lessons, seen = {}) {
  const titled = lessons.map((l) => ({ ...l, title: plainTitle(l.title, l.url) }));
  const modules = new Map();
  for (const name of [...(seen.modules ?? []), ...titled.map((l) => l.group)]) {
    const number = MODULE.exec(name)?.[2];
    if (number && name.length > (modules.get(number)?.length ?? 0)) modules.set(number, name);
  }
  const word = MODULE.exec([...modules.values()][0] ?? "")?.[1];
  return titled.map((l, i) => {
    const number = numberOf(l);
    const first = number.split(".")[0];
    const aLesson = titled.some((x) => same(x.title, l.group)) || (NUMBER.test(l.group) && !number.startsWith(`${NUMBER.exec(l.group)[0]}.`));
    let group = aLesson ? "" : l.group;
    if (number && word && (!group || NUMBER.test(group) || same(group, `${word} ${first}`))) group = modules.get(first) ?? `${word} ${first}`;
    const course = seen.course && l.course === readable(slugs(l.url).course) ? seen.course : l.course;
    const was = lessons[i];
    return was.title === l.title && was.group === group && was.course === course ? was : { ...l, group, course };
  });
}

export function placeLesson({ url, site, title, menuTitle = "", channel = "", names = [], group = "", order = null }) {
  const slug = slugs(url);
  const course = realName(slug.course, names) || readable(slug.course);
  const isCourse = words(group).join(" ") === words(course).join(" ");
  return {
    courseId: slug.course || channel ? `${site}/${slug.course || channel}` : "",
    course: course || channel || site,
    group: (isCourse ? "" : group) || (/^\d+$/.test(slug.group) ? "" : readable(slug.group)),
    title: plainTitle(menuTitle || realName(slug.lesson, names) || title || readable(slug.lesson), url),
    order,
  };
}

/** The order of the course's own menu. Without it, the lessons' own numbers (2.2 comes before 2.10), then the order you studied in. */
function inOrder(lessons) {
  const menu = lessons.every((l) => Number.isInteger(l.order));
  const key = (l) => {
    if (menu) return [l.order];
    const number = numberOf(l);
    return number ? number.split(".").map(Number) : [Number.MAX_SAFE_INTEGER];
  };
  const compare = (a, b) => {
    for (let n = 0; n < Math.max(a.length, b.length); n++) if ((a[n] ?? -1) !== (b[n] ?? -1)) return (a[n] ?? -1) - (b[n] ?? -1);
    return 0;
  };
  return [...lessons].sort((a, b) => compare(key(a), key(b)) || a.savedAt.localeCompare(b.savedAt));
}

/** Courses, their groups and their lessons. A course without groups has one group with no name. */
export function courseTree(lessons) {
  const courses = new Map();
  for (const l of lessons) {
    const key = l.courseId || `name:${l.course}`;
    if (!courses.has(key)) courses.set(key, []);
    courses.get(key).push(l);
  }
  return [...courses.values()].map((list) => {
    const groups = new Map();
    for (const l of inOrder(list)) groups.set(l.group, [...(groups.get(l.group) ?? []), l]);
    return { name: list[0].course, count: list.length, groups: [...groups].map(([name, of]) => ({ name, lessons: of })) };
  });
}
