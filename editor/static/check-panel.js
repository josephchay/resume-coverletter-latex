/* The Check tab: what check.js finds, how long the document is, and whether its links work. */

import { h, icon, iconButton, menu, toast } from "./ui.js";
import { plain } from "./rich.js";
import { applyChanges, changeLinks, fieldsOf, printedFields, titleOf } from "./doc.js";
import { GROUPS, addressesIn, check, readNames, wordsToLookUp } from "./check.js";
import { missingFields } from "./letter.js";

const LINKS_AT_ONCE = 10;
const SHOWN = 60; // findings listed per group

const words = { seen: new Set(), wrong: {}, regional: {}, available: true }; // what the dictionary said so far
let names = null; // skills.txt, once it is loaded

const visited = new Map(); // address -> what links.py found there
let visiting = null; // { done, all } while links are being checked

// ---------------------------------------------------------------- looking

export async function toolNames() {
  names ??= readNames(await (await fetch("/static/skills.txt")).text());
  return names;
}

function findingsOf(app, session = app.session) {
  const { files } = app;
  const isLetter = session.kind === "letter";
  return check(session.doc, {
    names, spelling: words, today: new Date(), images: files.images, contact: files.contact || {},
    ignored: new Set([...session.ignored, ...(files.ignored[session.path] || [])]),
    missing: isLetter ? missingFields(session) : [],
    others: isLetter ? files.letters.filter(({ path, company }) => path !== session.path && company).map(({ company }) => company) : [],
  });
}

async function update(app) {
  const { session } = app;
  await toolNames();
  const wanted = wordsToLookUp(session.doc, names).filter((word) => !words.seen.has(word));
  if (wanted.length && words.available) {
    try {
      const { available, wrong, regional } = await app.api("spelling", { words: wanted });
      Object.assign(words.wrong, wrong);
      Object.assign(words.regional, regional);
      words.available = available;
      for (const word of wanted) words.seen.add(word);
    } catch {
      // Without an answer the other checks still work; the next change asks again.
    }
  }
  session.findings = findingsOf(app, session);
}

// ---------------------------------------------------------------- acting

/** Go to a place in the form and select it. Clicking again goes to the next place. */
function go(app, places, turn) {
  const { field, start, end } = places[turn % places.length];
  app.focus(start == null || field.note != null ? field.key : { key: field.key, at: start, to: end });
}

function use(app, id, label) {
  // The document may have changed since the list was drawn, so look once more before changing it.
  const all = findingsOf(app).flatMap((finding) => [finding, ...(finding.parts || [])]);
  const fix = all.find((finding) => finding.id === id)?.fixes.find((one) => one.label === label);
  if (fix) {
    app.edit(() => (fix.edit ? fix.edit() : applyChanges(fix.changes)));
    if (fix.changes?.length > 1) app.undoToast(`Changed in ${fix.changes.length} places`);
  }
  app.session.findings = findingsOf(app);
  app.side.draw();
}

/** Do not show a finding for this document any more. For a letter that is not saved yet, the session remembers it. */
async function ignore(app, id) {
  const { session } = app;
  const change = async (on) => {
    if (session.path) app.files.ignored = (await app.api("ignore", { path: session.path, ids: [id], on })).ignored;
    else if (on) session.ignored.add(id);
    else session.ignored.delete(id);
    session.findings = findingsOf(app, session);
    if (session === app.session) app.side.draw();
  };
  await change(true);
  toast("It will not be shown again for this document", { label: "Undo", action: () => change(false) });
}

async function learn(app, added) {
  const change = async (add, remove) => {
    await app.api("words", { add, remove });
    for (const word of [...add, ...remove]) {
      // The dictionary does not look at capitals, so every form of the word has to be looked up again.
      for (const form of [...words.seen].filter((seen) => seen.toLowerCase() === word.toLowerCase())) {
        words.seen.delete(form);
        delete words.wrong[form];
        delete words.regional[form];
      }
    }
    await update(app);
    app.side.draw();
  };
  await change(added, []);
  toast(added.length === 1 ? `“${added[0]}” is in your dictionary now` : `${added.length} words are in your dictionary now`, { label: "Undo", action: () => change([], added) });
}

// ---------------------------------------------------------------- drawing

function draw(app) {
  const { session } = app;
  const { findings } = session;
  if (!findings) return [h("p", { class: "quiet" }, "Looking…")];
  const groups = Object.entries(GROUPS).map(([group, title]) => [title, findings.filter((finding) => finding.group === group)]).filter(([, list]) => list.length);
  return [
    groups.length
      ? groups.map(([title, list]) => block(title, h("ul", { class: "findings" }, list.slice(0, SHOWN).map((finding) => row(app, finding)))))
      : block("Nothing to fix", h("p", { class: "quiet" }, words.available ? "Spelling, names, dates and links inside the PDF look right." : "Names, dates and links inside the PDF look right.")),
    !words.available && h("p", { class: "quiet" }, "There is no English dictionary to ask on this computer. Your browser still underlines words it does not know while you type."),
    lengthBlock(app),
    linkBlock(app),
  ];
}

export const block = (title, ...content) => h("section", { class: "tool-block" }, h("h2", null, title), content);

function row(app, finding) {
  let turn = 0;
  const { id, text, places, fixes, parts, word } = finding;
  const show = () => {
    go(app, places, turn);
    turn += 1;
  };
  const known = parts && id === "unknown words";
  return h("li", { class: "finding" },
    h("div", { class: "line" },
      places.length
        ? h("button", { type: "button", class: "what", title: places.length > 1 ? "Show me. Click again for the next one" : "Show me", onclick: show }, text, places.length > 1 && !parts && h("small", null, `${places.length} places`))
        : h("span", { class: "what" }, text),
      h("span", { class: "fixes" }, fixes.map(({ label }) => h("button", { type: "button", class: "fix", onclick: () => use(app, id, label) }, label)),
        known && h("button", { type: "button", class: "fix", title: "Add all of them to your dictionary", onclick: () => learn(app, parts.map((part) => part.word)) }, "Yes, all of them")),
      !known && iconButton("more", "More", (event) => menu(event.currentTarget, [
        word && { label: "Add to dictionary", icon: "plus", action: () => learn(app, [word]) },
        { label: "Ignore in this document", icon: "eye-off", action: () => ignore(app, id) },
      ].filter(Boolean)))),
    parts && h("div", { class: "parts" }, parts.map((part) => {
      let at = 0;
      return h("span", { class: "part" },
        h("button", { type: "button", title: "Show me", onclick: () => { go(app, part.places, at); at += 1; } }, part.text),
        iconButton(known ? "plus" : "close", known ? "Add to dictionary" : "Leave this one as it is", () => (known ? learn(app, [part.word]) : ignore(app, part.id))));
    })));
}

// ---------------------------------------------------------------- length

const count = (number, one, many = `${one}s`) => `${number.toLocaleString("en")} ${number === 1 ? one : many}`;

export function wordCount(doc) {
  const own = new Set(["paragraph", "bullet", "title", "subtitle", "tagline", "heading", "section", "date", "note", "footnote"]);
  return printedFields(doc).filter(({ kind }) => own.has(kind)).reduce((sum, { owner, prop }) => sum + (plain(owner[prop]).match(/\S+/g) || []).length, 0);
}

const GAP = 0.03; // of the page height: what is further apart, such as a footnote, does not fill the space between

/** How many pages each section fills: [{ section, share }], from the areas in the preview. */
function lengths({ doc, preview }) {
  const owner = new Map();
  for (const { section, item, key } of fieldsOf(doc)) {
    owner.set(key.split(".")[0], section);
    if (item) owner.set(item.id, section);
  }
  /** The height that some areas cover together. */
  const cover = (boxes) => {
    let sum = 0, page = 0, end = 0;
    for (const box of [...boxes].sort((a, b) => a.page - b.page || a.y - b.y)) {
      const top = box.page === page && box.y - end < GAP ? end : box.y;
      sum += Math.max(0, box.y + box.h - top);
      end = box.page === page ? Math.max(end, box.y + box.h) : box.y + box.h;
      page = box.page;
    }
    return sum;
  };
  const parts = Map.groupBy(preview.boxes, (box) => owner.get(box.id.split(".")[0]));
  const page = Math.max(...Map.groupBy(preview.boxes, (box) => box.page).values().map((boxes) => cover(boxes)), 0.1);
  return doc.sections.filter((section) => parts.has(section)).map((section) => ({ section, share: cover(parts.get(section)) / page }));
}

function lengthBlock(app) {
  const { session } = app;
  const { doc, preview } = session;
  const facts = [preview && count(preview.pages, "page"), count(wordCount(doc), "word")].filter(Boolean).join(", ");
  if (doc.kind === "letter" || !preview?.boxes.length) return block("Length", h("p", null, facts));
  const list = lengths(session), most = Math.max(...list.map(({ share }) => share), 0.01);
  return block("Length",
    h("p", null, `${facts}. This is where the pages go:`),
    h("ul", { class: "lengths" }, list.map(({ section, share }) => h("li", null,
      h("button", { type: "button", onclick: () => app.scrollTo(section.id) }, titleOf(section, "Untitled section")),
      h("span", { class: "meter" }, h("span", { style: `width: ${(share / most) * 100}%` })),
      h("small", null, share < 0.1 ? "< 0.1" : share.toFixed(1)),
      iconButton("eye", `Hide “${titleOf(section, "Untitled section")}” from the PDF`, () => app.edit(() => { section.hidden = true; }))))));
}

// ---------------------------------------------------------------- links

async function visit(app) {
  const urls = [...new Set(addressesIn(app.session.doc).map(({ url }) => url).filter((url) => /^https?:/i.test(url)))];
  visiting = { done: 0, all: urls.length };
  app.side.draw();
  try {
    for (let at = 0; at < urls.length; at += LINKS_AT_ONCE) {
      const answer = await app.api("links", { urls: urls.slice(at, at + LINKS_AT_ONCE) });
      for (const [url, result] of Object.entries(answer)) visited.set(url, result);
      visiting.done = Math.min(at + LINKS_AT_ONCE, urls.length);
      app.side.draw();
    }
  } catch (problem) {
    toast(problem.message, { kind: "error" });
  }
  visiting = null;
  app.side.draw();
}

function linkBlock(app) {
  const links = addressesIn(app.session.doc).filter(({ url }) => /^https?:/i.test(url));
  if (!links.length) return null;
  const seen = links.filter(({ url }) => visited.has(url));
  const of = (state) => seen.filter(({ url }) => visited.get(url).state === state);
  const list = (some) => h("ul", { class: "findings links" }, some.map((link) => {
    const { why, to } = visited.get(link.url);
    return h("li", { class: "finding" }, h("div", { class: "line" },
      h("button", { type: "button", class: "what", title: link.url, onclick: () => app.focus(link.field.key) },
        h("b", null, link.text || link.url), ` in ${link.field.where}`, h("small", null, why)),
      h("span", { class: "fixes" }, to && h("button", { type: "button", class: "fix", onclick: () => readdress(app, link.url, to) }, "Use the new address")),
      h("a", { class: "icon-button", href: link.url, target: "_blank", rel: "noreferrer", title: "Open the link", "aria-label": "Open the link" }, icon("external"))));
  }));
  const broken = of("broken"), moved = of("moved"), unsure = of("unsure"), works = of("ok");
  return block("Links",
    h("p", null, visiting ? `Visiting ${visiting.done} of ${visiting.all}…`
      : seen.length ? `${count(works.length, "link works", "links work")}${broken.length ? `, ${broken.length} ${broken.length === 1 ? "does" : "do"} not` : ""}${moved.length ? `, ${moved.length} ${moved.length === 1 ? "has" : "have"} moved` : ""}${unsure.length ? `, ${unsure.length} could not be checked` : ""}.`
        : `${count(links.length, "link")}. Checking them visits each page once.`),
    !visiting && h("button", { type: "button", class: "button", onclick: () => visit(app) }, seen.length ? "Check again" : "Check the links"),
    broken.length > 0 && list(broken), moved.length > 0 && list(moved),
    unsure.length > 0 && h("details", null, h("summary", null, `Could not be checked (${unsure.length})`), list(unsure)));
}

/** Change an address wherever the document uses it. */
function readdress(app, from, to) {
  app.edit(() => {
    for (const { owner, prop, kind } of fieldsOf(app.session.doc)) {
      if (kind === "address") owner.url = owner.url === from ? to : owner.url;
      else if (typeof owner[prop] !== "string") owner[prop] = changeLinks(owner[prop], (url) => (url === from ? to : url));
    }
  });
  visited.set(to, { state: "ok", why: "" });
  app.side.draw();
}

export const checkTool = { label: "Check", update, draw, count: (app) => app.session.findings?.length };
