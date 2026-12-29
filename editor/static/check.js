/*
 * What could be improved in a document. check() only looks; nothing is changed until the user picks a fix.
 *
 * A finding is
 *   { id, group, text, places: [{ field, start, end }], fixes: [{ label, changes }] }
 *
 * `id` names it, so that it can be ignored. `changes` are for applyChanges() in doc.js; a fix that does something else has
 * `edit`, a function that changes the document, instead. Places without start and end mean the whole field. A finding can
 * also be a collection of smaller ones, in `parts`.
 */

import { plain } from "./rich.js";
import { LABELS, fieldsOf, linksIn, pattern, textOf, titleOf } from "./doc.js";
import { LONG, SHORT, dayOf, newestFirst, readDates, span } from "./dates.js";

export const GROUPS = { problem: "To fix first", spelling: "Spelling", consistency: "Consistency", wording: "Wording" };
const PROSE = new Set(["section", "heading", "title", "subtitle", "tagline", "bullet", "paragraph", "note", "footnote", "detail"]);
const NO_PROSE = new Set(["sendername", "senderaddress", "sendercity", "senderphone", "senderemail", "companyname",
  "recipientname", "recipientaddress", "recipientcity", "recipient", "letterdate"]); // details that are names and numbers
const LONG_BULLET = 40; // words
const COMPANY_FORMS = new Set(["sdn", "bhd", "berhad", "gmbh", "pte", "pty", "plc", "llc", "llp", "inc", "ltd", "corp", "srl", "spa", "kgaa"]);

/**
 * context: {
 *   names      from readNames()
 *   spelling   { wrong: { word: suggestions }, regional: { word: [language, pairs] } } from the server, for wordsToLookUp()
 *   missing    keys of letter details that still have to be filled in
 *   images     names of the pictures in the project folder
 *   others     company names of the other letters
 *   contact    { phone, email } of the resume, for letters
 *   ignored    ids of the findings the user does not want to see, as a Set
 *   today      a Date
 * }
 */
export function check(doc, context) {
  const fields = fieldsOf(doc).filter((field) => !field.hidden);
  const prose = fields.filter((field) => PROSE.has(field.kind) && !NO_PROSE.has(field.prop))
    .map((field) => ({ field, text: textOf(field, true) }));
  const look = { doc, fields, prose, ...context };
  return [
    ...(doc.kind === "letter" ? letterRules : resumeRules), linkTargets, contactLinks, misspelled, regional, namesOfTools, repeated, punctuation, ...styleRules(doc),
  ].flatMap((rule) => rule(look)).filter(({ id }) => !context.ignored.has(id));
}

const styleRules = (doc) => (doc.kind === "letter" ? [] : [dateStyle, monthNames, dateOrder, fullStops, longBullets, firstPerson]);

const quote = (text) => `“${text.length > 60 ? `${text.slice(0, 58).trimEnd()}…` : text}”`;
const times = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const change = ({ field, start, end }, text) => ({ field, start, end, text });

// ---------------------------------------------------------------- words

const ADDRESS_RE = /\S*(?::\/\/|www\.|@|[\p{L}\p{N}]\.\p{L})\S*/gu; // web and email addresses, file names, Node.js
const WORD_RE = /(?<![\p{L}\p{N}_&])\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*(?![\p{L}\p{N}_+#])/gu;
const isName = (word) => /\p{Ll}\p{Lu}/u.test(word) || word === word.toUpperCase(); // PyTorch, IPS

const wordsOf = (text) => [...text.replace(ADDRESS_RE, (address) => " ".repeat(address.length)).matchAll(WORD_RE)]
  .map((m) => ({ word: m[0].replaceAll("’", "'"), start: m.index, end: m.index + m[0].length }));

/** Read skills.txt: { all: [{ name, forms }], known: words that are right, styled: Map of simplified name -> name }. */
export function readNames(text) {
  const all = text.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#")).map((line) => {
    const [name, others = ""] = line.split(/:\s+/);
    return { name: name.trim(), forms: [name, ...others.split(",")].map((form) => form.trim()).filter(Boolean) };
  });
  const known = new Set(all.flatMap(({ forms }) => forms.flatMap((form) => form.toLowerCase().split(/[\s/]+/))));
  // Names that are not simply written like a word. Three capitals could be any abbreviation.
  const styled = new Map(all.filter(({ name }) => /.\p{Lu}|[.\d]/u.test(name) && !/^\p{Lu}{1,3}$/u.test(name)).map(({ name }) => [simple(name), name]));
  return { all, known, styled };
}
const simple = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}+#]/gu, "");

/** The different words of a document that a dictionary should know. */
export function wordsToLookUp(doc, names) {
  const words = new Set();
  for (const field of fieldsOf(doc)) {
    if (field.hidden || !PROSE.has(field.kind) || NO_PROSE.has(field.prop)) continue;
    for (const { word } of wordsOf(textOf(field, true))) {
      if (!isName(word) && !names.known.has(word.toLowerCase()) && !COMPANY_FORMS.has(word.toLowerCase())) words.add(word);
    }
  }
  return [...words];
}

/** How many typing mistakes apart two words are: a letter too many, too few, different, or swapped with the next. */
function distance(a, b) {
  const rows = [[...Array(b.length + 1).keys()]];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** For sorting suggestions: "testing" is a better guess for "testings" than "tastings" is. */
function unlike(word, suggestion) {
  const [a, b] = [word.toLowerCase(), suggestion.toLowerCase()];
  let same = 0;
  while (same < b.length && a[same] === b[same]) same += 1;
  return distance(a, b) - same / 100;
}

/** Whether a suggestion is so close that the word is probably a typing mistake, not a name the dictionary lacks. */
function isClose(word, suggestion) {
  if (word.length < 5 || suggestion.includes(" ") || (suggestion.includes("'") && !word.includes("'"))) return false;
  const far = distance(word.toLowerCase(), suggestion.toLowerCase());
  return far < 2 || (far === 2 && word.length > 8 && word[0].toLowerCase() === suggestion[0].toLowerCase());
}

function misspelled({ prose, names, spelling }) {
  const places = Map.groupBy(prose.flatMap(({ field, text }) => wordsOf(text).filter(({ word }) => word in spelling.wrong).map((place) => ({ field, ...place }))),
    ({ word }) => word);
  const found = [], unknown = [];
  for (const [word, where] of places) {
    if (names.styled.has(simple(word))) continue; // namesOfTools() has a better suggestion
    const close = spelling.wrong[word].filter((suggestion) => isClose(word, suggestion)).sort((a, b) => unlike(word, a) - unlike(word, b)).slice(0, 3);
    if (!close.length) unknown.push({ id: `word ${word}`, word, text: word, places: where, fixes: [] });
    else {
      found.push({
        id: `word ${word}`, group: "spelling", text: quote(word), word, places: where,
        fixes: close.map((suggestion) => ({ label: suggestion, changes: where.map((place) => change(place, suggestion)) })),
      });
    }
  }
  if (unknown.length) found.push({ id: "unknown words", group: "spelling", text: "Not in the dictionary. Are these names or terms?", parts: unknown, places: [], fixes: [] });
  return found;
}

/** A text that mixes British and American spelling. */
function regional({ prose, spelling }) {
  const places = { "en-GB": [], "en-US": [] };
  for (const { field, text } of prose) {
    for (const place of wordsOf(text)) {
      const [language, pairs] = spelling.regional[place.word] || [];
      if (language) places[language].push({ field, ...place, other: pairs[0] });
    }
  }
  if (!places["en-GB"].length || !places["en-US"].length) return [];
  const list = (some) => [...new Map(some.map(({ word }) => [word.toLowerCase(), word])).values()].slice(0, 4).join(", ");
  const use = (label, others) => ({ label, changes: others.map((place) => change(place, place.other)) });
  return [{
    id: "regional", group: "consistency", places: [...places["en-GB"], ...places["en-US"]],
    text: `British and American spelling are mixed. British: ${list(places["en-GB"])}. American: ${list(places["en-US"])}.`,
    fixes: [use("Use British", places["en-US"]), use("Use American", places["en-GB"])],
  }];
}

/** Names such as LaTeX or GitHub, written differently. */
function namesOfTools({ prose, names, ignored }) {
  const found = new Map();
  for (const { field, text } of prose) {
    const readable = text.replace(/\S*(?::\/\/|www\.|@)\S*/gu, (address) => " ".repeat(address.length));
    for (const m of readable.matchAll(/(?<![\p{L}\p{N}.])\p{L}[\p{L}\p{N}]*(?:\.\p{L}+)?(?![\p{L}\p{N}])/gu)) {
      const name = names.styled.get(simple(m[0]));
      if (!name || name === m[0]) continue;
      const id = `name ${m[0]}`;
      if (ignored.has(id)) continue;
      if (!found.has(id)) found.set(id, { id, text: `${m[0]} → ${name}`, places: [], fixes: [{ label: name, changes: [] }] });
      const part = found.get(id), place = { field, start: m.index, end: m.index + m[0].length };
      part.places.push(place);
      part.fixes[0].changes.push(change(place, name));
    }
  }
  const parts = [...found.values()];
  return parts.length ? [{
    id: "names", group: "consistency", parts, places: parts.flatMap(({ places }) => places),
    text: `${times(parts.length, "name is", "names are")} not written the way the makers write ${parts.length === 1 ? "it" : "them"}.`,
    fixes: [{ label: parts.length === 1 ? "Change it" : "Change all", changes: parts.flatMap(({ fixes }) => fixes[0].changes) }],
  }] : [];
}

function repeated({ prose }) {
  return prose.flatMap(({ field, text }) => [...text.matchAll(/(?<![\p{L}\p{N}'’-])(\p{L}+)(\s+)\1(?![\p{L}\p{N}'’-])/giu)]
    .filter((m) => !(/^\p{Lu}/u.test(m[1]) && m[0].endsWith(m[1]))) // a name such as Ying Ying
    .map((m) => {
      const place = { field, start: m.index, end: m.index + m[0].length };
      return { id: `repeated ${m[0]}`, group: "spelling", text: `${quote(m[0])}: the same word twice.`, places: [place], fixes: [{ label: m[1], changes: [change(place, m[1])] }] };
    }));
}

function punctuation({ prose }) {
  const kinds = [
    { id: "space before", re: /[ \u00a0]+(?=[,;:.!?](?:\s|$))/gu, text: "", what: (n) => `${times(n, "space")} in front of a comma or full stop.` },
    { id: "space after", re: /(?<=\p{L}[,;])(?=\p{L})/gu, text: " ", what: (n) => `${times(n, "comma")} without a space behind it.` },
    { id: "double", re: /([,;:])(?=\1)|(?<!\.)\.(?=\.(?!\.))/gu, text: "", what: (n) => `${times(n, "doubled punctuation mark")}.` },
  ];
  const found = kinds.flatMap(({ id, re, text, what }) => {
    const places = prose.flatMap(({ field, text: here }) => {
      const readable = here.replace(ADDRESS_RE, (address) => "a".repeat(address.length));
      return [...readable.matchAll(re)].map((m) => ({ field, start: m.index, end: m.index + m[0].length }));
    });
    // Something must be replaced, so an insertion replaces the character in front of it with itself and the space.
    const changes = places.map((place) => (place.end > place.start ? change(place, text)
      : { ...place, start: place.start - 1, text: textOf(place.field, true)[place.start - 1] + text }));
    return places.length ? [{ id, group: "consistency", text: what(places.length), places, fixes: [{ label: "Fix", changes }] }] : [];
  });
  const open = prose.filter(({ text }) => (text.match(/[([]/g) || []).length !== (text.match(/[)\]]/g) || []).length);
  return [...found, ...open.map(({ field, text }) => ({
    id: `brackets ${text}`, group: "consistency", text: `The brackets in ${quote(text)} do not match up.`, places: [{ field }], fixes: [],
  }))];
}

// ---------------------------------------------------------------- resumes

const resumeRules = [emptyParts];

function emptyParts({ doc }) {
  const found = [];
  for (const section of doc.sections.filter(({ hidden }) => !hidden)) {
    const shown = section.items.filter(({ hidden }) => !hidden);
    const at = (owner, prop) => [{ field: { key: `${owner.id}.${prop}`, owner, prop } }];
    if (!shown.length) {
      found.push({
        id: `empty ${section.id}`, group: "problem", text: `${quote(titleOf(section, "Untitled section"))} is a title with nothing below it.`, places: at(section, "title"),
        fixes: [{ label: "Hide the section", edit: () => { section.hidden = true; } }],
      });
    }
    for (const item of shown) {
      if (item.kind === "entry" && !titleOf(item, "")) found.push({ id: `untitled ${item.id}`, group: "problem", text: `An entry in ${quote(titleOf(section, "Untitled section"))} has no title.`, places: at(item, "title"), fixes: [] });
    }
  }
  return found;
}

const printedDates = (fields) => fields.filter(({ kind }) => kind === "date").map((field) => ({ field, text: textOf(field, true) }));

function dateStyle({ fields }) {
  const dashes = printedDates(fields).flatMap(({ field, text }) => readDates(text).filter(({ dash }) => dash).map(({ dash }) => ({ field, text: dash.text, start: dash.at, end: dash.to })));
  const odd = dashes.filter(({ text }) => text !== " – ");
  if (!odd.length) return [];
  const styles = [...new Set(odd.map(({ text }) => `“${text.trim()}”`))].join(", ");
  return [{
    id: "date dash", group: "consistency", places: odd,
    text: `${times(odd.length, "date range uses", "date ranges use")} ${styles} instead of a dash with spaces, as in “2024 – 2025”.`,
    fixes: [{ label: odd.length === 1 ? "Fix it" : `Fix ${odd.length}`, changes: odd.map((place) => change(place, " – ")) }],
  }];
}

function monthNames({ fields }) {
  const names = printedDates(fields).flatMap(({ field, text }) => readDates(text).flatMap(({ month }) => month.map((m) => ({ field, text: m.text, index: m.index, start: m.at, end: m.at + m.text.length }))))
    .filter(({ index }) => index !== 4); // May has only one form
  const isLong = ({ text, index }) => text.toLowerCase() === LONG[index].toLowerCase();
  const long = names.filter(isLong), short = names.filter((name) => !isLong(name));
  if (!long.length || !short.length) return [];
  const [odd, usual] = long.length <= short.length ? [long, short] : [short, long];
  return [{
    id: "month names", group: "consistency", places: odd,
    text: `${times(odd.length, "month is", "months are")} written like ${quote(odd[0].text)}, the other ${usual.length} like ${quote(usual[0].text)}.`,
    fixes: [{ label: odd.length === 1 ? "Fix it" : `Fix ${odd.length}`, changes: odd.map((place) => change(place, (odd === long ? SHORT : LONG)[place.index])) }],
  }];
}

function dateOrder({ doc, fields, today }) {
  const found = [];
  for (const { field, text } of printedDates(fields)) {
    for (const date of readDates(text)) {
      const place = { field, start: date.at, end: date.to };
      if (date.end < date.start) found.push({ id: `backwards ${text}`, group: "problem", text: `${quote(text.trim())} ends before it starts.`, places: [place], fixes: [] });
      else if (date.start > dayOf(today) && date.start !== Infinity) found.push({ id: `future ${text}`, group: "consistency", text: `${quote(text.trim())} is still in the future.`, places: [place], fixes: [] });
    }
  }
  for (const section of doc.sections.filter(({ hidden }) => !hidden)) {
    const order = byDate(section.items);
    if (!order) continue;
    const shown = section.items.filter(({ hidden }) => !hidden), sorted = order.filter(({ hidden }) => !hidden);
    const late = shown.filter((item, index) => index > 0 && newestFirst(spanOf(shown[index - 1]), spanOf(item)) > 0);
    if (!late.length || late.length > shown.length / 3 || sorted.every((item, index) => item === shown[index])) continue; // a deliberate order
    found.push({
      id: `order ${titleOf(section, "")}`, group: "consistency", text: `${quote(titleOf(section, "Untitled section"))} is nearly sorted by date, but not quite: ${late.slice(0, 3).map((item) => quote(titleOf(item, "Untitled"))).join(", ")}.`,
      places: late.map((item) => ({ field: { key: `${item.id}.date`, owner: item, prop: "date" } })),
      fixes: [{ label: "Newest first", edit: () => section.items.splice(0, section.items.length, ...byDate(section.items)) }],
    });
  }
  return found;
}

const spanOf = (item) => span(plain(item.date));

/**
 * Entries sorted by date, newest first, or null when they cannot be: an entry without a date usually belongs to the ones
 * below it, as an employer above its positions does. Subheadings stay where they are, with what is below them.
 */
export function byDate(items) {
  if (items.some((item) => (item.kind === "entry" ? !item.hidden && !spanOf(item) : item.kind !== "heading"))) return null;
  const out = [];
  let run = [];
  const flush = () => {
    out.push(...run.map((item) => ({ item, time: spanOf(item) })).sort((a, b) => newestFirst(a.time, b.time)).map(({ item }) => item));
    run = [];
  };
  for (const item of items) {
    if (item.kind !== "heading") run.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

function fullStops({ prose }) {
  const bullets = prose.filter(({ field, text }) => field.kind === "bullet" && /[\p{L}\p{N})’'”%.]\s*$/u.test(text)).map(({ field, text }) => ({ field, text: text.trimEnd() }));
  const single = (text) => !/[.!?]\s+\S/.test(text.replace(/\b(?:e\.g|i\.e|etc|Dr|Mr|Ms|Prof|St|No|Bhd|Sdn|Inc|Ltd)\./g, "")); // one sentence
  const dotted = bullets.filter(({ text }) => text.endsWith(".")), bare = bullets.filter(({ text }) => !text.endsWith("."));
  const [odd, usual] = dotted.length <= bare.length ? [dotted.filter(({ text }) => single(text)), bare] : [bare, dotted];
  if (!odd.length || usual.length < 3) return [];
  const removing = odd !== bare;
  const places = odd.map(({ field, text }) => ({ field, start: text.length - 1, end: text.length, last: text.at(-1) }));
  return [{
    id: `full stops ${removing}`, group: "consistency", places,
    text: `${times(odd.length, "bullet ends", "bullets end")} ${removing ? "with" : "without"} a full stop, the other ${usual.length} ${removing ? "do not" : "have one"}.`,
    fixes: [{ label: removing ? "Remove them" : "Add them", changes: places.map((place) => change(place, removing ? "" : `${place.last}.`)) }],
  }];
}

function longBullets({ prose }) {
  return prose.map(({ field, text }) => ({ field, text, count: text.split(/\s+/).filter(Boolean).length }))
    .filter(({ field, count }) => field.kind === "bullet" && count > LONG_BULLET)
    .map(({ field, text, count }) => ({ id: `long ${text}`, group: "wording", text: `This bullet has ${count} words: ${quote(text)}`, places: [{ field }], fixes: [] }));
}

function firstPerson({ prose }) {
  const places = prose.filter(({ field }) => ["bullet", "paragraph", "tagline"].includes(field.kind))
    .flatMap(({ field, text }) => [...text.matchAll(/(?<![\p{L}\p{N}])(?:I(?=['’ ]\p{Ll})|[Mm]y|[Mm]yself)(?![\p{L}\p{N}])/gu)].map((m) => ({ field, start: m.index, end: m.index + m[0].length })));
  return places.length ? [{ id: "first person", group: "wording", text: `“I” or “my” appears ${places.length === 1 ? "once" : `${places.length} times`}. Resumes usually leave it out.`, places, fixes: [] }] : [];
}

// ---------------------------------------------------------------- links

/** Every address the document prints: [{ field, url, text }] */
export const addressesIn = (doc) => fieldsOf(doc).filter((field) => !field.hidden).flatMap((field) => {
  if (field.kind === "address") return field.owner.url ? [{ field, url: field.owner.url, text: plain(field.owner.text) }] : [];
  return linksIn(field.owner[field.prop], true).map((node) => ({ field, url: node.url, text: plain(node.c) }));
});

function linkTargets({ doc }) {
  const anchors = new Map((doc.sections || []).flatMap((section) => section.items.map((item) => [item.anchor, { item, section }])));
  return addressesIn(doc).flatMap(({ field, url, text }) => {
    const problem = (what, fixes = []) => [{ id: `link ${url}`, group: "problem", text: what, places: [{ field }], fixes }];
    if (url.startsWith("#")) {
      const target = anchors.get(url.slice(1));
      if (!target) return problem(`The link ${quote(text)} jumps to a place that is not in the PDF.`);
      const { item, section } = target;
      if (!item.hidden && !section.hidden) return [];
      return problem(`The link ${quote(text)} jumps to ${quote(titleOf(item, "an entry"))}, which is hidden.`, [{ label: "Show that entry", edit: () => { item.hidden = section.hidden = false; } }]);
    }
    if (/^(mailto|tel):/i.test(url)) return [];
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch { /* reported below */ }
    return !/^https?:/i.test(url) || !/\w\.\w/.test(host) || /\s/.test(url) ? problem(`The address behind ${quote(text)} does not look right: ${url}`) : [];
  });
}

/** A contact that shows one address and links to another. */
function contactLinks({ doc }) {
  const bare = (address) => address.trim().toLowerCase().replace(/^(https?:\/\/|mailto:)?(www\.)?/, "").replace(/\/$/, "");
  return (doc.header?.contacts || []).filter(({ hidden, url, text }) => {
    const shown = bare(plain(text));
    return !hidden && url && /^\S+[.@]\S+\/?\S*$/.test(shown) && !bare(url).includes(shown);
  }).map((contact) => ({
    id: `contact ${contact.url}`, group: "problem", text: `${quote(plain(contact.text))} links to a different address: ${contact.url}`,
    places: [{ field: { key: `${contact.id}.url`, owner: contact, prop: "url" } }], fixes: [],
  }));
}

// ---------------------------------------------------------------- letters

const letterRules = [emptyDetails, signaturePicture, wrongCompany, otherContact, impersonal];

const detailPlace = (doc, name) => ({ field: { key: `field:${name}`, owner: doc.fields, prop: name } });

function emptyDetails({ doc, missing }) {
  return missing.map((name) => ({ id: `missing ${name}`, group: "problem", text: `${LABELS[name]} is still empty.`, places: [detailPlace(doc, name)], fixes: [] }));
}

function signaturePicture({ doc, images }) {
  const { signature: sign } = doc, other = images.find((name) => /sig/i.test(name));
  if (!sign.image || sign.hidden || images.includes(sign.image)) return [];
  return [{
    id: "signature", group: "problem", text: `The signature picture ${sign.image} is not in the project folder.`, places: [{ field: { key: "field:signatureimage" } }],
    fixes: [
      other && { label: `Use ${other}`, edit: () => { sign.image = other; } },
      sign.hidden === false && { label: "Leave it out", edit: () => { sign.hidden = true; } },
    ].filter(Boolean),
  }];
}

/** The classic mistake: a letter that still names the company it was first written to. */
function wrongCompany({ doc, prose, others }) {
  const company = plain(doc.fields.companyname).trim();
  const same = (name) => company && (company.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(company.toLowerCase()));
  return [...new Set(others)].filter((name) => name.length > 2 && !same(name)).flatMap((name) => {
    const places = prose.flatMap(({ field, text }) => [...text.matchAll(pattern(name, { matchCase: true, wholeWords: true }))].map((m) => ({ field, start: m.index, end: m.index + m[0].length })));
    return places.length ? [{
      id: `other company ${name}`, group: "problem", text: `This letter mentions ${quote(name)}, the company of another letter.`, places,
      fixes: company ? [{ label: `Change to ${company}`, changes: places.map((place) => change(place, company)) }] : [],
    }] : [];
  });
}

function otherContact({ doc, contact }) {
  const digits = (text) => text.replace(/\D/g, "").replace(/^00?/, "");
  const phone = plain(doc.fields.senderphone), email = plain(doc.fields.senderemail).trim();
  const found = [];
  const add = (name, mine, theirs) => found.push({
    id: `other ${name}`, group: "consistency", text: `${LABELS[name]} is ${quote(mine)} here, but ${quote(theirs)} in the resume.`, places: [detailPlace(doc, name)],
    fixes: [{ label: "Use the resume’s", edit: () => { doc.fields[name] = [theirs]; } }],
  });
  if (contact.phone && phone && !digits(phone).endsWith(digits(contact.phone).slice(-8))) add("senderphone", phone, contact.phone);
  if (contact.email && email && email.toLowerCase() !== contact.email.toLowerCase()) add("senderemail", email, contact.email);
  return found;
}

function impersonal({ doc }) {
  const { recipientname, salutation } = doc.fields;
  const name = plain(recipientname).trim();
  if (!salutation || !name || /hiring|manager|team|department|human|recruit|sir|madam|\bhr\b/i.test(name) || !/sir|madam|whom/i.test(plain(salutation))) return [];
  return [{
    id: "greeting", group: "wording", text: `The letter is addressed to ${quote(name)}, but greets nobody by name.`, places: [detailPlace(doc, "salutation")],
    fixes: [{ label: `Dear ${name},`, edit: () => { doc.fields.salutation = [`Dear ${name},`]; } }],
  }];
}
