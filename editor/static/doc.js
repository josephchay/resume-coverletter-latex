/*
 * The content of a document, without the form around it: its fields in reading order, their text, and changing text.
 * Finding, checking, comparing and matching all work on this. Nothing in here touches the page.
 */

import { plain } from "./rich.js";

/** What the details of a cover letter are called. */
export const LABELS = {
  senderrole: "Position", jobtitle: "Position", companyname: "Company", companyindustry: "What the company does",
  recipientname: "Addressed to", recipientaddress: "Street address", recipientcity: "Postcode and city", recipient: "Recipient",
  applicationtitle: "Heading", subject: "Heading", salutation: "Greeting", closing: "Sign-off",
  sendername: "Name", senderaddress: "Street address", sendercity: "Postcode and city", senderphone: "Phone", senderemail: "Email",
  letterdate: "Date", today: "Today’s date",
};
export const JOB = ["senderrole", "companyname", "companyindustry"];
export const RECIPIENT = ["recipientname", "recipientaddress", "recipientcity", "recipient"];
export const SENDER = ["sendername", "senderaddress", "sendercity", "senderphone", "senderemail"];

/** What the settings in doc.setup are called, colours included. */
export const SETUP = {
  paper: "Paper", top: "Top margin", bottom: "Bottom margin", left: "Left margin", right: "Right margin", font: "Font", size: "Text size",
  stretch: "Line spacing", paragraphgap: "Between paragraphs", headsize: "Size", headcolor: "Colour", headrule: "Line below section titles",
  sectionabove: "Space above", sectionbelow: "Space below", bullet: "Bullet sign", bulletgap: "Between bullets",
  entryright: "Kept free under the dates", linkarrow: "Arrow after links", pagenumber: "Page number", footername: "Full name in the footer",
  primaryColor: "Accent colour", accent: "Accent colour", textcolor: "Text colour", secondary: "Second colour",
};
/** A length such as "0.4cm": its number and its unit. */
export const UNIT = /^(\d*\.?\d+)(mm|cm|in|pt|em|ex)?$/;
export const MILLIMETRES = { mm: 1, cm: 10, in: 25.4, pt: 0.35146, em: 3.5, ex: 1.5 };

/**
 * Every field of a document, top to bottom:
 *
 *   key      names the field in the form
 *   owner    the part of the doc that holds it, and `prop`, its name there: owner[prop] is a list of nodes or a string
 *   kind     name, contact, address (a contact's link), section, note, heading, title, date, subtitle, tagline, bullet,
 *            paragraph, detail (of a letter), tex, or footnote (`note` is its number within the field with this key)
 *   hidden   true when it is not printed
 *   folded   true when that is because of its own row, not because of the whole entry or section
 *   where    where it is, in words
 *   section, item   the section and the entry it is in, for a resume
 */
export function fieldsOf(doc) {
  const found = [];
  const add = (owner, prop, kind, place, key = `${owner.id}.${prop}`) => {
    if (owner[prop] == null) return;
    const field = { key, owner, prop, kind, hidden: false, ...place };
    found.push(field);
    notesIn(owner[prop]).forEach(({ node, hidden }, note) => {
      found.push({ ...field, owner: node, prop: "c", kind: "footnote", note, hidden: field.hidden || hidden });
    });
  };
  const rows = (list, kind, place) => {
    for (const row of list || []) {
      const here = { ...place, hidden: place.hidden || row.hidden, folded: place.folded || row.hidden };
      add(row, "text", kind, here);
      rows(row.sub, kind, here);
    }
  };

  if (doc.kind === "letter") {
    const details = (names) => names.forEach((name) => add(doc.fields, name, "detail", { where: LABELS[name] }, `field:${name}`));
    details([...JOB, ...RECIPIENT, "applicationtitle", "subject", "salutation"]);
    doc.paras.forEach((para, index) => rows([para], "paragraph", { hidden: false, where: `Paragraph ${index + 1}` }));
    details(["closing", ...SENDER, "letterdate"]);
    return found;
  }

  if (doc.header) {
    add(doc.header, "name", "name", { where: "Name" }, "name");
    for (const contact of doc.header.contacts) {
      add(contact, "text", "contact", { hidden: contact.hidden, where: "Contact" });
      add(contact, "url", "address", { hidden: contact.hidden, where: "Contact" });
    }
  }
  for (const section of doc.sections) {
    const title = titleOf(section, "Untitled section");
    const place = { hidden: section.hidden, section, where: title };
    add(section, "title", "section", place);
    add(section, "note", "note", place);
    for (const item of section.items) {
      const name = titleOf(item, "");
      const here = { hidden: section.hidden || item.hidden, section, item, where: name ? `${title} › ${name}` : title };
      if (item.kind === "heading") add(item, "title", "heading", here);
      else for (const prop of ["title", "date", "subtitle", "tagline"]) add(item, prop, prop, here);
      rows(item.bullets, "bullet", here);
      rows(item.paras, "paragraph", here);
      add(item, "tex", "tex", here);
    }
  }
  return found;
}

/** The footnotes in some nodes, in order. */
function notesIn(nodes, hidden = false) {
  if (typeof nodes === "string") return [];
  return nodes.flatMap((node) => {
    if (node.t === "note") return [{ node, hidden }];
    return node.c ? notesIn(node.c, hidden || node.t === "off") : [];
  });
}

/** What to call a section or an entry. */
export const titleOf = (node, otherwise) => plain(node.title).trim() || plain(node.subtitle).trim() || otherwise;

/** The fields that are printed. */
export const printedFields = (doc) => fieldsOf(doc).filter((field) => !field.hidden);

// ---------------------------------------------------------------- text

const CHIP = "\ufffc"; // stands for something that is not text: a footnote, a letter detail or raw LaTeX

/**
 * The text of some nodes, one character for everything the cursor steps over, so that places in it are places in the
 * field. With `printed`, hidden parts count but cannot be read.
 */
export function flat(nodes, printed = false) {
  return (nodes || []).map((node) => {
    if (typeof node === "string") return node;
    if (node.t === "br") return "\n";
    if (!node.c || node.t === "note") return CHIP;
    return printed && node.t === "off" ? CHIP.repeat(flat(node.c).length) : flat(node.c, printed);
  }).join("");
}

/** The text of a field from fieldsOf(). */
export const textOf = ({ owner, prop }, printed) => (typeof owner[prop] === "string" ? owner[prop] : flat(owner[prop], printed));

/** The nodes with the text between two places replaced. The new text gets the formatting of what it replaces. */
export function replaceText(nodes, start, end, text) {
  if (typeof nodes === "string") return nodes.slice(0, start) + text + nodes.slice(end);
  let at = 0, placed = false;
  const walk = (list) => list.flatMap((node) => {
    if (typeof node !== "string") {
      if (node.c && node.t !== "note") {
        const inner = walk(node.c);
        return inner.length ? [{ ...node, c: inner }] : [];
      }
      at += 1;
      return [node];
    }
    const from = at;
    at += node.length;
    if (at <= start || from >= end) return [node];
    const rest = node.slice(0, Math.max(0, start - from)) + (placed ? "" : text) + node.slice(end - from);
    placed = true;
    return rest ? [rest] : [];
  });
  return walk(nodes);
}

/** Make several changes: [{ field, start, end, text }], all found in the document as it is now. */
export function applyChanges(changes) {
  for (const { field, start, end, text } of [...changes].sort((a, b) => b.start - a.start)) {
    field.owner[field.prop] = replaceText(field.owner[field.prop], start, end, text);
  }
}

// ---------------------------------------------------------------- links

/** Every link in some nodes, in order. Footnotes are fields of their own. */
export function linksIn(nodes, printed = false) {
  if (typeof nodes === "string") return [];
  return (nodes || []).flatMap((node) => {
    if (node.t === "a") return [node];
    return node.c && node.t !== "note" && !(printed && node.t === "off") ? linksIn(node.c, printed) : [];
  });
}

/** The same nodes with each link's address passed through `change(url, index)`. */
export function changeLinks(nodes, change) {
  let index = -1;
  const walk = (list) => list.map((node) => {
    if (node.t === "a") {
      index += 1;
      return { ...node, url: change(node.url, index) };
    }
    return node.c && node.t !== "note" ? { ...node, c: walk(node.c) } : node;
  });
  return walk(nodes);
}

// ---------------------------------------------------------------- searching

const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** What to look for. Straight quotes also find the curly ones the editor writes. */
export function pattern(query, { matchCase = false, wholeWords = false } = {}) {
  let source = escapeRegExp(query).replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, '["“”]');
  if (wholeWords) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  return new RegExp(source, matchCase ? "gu" : "giu");
}

/**
 * Every place where `query` occurs: [{ field, start, end }]. With `links` it looks at the addresses behind links
 * instead of the text; a match then also has `link`, the number of the link within its field.
 */
export function findIn(doc, query, { links = false, printed = false, ...how } = {}) {
  if (!query) return [];
  const wanted = pattern(query, how);
  const places = (text) => [...text.matchAll(wanted)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  return fieldsOf(doc).filter((field) => !(printed && field.hidden)).flatMap((field) => {
    if (!links) return field.kind === "address" ? [] : places(textOf(field, printed)).map((place) => ({ field, ...place }));
    if (field.kind === "address") return places(field.owner.url).map((place) => ({ field, ...place }));
    return linksIn(field.owner[field.prop]).flatMap((link, index) => places(link.url).map((place) => ({ field, link: index, ...place })));
  });
}

/** Replace matches of findIn() with `text`. */
export function replaceMatches(matches, text) {
  applyChanges(matches.filter((match) => match.link == null).map((match) => ({ ...match, text })));
  const inLinks = Map.groupBy(matches.filter((match) => match.link != null), (match) => match.field);
  for (const [{ owner, prop }, found] of inLinks) {
    owner[prop] = changeLinks(owner[prop], (url, index) =>
      found.filter((match) => match.link === index).sort((a, b) => b.start - a.start)
        .reduce((address, { start, end }) => address.slice(0, start) + text + address.slice(end), url));
  }
}
