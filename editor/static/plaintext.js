/* A document as plain text, for application forms and emails. */

const TEX_WORDS = [[/\\LaTeX(?![A-Za-z])/g, "LaTeX"], [/\\TeX(?![A-Za-z])/g, "TeX"], [/\\circ(?![A-Za-z])/g, "°"], [/\\(right)?arrow(?![A-Za-z])/g, "→"]];
const RULE = "-";

/** What some LaTeX says, without its commands. */
const readable = (tex) => TEX_WORDS.reduce((text, [command, word]) => text.replace(command, word), tex)
  .replace(/\\[A-Za-z]+\*?(\[[^\]]*\])?/g, " ").replace(/[{}$\\]/g, "").replace(/\s+/g, " ").trim();

const today = () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** Turns nodes into text. `fields` are the details of a letter; with `addresses`, web addresses follow the text of a link. */
function reader({ fields = {}, addresses = false }) {
  const read = (nodes, inside = []) => (nodes || []).map((node) => {
    if (typeof node === "string") return node;
    if (node.t === "br") return "\n";
    if (node.t === "tex") return readable(node.tex);
    if (node.t === "off") return "";
    if (node.t === "note") return ` (${read(node.c, inside).trim()})`;
    if (node.t === "var") {
      const name = node.name === "jobtitle" ? "senderrole" : node.name;
      return name === "today" ? today() : inside.includes(name) ? "" : read(fields[name], [...inside, name]);
    }
    const text = read(node.c, inside);
    const plain = (address) => address.replace(/^https?:\/\/(www\.)?|\/$/g, "");
    return addresses && node.t === "a" && /^https?:/.test(node.url) && !text.includes(plain(node.url)) ? `${text} (${node.url})` : text;
  }).join("");
  return (nodes) => read(nodes).replace(/[^\S\n]+/g, " ").trim();
}

export function asText(doc, { addresses = true } = {}) {
  return doc.kind === "letter" ? letterText(doc) : resumeText(doc, reader({ addresses }));
}

/** One entry of a resume, for forms that ask for every job separately. */
export const itemText = (item) => `${itemLines(item, reader({}))}\n`;

const shown = (list) => (list || []).filter((one) => !one.hidden);

function itemLines(item, text) {
  const bullets = (list, level = 0) => shown(list).flatMap((bullet) =>
    [text(bullet.text) && `${"  ".repeat(level)}${RULE} ${text(bullet.text).replaceAll("\n", " ")}`, ...bullets(bullet.sub, level + 1)]).filter(Boolean);
  const date = text(item.date), title = text(item.title) || text(item.subtitle);
  return [
    [title, date && `(${date})`].filter(Boolean).join(" "), text(item.title) && text(item.subtitle), text(item.tagline),
    ...bullets(item.bullets), shown(item.paras).map((para) => text(para.text)).filter(Boolean).join("\n\n"), item.tex && readable(item.tex),
  ].filter(Boolean).join("\n");
}

function resumeText(doc, text) {
  const blocks = [];
  if (doc.header) blocks.push([text(doc.header.name), shown(doc.header.contacts).map((contact) => text(contact.text)).filter(Boolean).join(" | ")].join("\n"));
  for (const section of shown(doc.sections)) {
    const note = text(section.note);
    blocks.push(`${text(section.title).toUpperCase()}${note ? `\n(${note})` : ""}`);
    blocks.push(...shown(section.items).map((item) => itemLines(item, text)));
  }
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}

/** A whole letter, or with `body` only what belongs into an email: from the greeting to the name. */
export function letterText({ fields, paras }, { body = false } = {}) {
  const text = reader({ fields });
  const lines = (...names) => names.map((name) => text(fields[name])).filter(Boolean).join("\n");
  const blocks = [
    ...(body ? [] : [lines("sendername", "senderaddress", "sendercity", "senderphone", "senderemail"), lines("letterdate"),
      lines("recipient", "companyname", "recipientname", "recipientaddress", "recipientcity"), lines("applicationtitle") || lines("subject")]),
    lines("salutation"), ...paras.filter((para) => !para.hidden).map((para) => text(para.text)),
    lines("closing", "sendername"),
  ];
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}
