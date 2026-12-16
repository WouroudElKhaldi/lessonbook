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

export function placeLesson({ url, site, title, menuTitle = "", channel = "", names = [], group = "", order = null }) {
  const slug = slugs(url);
  const course = realName(slug.course, names) || readable(slug.course);
  const isCourse = words(group).join(" ") === words(course).join(" ");
  return {
    courseId: slug.course || channel ? `${site}/${slug.course || channel}` : "",
    course: course || channel || site,
    group: (isCourse ? "" : group) || (/^\d+$/.test(slug.group) ? "" : readable(slug.group)),
    title: menuTitle || realName(slug.lesson, names) || title || readable(slug.lesson),
    order,
  };
}

/** Courses, their groups and their lessons, in the order of the course itself. */
export function courseTree(lessons) {
  const courses = new Map();
  for (const l of lessons) {
    const key = l.courseId || `name:${l.course}`;
    if (!courses.has(key)) courses.set(key, { name: l.course, count: 0, groups: new Map() });
    const course = courses.get(key);
    course.count++;
    if (!course.groups.has(l.group)) course.groups.set(l.group, []);
    course.groups.get(l.group).push(l);
  }
  const place = (l) => l.order ?? Number.MAX_SAFE_INTEGER;
  return [...courses.values()].map((c) => ({
    ...c,
    groups: [...c.groups]
      .map(([name, list]) => ({ name, lessons: list.sort((a, b) => place(a) - place(b) || a.savedAt.localeCompare(b.savedAt)) }))
      .sort((a, b) => place(a.lessons[0]) - place(b.lessons[0])),
  }));
}
