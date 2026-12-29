/* What is different between two versions of a document, and how to take each difference back. Nothing in here touches the page. */

import { LABELS, SETUP, titleOf } from "./doc.js";
import { hooks, plain } from "./rich.js";

const ALIKE = 0.45; // how much of their words two texts share when one is a changed form of the other
const MOVED_ALIKE = 0.75; // the same for an entry that is now in another section

/**
 * The differences between `old` and `now`, two docs of the same kind:
 *
 *   id      names it
 *   where   the section and entry it is in, in words
 *   what    what it is, such as "Bullet" or "Date"
 *   kind    changed, added, removed, hidden, shown or moved
 *   words   [[text, "" | "old" | "new"], ...]
 *   key     the field in `now` to look at
 *   undo    changes `now` back to what `old` has
 *
 * `newId` makes an id for what is brought back. `apart`: these are not two states of one document, so details that a
 * template leaves open are no difference.
 */
export function compare(old, now, newId, { apart = false } = {}) {
  const found = [];
  const add = (difference) => found.push({ ...difference, id: `${difference.kind} ${difference.where} ${difference.what} ${difference.words.map(([text]) => text).join("")}` });
  const to = { add, newId, apart };
  if (now.kind === "letter") compareLetter(old, now, to);
  else compareResume(old, now, to);
  compareSetup(old.setup, now.setup, to);
  return found;
}

// ---------------------------------------------------------------- texts

/** The text of some nodes as a reader sees it, with the names of what is not text. */
function readable(nodes) {
  if (typeof nodes === "string") return nodes;
  return (nodes || []).map((node) => {
    if (typeof node === "string") return node;
    if (node.t === "br") return " ";
    if (node.t === "off") return "";
    if (node.t === "var") return `[${hooks.detail(node.name).label}]`;
    if (node.t === "note") return ` [${plain(node.c)}]`;
    return node.t === "tex" ? node.tex : readable(node.c);
  }).join("");
}

/** Two texts as one, with the words marked that only one of them has. */
export function diffWords(before, after) {
  const a = before.match(/\S+\s*|\s+/g) || [], b = after.match(/\S+\s*|\s+/g) || [];
  const same = (i, j) => a[i].trimEnd() === b[j].trimEnd();
  const rest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1)); // length of the longest common part from here on
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) rest[i][j] = same(i, j) ? rest[i + 1][j + 1] + 1 : Math.max(rest[i + 1][j], rest[i][j + 1]);
  }
  const out = [];
  const add = (text, kind) => (out.at(-1)?.[1] === kind ? (out.at(-1)[0] += text) : out.push([text, kind]));
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) {
      add(b[j], "");
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && rest[i + 1][j] >= rest[i][j + 1])) {
      add(a[i], "old");
      i += 1;
    } else {
      add(b[j], "new");
      j += 1;
    }
  }
  return out;
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Compare one text of two nodes. */
function compareText(before, after, prop, place, what, { add }, key = `${after.id}.${prop}`) {
  const a = before[prop], b = after[prop];
  if (equal(a, b) || a === undefined || b === undefined) return;
  const from = readable(a), to = readable(b);
  add({
    kind: "changed", where: place, what, key, words: from === to ? [[from, ""]] : diffWords(from, to), sameWords: from === to,
    undo: () => { after[prop] = structuredClone(a); },
  });
}

// ---------------------------------------------------------------- lists

const bag = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** How much two lists of words have in common, from 0 to 1. */
function likeness(a, b) {
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0;
  const left = new Map();
  for (const word of a) left.set(word, (left.get(word) || 0) + 1);
  let shared = 0;
  for (const word of b) {
    const count = left.get(word) || 0;
    if (count) {
      shared += 1;
      left.set(word, count - 1);
    }
  }
  return (2 * shared) / (a.length + b.length);
}

/** Find the partner of each node: a Map from old to new. `names` gives a node's name, `texts` everything in it. */
function pairUp(before, after, names, texts, limit = ALIKE) {
  const pairs = new Map(), free = new Set(after);
  const pass = (keyOf) => {
    const byKey = Map.groupBy([...free], keyOf);
    for (const node of before) {
      const partner = !pairs.has(node) && byKey.get(keyOf(node))?.shift();
      if (partner) {
        pairs.set(node, partner);
        free.delete(partner);
      }
    }
  };
  pass((node) => `${node.hidden} ${node.kind} ${texts(node)}`);
  pass((node) => `${node.kind} ${texts(node)}`);
  const about = new Map([...before, ...after].map((node) => [node, [bag(names(node)), bag(texts(node))]]));
  const candidates = [];
  for (const node of before) {
    if (pairs.has(node)) continue;
    for (const other of free) {
      if (node.kind !== other.kind) continue;
      const [[name, text], [otherName, otherText]] = [about.get(node), about.get(other)];
      const score = Math.max(likeness(text, otherText), name.length ? likeness(name, otherName) : 0);
      if (score > limit) candidates.push([score, node, other]);
    }
  }
  candidates.sort((a, b) => b[0] - a[0]);
  for (const [, node, other] of candidates) {
    if (pairs.has(node) || !free.has(other)) continue;
    pairs.set(node, other);
    free.delete(other);
  }
  return pairs;
}

/** The nodes that have to move so that the rest is in order: everything outside the longest rising sequence. */
function outOfOrder(partners, order) {
  const at = partners.map((node) => order.indexOf(node));
  const length = [], previous = [];
  at.forEach((value, i) => {
    length[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j += 1) {
      if (at[j] < value && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
  });
  const inOrder = new Set();
  for (let i = length.indexOf(Math.max(...length)); i >= 0; i = previous[i]) inOrder.add(partners[i]);
  return partners.filter((node) => !inOrder.has(node));
}

/** A copy of an old node that counts as new to the server. */
export function renewed(node, newId) {
  const copy = structuredClone(node);
  const renew = (part) => {
    part.id = newId();
    delete part.anchor; // the target of a link must stay unique
    for (const children of [part.items, part.bullets, part.sub, part.paras]) children?.forEach(renew);
  };
  renew(copy);
  return copy;
}

/**
 * Compare two lists of nodes. `about` says how: { what, where(node), names(node), texts(node), inside(old, now),
 * onadded, onremoved }. The last two let the caller look for things that went to another list.
 */
function compareLists(before, after, about, to) {
  const { what, where, names, texts, inside } = about;
  const pairs = pairUp(before, after, names, texts);
  const partners = new Set(pairs.values());

  /** Where an old node belongs in the new list: behind the partner of what was in front of it. */
  const place = (node) => {
    for (let i = before.indexOf(node) - 1; i >= 0; i -= 1) {
      const at = after.indexOf(pairs.get(before[i]));
      if (at >= 0) return at + 1;
    }
    return 0;
  };
  const moved = new Set(outOfOrder([...pairs.keys()].sort((a, b) => before.indexOf(a) - before.indexOf(b)).map((node) => pairs.get(node)), after));

  for (const node of before) {
    const partner = pairs.get(node);
    if (!partner) {
      const difference = {
        kind: "removed", where: where(node), what: what(node), key: about.key, words: [[texts(node, true), "old"]], node,
        undo: () => after.splice(place(node), 0, renewed(node, to.newId)),
      };
      if (about.onremoved) about.onremoved(difference);
      else to.add(difference);
      continue;
    }
    if (moved.has(partner)) {
      to.add({
        kind: "moved", where: where(partner), what: what(partner), key: keyOf(partner), words: [[names(partner) || texts(partner, true), ""]],
        undo: () => {
          after.splice(after.indexOf(partner), 1);
          after.splice(place(node), 0, partner);
        },
      });
    }
    if (Boolean(node.hidden) !== Boolean(partner.hidden)) {
      to.add({
        kind: partner.hidden ? "hidden" : "shown", where: where(partner), what: what(partner), key: keyOf(partner),
        words: [[names(partner) || texts(partner, true), ""]], undo: () => { partner.hidden = node.hidden; },
      });
    }
    inside(node, partner);
  }
  for (const node of after) {
    if (partners.has(node)) continue;
    const difference = {
      kind: "added", where: where(node), what: what(node), key: keyOf(node), words: [[texts(node, true), "new"]], node,
      undo: () => after.splice(after.indexOf(node), 1),
    };
    if (about.onadded) about.onadded(difference);
    else to.add(difference);
  }
}

/** The field to go to for a node. */
function keyOf(node) {
  if ("title" in node) return `${node.id}.${!plain(node.title).trim() && plain(node.subtitle).trim() ? "subtitle" : "title"}`;
  if ("text" in node) return `${node.id}.text`;
  const first = (node.bullets || node.paras)?.[0];
  return first ? `${first.id}.text` : `${node.id}.tex`;
}

const rowText = (row) => [readable(row.text), ...(row.sub || []).map(rowText)].join(" ");

function compareRows(before, after, what, where, key, to) {
  compareLists(before || [], after || [], {
    what: () => what, where: () => where, key, names: () => "", texts: rowText,
    inside: (old, now) => {
      compareText(old, now, "text", where, what, to);
      if (old.sub || now.sub) compareRows(old.sub, now.sub, what, where, `${now.id}.text`, to);
      compareGap(old, now, where, to);
    },
  }, to);
}

function compareGap(old, now, where, { add }) {
  if ((old.gap || "") === (now.gap || "") || now.gap === undefined) return;
  add({ kind: "changed", where, what: "Space above", key: keyOf(now), words: diffWords(old.gap || "none", now.gap || "none"), undo: () => { now.gap = old.gap || ""; } });
}

// ---------------------------------------------------------------- resumes

const PARTS = { title: "Title", date: "Date", subtitle: "Subtitle", tagline: "Keywords" };
const KINDS = { entry: "Entry", heading: "Subheading", list: "Bullet list", text: "Text", raw: "LaTeX" };
const nameOf = (node) => titleOf(node, "");

function itemText(item, short) {
  const own = ["title", "subtitle", "date", "tagline"].map((prop) => readable(item[prop])).filter(Boolean);
  const rows = [...(item.bullets || []), ...(item.paras || [])].map(rowText);
  if (short === true && own.length) return `${own.join(", ")}${rows.length ? ` (${rows.length} ${rows.length === 1 ? "bullet" : "bullets"})` : ""}`;
  return [...own, ...rows, item.tex || ""].join(" ").trim();
}

function sectionText(section, short) {
  if (short === true) return `${titleOf(section, "Untitled section")} (${section.items.length} ${section.items.length === 1 ? "entry" : "entries"})`;
  return [readable(section.title), ...section.items.map((item) => itemText(item))].join(" ");
}

function compareResume(old, now, to) {
  if (old.header && now.header) {
    compareText(old.header, now.header, "name", "Name and contact", "Name", to, "name");
    compareLists(old.header.contacts, now.header.contacts, {
      what: () => "Contact", where: () => "Name and contact", key: "name", names: () => "", texts: (contact) => plain(contact.text),
      inside: (before, after) => {
        compareText(before, after, "text", "Name and contact", "Contact", to);
        compareText(before, after, "url", "Name and contact", "Link", to);
        if (before.icon !== after.icon) {
          to.add({ kind: "changed", where: "Name and contact", what: "Icon", key: `${after.id}.text`, words: diffWords(iconName(before.icon), iconName(after.icon)), undo: () => { after.icon = before.icon; } });
        }
      },
    }, to);
  }
  compareText(old, now, "fullname", "Name and contact", "Full name", to, "fullname");

  const gone = [], fresh = []; // entries without a partner in their section
  compareLists(old.sections, now.sections, {
    what: () => "Section", where: (section) => titleOf(section, "Untitled section"), key: "name", names: nameOf, texts: sectionText,
    inside: (before, after) => {
      const place = titleOf(after, "Untitled section");
      compareText(before, after, "title", place, "Section title", to);
      compareText(before, after, "note", place, "Footnote", to);
      compareLists(before.items, after.items, {
        what: (item) => KINDS[item.kind], where: (item) => [place, nameOf(item)].filter(Boolean).join(" › "), key: `${after.id}.title`,
        names: nameOf, texts: itemText, inside: (a, b) => compareItem(a, b, place, to),
        onremoved: (difference) => gone.push({ ...difference, list: before.items }),
        onadded: (difference) => fresh.push({ ...difference, list: after.items, place }),
      }, to);
    },
  }, to);

  // An entry that left one section and turns up in another one was moved.
  const pairs = pairUp(gone.map(({ node }) => node), fresh.map(({ node }) => node), nameOf, itemText, MOVED_ALIKE);
  for (const { list: _, ...difference } of gone) {
    const partner = pairs.get(difference.node);
    if (!partner) {
      to.add(difference);
      continue;
    }
    const { list, place } = fresh.find(({ node }) => node === partner);
    to.add({
      ...difference, kind: "moved", key: keyOf(partner), words: [[`${nameOf(partner) || itemText(partner, true)} to ${place}`, ""]],
      undo: () => {
        list.splice(list.indexOf(partner), 1);
        difference.undo();
      },
    });
  }
  const moved = new Set(pairs.values());
  for (const { list: _, place: __, ...difference } of fresh) if (!moved.has(difference.node)) to.add(difference);
}

const iconName = (icon) => icon.replace(/^\\fa|\*$|\[.*\]$/g, "");

function compareItem(old, now, section, to) {
  const where = [section, nameOf(now)].filter(Boolean).join(" › ");
  for (const [prop, what] of Object.entries(PARTS)) if (prop in now) compareText(old, now, prop, where, what, to);
  if ("tex" in now) compareText(old, now, "tex", where, "LaTeX", to);
  if (now.bullets) compareRows(old.bullets, now.bullets, "Bullet", where, keyOf(now), to);
  if (now.paras) compareRows(old.paras, now.paras, "Paragraph", where, keyOf(now), to);
  compareGap(old, now, where, to);
}

// ---------------------------------------------------------------- letters and settings

function compareLetter(old, now, to) {
  for (const name of Object.keys(now.fields)) {
    if (old.fields[name] || !to.apart) compareText(old.fields, now.fields, name, LABELS[name], "", to, `field:${name}`);
  }
  compareRows(old.paras, now.paras, "Paragraph", "Letter", now.paras[0] ? `${now.paras[0].id}.text` : "field:salutation", to);
  for (const [prop, what] of [["image", "Signature picture"], ["width", "Signature width"]]) {
    compareText(old.signature, now.signature, prop, what, "", to, "field:signatureimage");
  }
  const { hidden } = old.signature, { image } = now.signature;
  if (hidden != null && now.signature.hidden != null && hidden !== now.signature.hidden) {
    to.add({ kind: hidden ? "shown" : "hidden", where: "", what: "Signature picture", key: "field:signatureimage", words: [[image, ""]], undo: () => { now.signature.hidden = hidden; } });
  }
}

function compareSetup(old, now, { add }) {
  const each = (from, to, labels) => {
    for (const name of Object.keys(to)) {
      if (typeof to[name] === "object" || from[name] === undefined || from[name] === to[name]) continue;
      add({ kind: "changed", where: "Design", what: labels(name), key: "setup", words: diffWords(String(from[name]), String(to[name])), undo: () => { to[name] = from[name]; } });
    }
  };
  each(old, now, (name) => SETUP[name] || name);
  each(old.colors, now.colors, (name) => SETUP[name] || name);
}

