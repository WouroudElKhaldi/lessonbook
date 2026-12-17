// Makes a Word file from a page of the book. A .docx is a zip with a few XML files in it.
const RTL = /([\p{Script=Arabic}\p{Script=Hebrew}](?:[^\p{Script=Latin}]*[\p{Script=Arabic}\p{Script=Hebrew}])?)/u;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

const xmlText = (s) =>
  s
    .toWellFormed()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Word refuses a file that has them
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const firstLetter = (text) => text.match(/\p{L}/u)?.[0] ?? "";
const isRtl = (text) => RTL.test(firstLetter(text));

/** Arabic and English in one line: each piece says its own direction, or Word mixes up the order. */
function run(text, bold, rtlLine) {
  return text
    .split(RTL)
    .map((piece, n) => {
      if (!piece) return "";
      const rtl = n % 2 === 1 || (rtlLine && !/[\p{Script=Latin}\d]/u.test(piece));
      const lines = piece.replace(/\r\n?/g, "\n").replaceAll("\t", "    ").split("\n");
      const props = `${bold ? "<w:b/><w:bCs/>" : ""}${rtl ? "<w:rtl/>" : ""}`;
      return `<w:r>${props && `<w:rPr>${props}</w:rPr>`}${lines.map((l) => `<w:t xml:space="preserve">${xmlText(l)}</w:t>`).join("<w:br/>")}</w:r>`;
    })
    .join("");
}

function runs(node, rtlLine, bold = false) {
  return [...node.childNodes]
    .map((n) => {
      if (n.nodeType === Node.TEXT_NODE) return run(n.data, bold, rtlLine);
      return (n.matches(".quiet") ? run("  ", false, rtlLine) : "") + runs(n, rtlLine, bold || n.matches("strong"));
    })
    .join("");
}

const STYLE = { H1: "Heading1", H2: "Heading2", H3: "Heading3", SUMMARY: "Heading3", DT: "Term", PRE: "Code" };

function body(page) {
  let lists = 0; // each list has its own number, so each one starts at 1
  const numbers = [];
  const paragraph = (el, style, extra = "") => {
    const rtl = style !== "Code" && isRtl(el.textContent);
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${extra}${rtl ? "<w:bidi/>" : ""}</w:pPr>${runs(el, rtl)}</w:p>`;
  };
  const walk = (el, taught) => {
    if (el.matches("ul, ol")) {
      lists++;
      numbers.push(`<w:num w:numId="${lists}"><w:abstractNumId w:val="${el.matches("ol") ? 1 : 0}"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`);
      return [...el.children].map((li) => paragraph(li, "ListParagraph", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${lists}"/></w:numPr>`)).join("");
    }
    if (el.matches(".label")) return paragraph(el, taught ? "TaughtLabel" : "Label");
    if (el.matches("p, dd, h1, h2, h3, summary, dt, pre")) return paragraph(el, el.matches(".title") ? "Title" : el.matches(".one") ? "Lead" : el.matches(".quiet") ? "Quiet" : (STYLE[el.tagName] ?? (taught ? "Taught" : "Normal")));
    return [...el.children].map((c) => walk(c, taught || el.matches(".taught"))).join("");
  };
  return { xml: walk(page, false), numbers: numbers.join("") };
}

// id, name, paragraph look, letter look
const style = (id, name, p, r) => `<w:style w:type="paragraph" ${id === "Normal" ? 'w:default="1" ' : ""}w:styleId="${id}"><w:name w:val="${name}"/>${id === "Normal" ? "" : '<w:basedOn w:val="Normal"/>'}<w:qFormat/><w:pPr>${p}</w:pPr><w:rPr>${r}</w:rPr></w:style>`;
const size = (n) => `<w:sz w:val="${n * 2}"/><w:szCs w:val="${n * 2}"/>`;
const space = (before, after) => `<w:spacing w:before="${before * 20}" w:after="${after * 20}"/>`;
const BOLD = "<w:b/><w:bCs/>";
const BOX = '<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="B79BF5"/></w:pBdr>';
const STYLES = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Arial"/>${size(11.5)}</w:rPr></w:rPrDefault></w:docDefaults>${[
  style("Normal", "Normal", '<w:spacing w:after="160" w:line="300" w:lineRule="auto"/>', ""),
  style("Title", "Title", space(0, 6), BOLD + size(26)),
  style("Heading1", "heading 1", `<w:keepNext/>${space(0, 10)}<w:outlineLvl w:val="0"/>`, `${BOLD}<w:color w:val="6B45C4"/>${size(21)}`),
  style("Heading2", "heading 2", `<w:keepNext/>${space(18, 6)}<w:outlineLvl w:val="1"/>`, BOLD + size(15)),
  style("Heading3", "heading 3", `<w:keepNext/>${space(14, 4)}<w:outlineLvl w:val="2"/>`, BOLD + size(12.5)),
  style("Term", "Term", `<w:keepNext/>${space(4, 0)}`, BOLD),
  style("Label", "Label", `<w:keepNext/>${space(4, 0)}`, `${BOLD}<w:color w:val="5C594F"/>${size(10)}`),
  style("Quiet", "Quiet", space(0, 8), `<w:color w:val="5C594F"/>${size(10)}`),
  style("Lead", "Lead", space(4, 10), BOLD + size(14)),
  style("Taught", "Taught", `${BOX}${space(0, 8)}<w:ind w:left="240"/>`, ""),
  style("TaughtLabel", "Taught label", `<w:keepNext/>${BOX}${space(4, 0)}<w:ind w:left="240"/>`, `${BOLD}<w:color w:val="5C594F"/>${size(10)}`),
  style("ListParagraph", "List Paragraph", space(0, 5), ""),
  style("Code", "Code", `<w:shd w:val="clear" w:color="auto" w:fill="F0EBE0"/>${space(4, 8)}`, `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>${size(9.5)}`),
].join("")}</w:styles>`;

const level = (id, kind, text) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${kind}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="500" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`;
const relations = (list) => `${XML}<Relationships xmlns="${PACKAGE}/relationships">${list.map(([type, target], n) => `<Relationship Id="r${n + 1}" Type="${OFFICE}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
const part = (name, type) => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = ~0;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** A zip without compression. `files` is { name: text }. */
export function zip(files) {
  const chunks = [];
  const index = [];
  let at = 0;
  const numbers = (list) => {
    const view = new DataView(new ArrayBuffer(list.reduce((sum, [bytes]) => sum + bytes, 0)));
    let p = 0;
    for (const [bytes, value] of list) {
      bytes === 2 ? view.setUint16(p, value, true) : view.setUint32(p, value, true);
      p += bytes;
    }
    return new Uint8Array(view.buffer);
  };
  for (const [name, text] of Object.entries(files)) {
    const [title, data] = [name, text].map((s) => new TextEncoder().encode(s));
    // version, UTF-8 names, no compression, time, date (1 Jan 1980), checksum, sizes, name length, nothing extra
    const about = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(data)], [4, data.length], [4, data.length], [2, title.length], [2, 0]];
    const head = numbers([[4, 0x04034b50], ...about]);
    index.push(numbers([[4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), title);
    chunks.push(head, title, data);
    at += head.length + title.length + data.length;
  }
  const length = index.reduce((sum, b) => sum + b.length, 0);
  const count = index.length / 2;
  return new Blob([...chunks, ...index, numbers([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, length], [4, at], [2, 0]])], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

export function docx(page) {
  const { xml, numbers } = body(page);
  return zip({
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part("document", "document.main")}${part("styles", "styles")}${part("numbering", "numbering")}</Types>`,
    "_rels/.rels": relations([["officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relations([["styles", "styles.xml"], ["numbering", "numbering.xml"]]),
    "word/styles.xml": STYLES,
    "word/numbering.xml": `${XML}<w:numbering ${W}>${level(0, "bullet", "•")}${level(1, "decimal", "%1.")}${numbers}</w:numbering>`,
    "word/document.xml": `${XML}<w:document ${W}><w:body>${xml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}
