/* The Match tab: what a job ad asks for, where the document says it, and which entries of the resume fit it best. */

import { button, h, icon, iconButton, toast } from "./ui.js";
import { titleOf } from "./doc.js";
import { span } from "./dates.js";
import { plain } from "./rich.js";
import { toolNames, block } from "./check-panel.js";
import { entriesByFit, listedIn, placesOf, termsOf } from "./match.js";
import { fewestSteps } from "./fit.js";
import { nameOfJob, suggestionsFrom } from "./jobs.js";
import { fillFrom, missingDetails } from "./letter.js";

const KEPT = /educat|degree|language|profile|summary|objective|reference|referral|proficien|skill/i; // sections that are never shortened
const WORK = /experience|employment|career|\bwork\b|internship/i; // sections with jobs, which are shortened last
const TERMS_SHOWN = 5; // per entry
const FIRST_ENTRIES = 12; // entries listed before "Show all"

let names = null; // skills.txt
let cached = { ad: null, terms: [] };
let busy = ""; // what the panel is doing right now, in words

/** Everything the tab shows about an ad and the document, or null without an ad. */
function look(app) {
  const { session, jobs } = app;
  const ad = jobs.adFor(session);
  if (!ad || !names) return null;
  const resume = session.kind === "resume" ? session.doc : app.resumeDoc?.doc;
  const key = JSON.stringify([ad.text, ad.company, resume ? listedIn(resume) : []]);
  if (cached.key !== key) cached = { key, terms: termsOf(ad.text, { names, own: resume ? listedIn(resume) : [], company: ad.company }) };
  const { terms } = cached;
  return { ad, terms, here: placesOf(terms, session.doc), there: session.kind === "letter" && resume ? placesOf(terms, resume) : null };
}

async function update(app, visible) {
  if (!visible) return;
  names ??= await toolNames();
  if (app.session.kind === "letter") await app.loadResume();
}

function draw(app) {
  const { session, jobs } = app;
  const found = look(app);
  if (!found || session.askForAd) return [askBlock(app, found)];
  const { ad, terms } = found;
  return [
    adBlock(app, ad),
    terms.length ? (session.kind === "letter" ? letterBlocks(app, found) : resumeBlocks(app, found))
      : block("Nothing to compare", h("p", null, "This ad names no skills, and repeats no words. Is it the whole text?")),
    readBlock(found, jobs),
  ];
}

// ---------------------------------------------------------------- the ad

function askBlock(app, found) {
  const { session, jobs } = app;
  const source = h("textarea", { rows: "5", "aria-label": "Job ad", placeholder: "Paste a link to the job ad, or its text", value: session.adSource || "", oninput: () => { session.adSource = source.value; } });
  const go = button(busy || "Compare", async () => {
    go.disabled = true;
    go.textContent = "Reading…";
    try {
      const { note, text } = await jobs.read(source.value, session);
      if (note && !text) toast(note);
      session.askForAd = !text;
      session.adSource = "";
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
    source.blur();
    app.side.draw();
  }, { class: "primary" });
  const saved = jobs.list.filter((job) => job.ad);
  return block("Compare with a job ad",
    h("p", null, session.kind === "letter" ? "See which of the things the ad asks for your letter mentions, and what else your resume has to offer."
      : "See which skills and words of the ad your resume has, which are only in hidden items, and which entries fit it best."),
    source,
    h("div", { class: "row" }, go, found && button("Cancel", () => { session.askForAd = false; app.side.draw(); }, { class: "quiet" })),
    saved.length > 0 && h("label", { class: "labelled" }, h("span", null, "Or the ad of an application"),
      h("select", { onchange: (event) => { jobs.use(session, event.target.value); session.askForAd = false; document.activeElement.blur(); app.side.draw(); } },
        h("option", { value: "" }, "Choose…"), saved.map((job) => h("option", { value: job.id }, nameOfJob(job))))));
}

function adBlock(app, ad) {
  const { session } = app;
  const tracked = ad.id !== "pasted";
  return h("section", { class: "tool-block ad" },
    h("div", { class: "line" }, h("h2", null, nameOfJob(ad, "The ad you pasted")),
      button("Another ad", () => { session.askForAd = true; app.side.draw(); }, { class: "quiet" })),
    h("div", { class: "row" },
      session.kind === "letter" && missingDetails(session).length > 0 && (ad.company || ad.role)
        && button("Fill in the letter", () => fillFrom(app, suggestionsFrom(ad)), { title: "Position, company and address, as far as the ad names them" }),
      session.kind === "resume" && app.jobs.of(session)?.id !== ad.id && button("Make a version for this job…", () => app.newVersion(ad), { title: "Tailor a copy and leave this resume as it is" }),
      session.kind === "resume" && !ad.letter && button("Write a cover letter", () => app.startLetter(ad), { class: "quiet" }),
      tracked ? button("Open the application", () => app.showApplication(ad.id), { class: "quiet" })
        : button("Keep track of it", () => app.track(ad), { class: "quiet", title: "Add it to your applications, with this ad" }),
      ad.link && h("a", { class: "icon-button", href: ad.link, target: "_blank", rel: "noreferrer", title: "Open the ad", "aria-label": "Open the ad" }, icon("external"))));
}

/** The ad itself, with what the document has and lacks marked. */
function readBlock({ ad, terms, here }) {
  const marks = terms.flatMap((term) => {
    const where = here.get(term), state = where.some(({ hidden }) => !hidden) ? "have" : where.length ? "hidden" : "lack";
    return term.known ? term.looks.flatMap((look) => [...ad.text.matchAll(look)].map((m) => ({ start: m.index, end: m.index + m[0].length, state }))) : [];
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  const parts = [];
  let at = 0;
  for (const { start, end, state } of marks) {
    if (start < at) continue;
    parts.push(ad.text.slice(at, start), h("mark", { class: state }, ad.text.slice(start, end)));
    at = end;
  }
  return h("details", { class: "tool-block the-ad" }, h("summary", null, "Read the ad"), h("p", null, parts, ad.text.slice(at)));
}

// ---------------------------------------------------------------- terms

const TURN = new WeakMap(); // term -> which of its places is shown next

function go(app, term, places) {
  if (!places.length) return;
  const turn = TURN.get(term) || 0;
  TURN.set(term, turn + 1);
  const { field, start, end } = places[turn % places.length];
  app.focus(field.note != null ? field.key : { key: field.key, at: start, to: end });
}

function chips(app, list, state, title) {
  return h("ul", { class: "pills" }, list.map(([term, places]) => h("li", null,
    h("button", { type: "button", class: `pill ${state}`, disabled: !places.length, title: places.length ? title : null, onclick: () => go(app, term, places) },
      term.name, term.count > 1 && h("small", { title: `The ad says it ${term.count} times` }, `×${term.count}`)))));
}

function group(app, title, hint, list, state, action) {
  if (!list.length) return null;
  const known = list.filter(([term]) => term.known), others = list.filter(([term]) => !term.known);
  return h("section", { class: "tool-block" }, h("h2", null, title, h("small", null, list.length)), hint && h("p", null, hint),
    known.length > 0 && chips(app, known, state, action),
    others.length > 0 && [h("p", { class: "quiet" }, "Words the ad repeats:"), chips(app, others, state, action)]);
}

function letterBlocks(app, { terms, here, there }) {
  const all = terms.map((term) => [term, here.get(term)]);
  const has = ([, places]) => places.some(({ hidden }) => !hidden);
  const inResume = ([term]) => there?.get(term).some(({ hidden }) => !hidden);
  const missing = all.filter((one) => !has(one)).map(([term]) => [term, []]);
  return [
    group(app, "In your resume, but not in this letter", "These are worth a sentence.", missing.filter(inResume), "hidden"),
    group(app, "In this letter", "", all.filter(has), "have", "Show me. Click again for the next one"),
    group(app, there ? "In neither" : "Not in this letter", "", missing.filter((one) => !inResume(one)), "lack"),
  ];
}

function resumeBlocks(app, { terms, here }) {
  const all = terms.map((term) => [term, here.get(term)]);
  const shown = all.filter(([, places]) => places.some(({ hidden }) => !hidden)).map(([term, places]) => [term, places.filter(({ hidden }) => !hidden)]);
  const hidden = all.filter(([, places]) => places.length && places.every((place) => place.hidden));
  return [
    group(app, "In your resume", "", shown, "have", "Show me. Click again for the next one"),
    group(app, "Only in hidden items", "Click one to see where. The list of entries below lets you show it.", hidden, "hidden", "Show me where. Click again for the next one"),
    group(app, "Not in your resume", "If you do know some of these, add them.", all.filter(([, places]) => !places.length), "lack"),
    entriesBlock(app, here),
  ];
}

// ---------------------------------------------------------------- entries

function entriesBlock(app, here) {
  const { session } = app;
  const list = entriesByFit(session.doc, here);
  const off = ({ section, item }) => section.hidden || item.hidden;
  const within = (sections, { section }) => sections.test(plain(section.title));
  const useless = list.filter((entry) => !entry.terms.some((term) => term.known) && !off(entry) && !within(KEPT, entry) && !within(WORK, entry));
  const visible = session.allEntries ? list : list.slice(0, FIRST_ENTRIES);
  const toggle = ({ section, item }) => app.edit(() => {
    if (off({ section, item })) section.hidden = item.hidden = false;
    else item.hidden = true;
  });
  return block("Entries, best fit first",
    h("ul", { class: "entries" }, visible.map((entry) => {
      const { section, item, terms } = entry;
      return h("li", { class: off(entry) ? "is-hidden" : "" },
        iconButton(off(entry) ? "eye-off" : "eye", off(entry) ? "Show it in the PDF" : "Hide it from the PDF", () => toggle(entry), { "aria-pressed": String(off(entry)) }),
        h("button", { type: "button", class: "what", title: "Show me", onclick: () => app.focus(`${item.id}.${plain(item.title).trim() ? "title" : "subtitle"}`) },
          h("b", null, titleOf(item, "Untitled entry")), h("small", null, titleOf(section, "Untitled section"))),
        h("span", { class: "terms" }, terms.slice(0, TERMS_SHOWN).map((term) => h("i", null, term.name)), terms.length > TERMS_SHOWN && ` +${terms.length - TERMS_SHOWN}`));
    })),
    list.length > FIRST_ENTRIES && button(session.allEntries ? "Show fewer" : `Show all ${list.length}`, () => { session.allEntries = !session.allEntries; app.side.draw(); }, { class: "quiet" }),
    h("div", { class: "row" },
      useless.length > 0 && button(`Hide the ${useless.length} that name nothing from the ad`, () => {
        app.edit(() => hide(useless));
        app.undoToast(`${useless.length} entries hidden`);
      }, { title: "Education, jobs, skills and languages stay" }),
      shorten(app, list.filter((entry) => !off(entry) && !within(KEPT, entry)))));
}

/** Hide entries, and the sections that have nothing left to show. */
function hide(entries) {
  for (const { item } of entries) item.hidden = true;
  for (const { section } of entries) if (section.items.every((item) => item.hidden || item.kind === "heading")) section.hidden = true;
}

/** "Shorten to 2 pages": hides what fits least, and of that the oldest first, until the PDF is short enough. Jobs go last. */
function shorten(app, entries) {
  const { session } = app;
  const now = session.preview?.pages;
  if (!now || now < 2 || !entries.length) return null;
  const last = ({ item }) => span(plain(item.date))?.end ?? 0;
  const job = ({ section }) => WORK.test(plain(section.title));
  const order = [...entries].sort((a, b) => job(a) - job(b) || a.score - b.score || (last(a) < last(b) ? -1 : last(a) > last(b) ? 1 : 0));
  const pages = h("select", { "aria-label": "Pages" }, Array.from({ length: Math.min(now - 1, 6) }, (_, index) => h("option", { value: index + 1, selected: index === 1 }, index ? `${index + 1} pages` : "1 page")));
  const go = button(busy || "Shorten to", async () => {
    const goal = Number(pages.value), before = session.now;
    const take = (doc, count) => {
      const ids = new Set(order.slice(0, count).map(({ item }) => item.id));
      hide(doc.sections.flatMap((section) => section.items.filter(({ id }) => ids.has(id)).map((item) => ({ section, item }))));
    };
    try {
      go.disabled = true;
      const { count, pages: reached } = await fewestSteps(app, { most: order.length, pages: goal, take, tell: (done, all) => { go.textContent = `Trying… ${done + 1} of ${all}`; } });
      if (session !== app.session || session.now !== before) return toast("You changed something meanwhile, so it was not shortened.");
      app.edit(() => take(session.doc, count));
      const size = `${reached} ${reached === 1 ? "page" : "pages"}`;
      app.undoToast(reached > goal ? `Even without all ${count} jobs and projects it has ${size}`
        : count === order.length ? `Education, skills and references alone fill ${size}, so all ${count} jobs and projects are hidden`
          : `${count} ${count === 1 ? "entry" : "entries"} hidden: ${size} now`);
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
    return app.side.draw();
  }, { title: "Hides the entries that fit the ad least, projects before jobs. Education, skills and languages stay" });
  return h("span", { class: "shorten" }, go, pages);
}

export const matchTool = { label: "Match", update, draw };
