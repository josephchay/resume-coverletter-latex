/* The resume form: name and contact, then the sections with their entries. */

import { ask, button, during, h, icon, iconButton, menu, toast } from "./ui.js";
import { plain, toDom } from "./rich.js";
import { duplicate, eye, field, grip, labelled, remove, rows, shift } from "./form.js";
import { designCard } from "./design.js";
import { nameOf } from "./files.js";
import { byDate } from "./check.js";
import { SHORT } from "./dates.js";
import { itemText } from "./plaintext.js";
import { UNIT } from "./doc.js";
import { copyText } from "./export.js";

const CONTACT_ICONS = [
  ["\\faPhone*", "Phone"], ["\\faEnvelope[regular]", "Email"], ["\\faMapMarker*", "Location"], ["\\faGlobe", "Website"],
  ["\\faLinkedinIn", "LinkedIn"], ["\\faGithub", "GitHub"], ["\\faGitlab", "GitLab"], ["\\faWhatsapp", "WhatsApp"],
  ["\\faTelegram", "Telegram"], ["\\faFacebook", "Facebook"], ["\\faInstagram", "Instagram"], ["\\faTwitter", "Twitter / X"],
  ["\\faYoutube", "YouTube"], ["\\faMedium", "Medium"], ["\\faOrcid", "ORCID"], ["\\faGraduationCap", "Google Scholar"],
];
const NEW_GAP = "0.4cm";
const SECTIONS = { // what "Add section" offers, and what such a section starts with
  "Profile": "text", "Work Experience": "entry", "Education": "entry", "Projects": "entry", "Skills": "list", "Certifications": "entry",
  "Awards": "entry", "Publications": "list", "Volunteering": "entry", "Languages": "list", "Interests": "list", "References": "list",
};
const ABOUT_CODE = /project|software|code|open.?source|contribution|portfolio|develop/i; // sections with entries that may be on GitHub

export function resumeForm(app) {
  const { doc } = app.session;
  const list = h("div", { class: "sections" }, doc.sections.map((section) => sectionBlock(app, section)));
  return [
    personBlock(app),
    list,
    button("Add section", (event) => sectionsMenu(app, event.currentTarget), { icon: "plus", class: "quiet add-section" }),
    designCard(app),
  ];
}

/** Unfold whatever contains the field `key`, so that it can be focused. */
export function revealInResume(app, key) {
  const id = key.split(".")[0];
  const holds = (node) => node.id === id || [node.bullets, node.sub, node.paras].some((list) => list?.some(holds));
  for (const section of app.session.doc.sections) {
    for (const item of section.items) if (holds(item)) app.session.expanded.add(item.id);
  }
  if (id === "setup") app.session.expanded.add("setup");
}

// ---------------------------------------------------------------- outline on the left

export function resumeRail(app) {
  const { doc } = app.session;
  const link = (id, label, count) => h("button", { type: "button", class: "rail-link", dataset: { to: id }, onclick: () => app.scrollTo(id) },
    h("span", null, label), count > 0 && h("small", null, count));
  const list = h("ul", { dataset: { list: "section" } }, doc.sections.map((section) => {
    const row = h("li", { class: section.hidden ? "is-hidden" : "", dataset: { sort: "section" } },
      grip(() => sectionMenu(app, section)),
      link(section.id, plain(section.title).trim() || "Untitled section", section.items.filter((item) => !item.hidden && item.kind === "entry").length),
      eye(app, section, "section"));
    row.node = section;
    return row;
  }));
  list.array = doc.sections;
  return [
    versionSwitch(app),
    h("ul", { class: "aligned" }, h("li", null, link("person", "Name and contact"))),
    list,
    h("ul", { class: "aligned" }, h("li", null, link("setup", "Design"))),
    button("Add section", (event) => sectionsMenu(app, event.currentTarget), { icon: "plus", class: "quiet" }),
  ];
}

/** The list of resume versions above the outline. */
function versionSwitch(app) {
  const { session, files } = app;
  const select = h("select", {
    class: "version-switch", "aria-label": "Resume", title: "Versions of your resume",
    onchange: () => {
      const { value } = select;
      select.value = session.path;
      if (value === "new") app.newVersion();
      else app.open(value);
    },
  }, files.resumes.map(({ path }) => h("option", { value: path, selected: path === session.path }, path.startsWith("resumes/") ? nameOf(path) : `${path} (main)`)),
  h("option", { value: "new" }, "New version…"));
  return select;
}

function sectionsMenu(app, anchor) {
  const taken = app.session.doc.sections.map((section) => plain(section.title).trim().toLowerCase());
  const others = Object.keys(SECTIONS).filter((title) => !taken.includes(title.toLowerCase()));
  menu(anchor, [
    { label: "Empty section", icon: "plus", action: () => addSection(app) }, null,
    ...others.map((title) => ({ label: title, action: () => addSection(app, title) })),
  ]);
}

function addSection(app, title = "") {
  const { session } = app;
  const row = (more) => ({ id: session.newId(), hidden: false, text: [], ...more });
  const block = (more) => ({ id: session.newId(), hidden: false, gap: "", ...more });
  const [item, first] = {
    entry: () => { const entry = newEntry(app); return [entry, `${entry.id}.title`]; },
    list: () => { const bullet = row({ sub: [] }); return [block({ kind: "list", bullets: [bullet] }), `${bullet.id}.text`]; },
    text: () => { const para = row({ gap: "" }); return [block({ kind: "text", paras: [para] }), `${para.id}.text`]; },
  }[SECTIONS[title] || "entry"]();
  const section = { id: session.newId(), hidden: false, title: title ? [title] : [], note: [], items: [item] };
  session.expanded.add(item.id);
  app.edit(() => session.doc.sections.push(section), title ? first : `${section.id}.title`);
}

// ---------------------------------------------------------------- name and contact

function personBlock(app) {
  const { doc } = app.session;
  const { header } = doc;
  if (!header) {
    return h("section", { class: "section", id: "s-person" }, h("p", { class: "notice" },
      "The name and contact lines of this file are built differently, so they can only be changed in the .tex file."));
  }
  const list = h("div", { class: "rows contacts", dataset: { list: "contact" } }, header.contacts.map((contact) => contactRow(app, contact)));
  list.array = header.contacts;
  const add = () => {
    const contact = { id: app.session.newId(), hidden: false, icon: "\\faGlobe", url: "", text: [] };
    app.edit(() => header.contacts.push(contact), `${contact.id}.text`);
  };
  return h("section", { class: "section person", id: "s-person" },
    field(app, header, "name", "Name", { key: "name", class: "big-name", without: ["b"] }),
    list,
    h("button", { type: "button", class: "add", onclick: add }, icon("plus"), "Add contact"),
    doc.fullname && labelled("Full name in the page footer and PDF properties", h("input", {
      type: "text", value: doc.fullname, autocomplete: "off", dataset: { key: "fullname" },
      oninput: (event) => {
        doc.fullname = event.target.value;
        app.typed("fullname");
      },
    })));
}

function contactRow(app, contact) {
  const { contacts } = app.session.doc.header;
  const known = CONTACT_ICONS.some(([value]) => value === contact.icon);
  const url = h("input", {
    type: "text", class: "plain", value: contact.url, placeholder: "No link", "aria-label": "Link", title: "Link", spellcheck: "false",
    dataset: { key: `${contact.id}.url` },
    oninput: () => {
      contact.url = url.value.trim();
      app.typed(`${contact.id}.url`);
    },
  });
  // While the link just repeats the text, as in mailto:me@example.com, it follows along when the text is edited.
  const text = field(app, contact, "text", "Shown as", {
    without: ["a", "note"],
    onchange: (nodes) => {
      const was = plain(contact.text).trim(), now = plain(nodes).trim();
      if (was && now && contact.url.endsWith(was)) url.value = contact.url = contact.url.slice(0, -was.length) + now;
      contact.text = nodes;
      app.typed(`${contact.id}.text`);
    },
  });
  const row = h("div", { class: `row-item contact ${contact.hidden ? "is-hidden" : ""}`, dataset: { sort: "contact" } },
    grip(() => [
      { label: "Move up", icon: "up", action: () => shift(app, contacts, contact, -1) },
      { label: "Move down", icon: "down", action: () => shift(app, contacts, contact, 1) },
      null,
      { label: "Delete", icon: "trash", danger: true, action: () => remove(app, contacts, contact, "contact") },
    ]),
    h("select", { "aria-label": "Icon", title: "Icon", onchange: (event) => app.edit(() => { contact.icon = event.target.value; }) },
      [...CONTACT_ICONS, ...(known ? [] : [[contact.icon, contact.icon.replace("\\fa", "")]])].map(([value, label]) =>
        h("option", { value, selected: value === contact.icon }, label))),
    text, url,
    h("span", { class: "row-tools" }, eye(app, contact, "contact"), iconButton("trash", "Delete this contact", () => remove(app, contacts, contact, "contact"))));
  row.node = contact;
  return row;
}

// ---------------------------------------------------------------- sections

const newEntry = (app, gap = "") => ({
  id: app.session.newId(), kind: "entry", hidden: false, gap, title: [], date: [], subtitle: [], tagline: [],
  bullets: [{ id: app.session.newId(), hidden: false, text: [], sub: [] }],
});

function sectionMenu(app, section) {
  const { sections } = app.session.doc;
  const add = (item, part) => app.edit(() => {
    section.items.push(item);
    app.session.expanded.add(item.id);
  }, `${part}`);
  const node = (kind, more) => ({ id: app.session.newId(), kind, hidden: false, gap: "", ...more });
  const row = (more) => ({ id: app.session.newId(), hidden: false, text: [], ...more });
  const sorted = byDate(section.items);
  return [
    { label: "Add entry", icon: "plus", action: () => addEntry(app, section) },
    ABOUT_CODE.test(plain(section.title)) && { label: "Add a project from GitHub…", action: () => addFromGitHub(app, section) },
    { label: "Add subheading", action: () => { const item = node("heading", { title: [] }); add(item, `${item.id}.title`); } },
    { label: "Add bullet list", action: () => { const first = row({ sub: [] }); add(node("list", { bullets: [first] }), `${first.id}.text`); } },
    { label: "Add paragraph", action: () => { const first = row({ gap: "" }); add(node("text", { paras: [first] }), `${first.id}.text`); } },
    !section.note.length && { label: "Add footnote to the title", action: () => { app.session.expanded.add(`${section.id}.note`); app.render(); app.focus(`${section.id}.note`); } },
    null,
    { label: "Move up", icon: "up", action: () => shift(app, sections, section, -1) },
    { label: "Move down", icon: "down", action: () => shift(app, sections, section, 1) },
    { label: "Sort by date, newest first", disabled: !sorted || sorted.every((item, index) => item === section.items[index]), action: () => {
      app.edit(() => section.items.splice(0, section.items.length, ...sorted));
      app.undoToast("Sorted by date");
    } },
    { label: "Space between entries…", disabled: !below(section).length, action: () => spaceEntries(app, section) },
    { label: "Duplicate", icon: "copy", action: () => app.edit(() => sections.splice(sections.indexOf(section) + 1, 0, duplicate(app, section))) },
    { label: section.hidden ? "Show in the PDF" : "Hide from the PDF", icon: section.hidden ? "eye" : "eye-off", action: () => app.edit(() => { section.hidden = !section.hidden; }) },
    null,
    { label: "Delete section", icon: "trash", danger: true, action: () => remove(app, sections, section, "section") },
  ].filter((item) => item !== false);
}

/** What has something above it in a section. An entry without a title goes on with the one above, such as a second job at the same place. */
const below = (section) => section.items.filter((item, index) => index && section.items[index - 1].kind !== "heading"
  && item.kind !== "heading" && (item.kind !== "entry" || plain(item.title).trim()));

/** Ask for one space for all entries of a section, or of the whole resume. */
async function spaceEntries(app, section) {
  const used = Map.groupBy(below(section), ({ gap }) => gap), most = [...used.entries()].sort(([, a], [, b]) => b.length - a.length)[0][0];
  const [, amount = "0", unit = "cm"] = most.match(UNIT) || [];
  const input = h("input", { type: "number", min: "0", max: "50", step: unit === "cm" ? "0.05" : "0.5", required: true, value: Number(amount) });
  const everywhere = h("input", { type: "checkbox" });
  const answer = await ask({
    title: "Space between entries", actions: [{ label: "Use it", value: "use" }],
    body: h("div", null,
      labelled(used.size > 1 ? "They differ now. For all of them" : "For all entries of this section", h("span", { class: "measure" }, input, h("i", null, unit)), "0 leaves only the usual space"),
      h("label", { class: "check" }, everywhere, "In the other sections too")),
  });
  if (!answer) return;
  const gap = Number(input.value) ? `${Number(input.value)}${unit}` : "";
  app.edit(() => {
    for (const one of everywhere.checked ? app.session.doc.sections : [section]) for (const item of below(one)) item.gap = gap;
  });
  app.undoToast(gap ? `${gap} between the entries now` : "Only the usual space between the entries now");
}

function addEntry(app, section) {
  const last = section.items.findLast((item) => item.kind === "entry" && !item.hidden);
  const item = newEntry(app, last ? last.gap || NEW_GAP : "");
  app.session.expanded.add(item.id);
  app.edit(() => section.items.push(item), `${item.id}.title`);
}

/** A project entry with what GitHub says about a repository. */
async function addFromGitHub(app, section) {
  const { session } = app;
  const link = h("input", { type: "text", required: true, placeholder: "https://github.com/owner/name", spellcheck: "false" });
  const answer = await ask({
    title: "Add a project from GitHub", actions: [{ label: "Add it", value: "add" }],
    body: h("label", { class: "labelled" }, h("span", null, "Address of the repository"), link,
      h("small", null, "Its name, dates, topics, languages and links are filled in. Only public repositories can be read.")),
  });
  if (!answer) return;
  try {
    const facts = await during("Asking GitHub…", app.api("github", { link: link.value }));
    if (session !== app.session) return;
    const month = (date) => `${SHORT[date.slice(5) - 1]} ${date.slice(0, 4)}`;
    const capital = (text) => text.replace(/[-_]+/g, " ").replace(/(?<!\p{L})\p{Ll}/gu, (letter) => letter.toUpperCase());
    const bullet = (...text) => ({ id: session.newId(), hidden: false, text, sub: [] });
    const to = (url, text) => ({ t: "a", url, c: [text] });
    const item = Object.assign(newEntry(app, section.items.some(({ gap }) => gap) ? NEW_GAP : ""), {
      title: [capital(facts.name)], date: [facts.start === facts.end ? month(facts.start) : `${month(facts.start)} – ${month(facts.end)}`],
      tagline: facts.topics.length ? [facts.topics.map(capital).join(", ")] : [],
      bullets: [
        ...(facts.about ? [bullet(facts.about)] : []),
        ...(facts.languages.length ? [bullet(`Stack: ${facts.languages.join(", ")}`)] : []),
        bullet("Access: ", to(facts.code, "Code"), ...(facts.demo ? [", ", to(facts.demo, "Demo")] : [])),
      ],
    });
    session.expanded.add(item.id);
    app.edit(() => section.items.unshift(item), `${item.id}.title`);
  } catch (problem) {
    toast(problem.message, { kind: "error" });
  }
}

function sectionBlock(app, section) {
  const list = h("div", { class: "items", dataset: { list: "item" } }, section.items.map((item) => itemBlock(app, section, item)));
  list.array = section.items;
  const withNote = section.note.length || app.session.expanded.has(`${section.id}.note`);
  return h("section", { class: `section ${section.hidden ? "is-hidden" : ""}`, id: `s-${section.id}` },
    h("header", null,
      field(app, section, "title", "Section title", { class: "section-title", without: ["b", "note"] }),
      section.hidden && h("span", { class: "tag" }, "Hidden"),
      eye(app, section, "section"),
      iconButton("more", "More for this section", (event) => menu(event.currentTarget, sectionMenu(app, section)), { "aria-haspopup": "menu" })),
    withNote && h("div", { class: "section-note" }, h("sup", null, "1"), field(app, section, "note", "Footnote")),
    list,
    h("button", { type: "button", class: "add", onclick: () => addEntry(app, section) }, icon("plus"), "Add entry"));
}

function itemMenu(app, section, item) {
  const { items } = section;
  const { sections } = app.session.doc;
  return [
    { label: "Move up", icon: "up", action: () => shift(app, items, item, -1) },
    { label: "Move down", icon: "down", action: () => shift(app, items, item, 1) },
    sections.length > 1 && {
      label: "Move to another section…",
      action: () => menu(document.querySelector(`[data-item="${item.id}"] .grip`), sections.filter((other) => other !== section).map((other) => ({
        label: `${plain(other.title).trim() || "Untitled section"}${other.hidden ? " (hidden)" : ""}`,
        action: () => app.edit(() => other.items.push(...items.splice(items.indexOf(item), 1)), `${item.id}.title`),
      }))),
    },
    { label: "Duplicate", icon: "copy", action: () => app.edit(() => items.splice(items.indexOf(item) + 1, 0, duplicate(app, item))) },
    { label: "Copy as plain text", hint: "for forms", action: () => copyText(itemText(item)) },
    null,
    { label: "Delete", icon: "trash", danger: true, action: () => remove(app, items, item, item.kind === "entry" ? "entry" : "block") },
  ].filter((entry) => entry !== false);
}

function itemBlock(app, section, item) {
  const parts = { entry: entryParts, heading: headingParts, list: listParts, text: textParts, raw: rawParts }[item.kind];
  // A list or text that is all there is in a section needs no tools of its own: the section has the same ones.
  const alone = section.items.length === 1 && !item.hidden && ["list", "text"].includes(item.kind);
  const box = h("article", {
    class: `item ${item.kind} ${item.hidden ? "is-hidden" : ""} ${alone ? "alone" : ""}`, dataset: { sort: "item", item: item.id },
  }, grip(() => itemMenu(app, section, item)), parts(app, item, section));
  box.node = item;
  return box;
}

const headingParts = (app, item) => [
  field(app, item, "title", "Subheading", { class: "subheading" }),
  h("span", { class: "row-tools" }, eye(app, item, "subheading")),
];
const listParts = (app, item) => [h("div", { class: "body" }, rows(app, item.bullets, "bullet")), h("span", { class: "row-tools" }, eye(app, item, "list"))];
const textParts = (app, item) => [h("div", { class: "body" }, rows(app, item.paras, "paragraph")), h("span", { class: "row-tools" }, eye(app, item, "text"))];

function rawParts(app, item) {
  const area = h("textarea", {
    class: "code", rows: Math.min(14, item.tex.split("\n").length + 1), value: item.tex, spellcheck: "false", "aria-label": "LaTeX",
    title: "The editor has no form for this part, so it is shown as LaTeX", dataset: { key: `${item.id}.tex` },
    oninput: () => {
      item.tex = area.value;
      app.typed(`${item.id}.tex`);
    },
  });
  return [area, h("span", { class: "row-tools" }, eye(app, item, "block"))];
}

function entryParts(app, item, section) {
  const { expanded } = app.session;
  const open = expanded.has(item.id);
  const toggle = () => {
    if (!expanded.delete(item.id)) expanded.add(item.id);
    app.render();
    document.querySelector(`[data-item="${item.id}"] .fold`)?.focus({ preventScroll: true });
  };
  const tools = h("span", { class: "row-tools" }, item.hidden && h("span", { class: "tag" }, "Hidden"), eye(app, item, "entry"),
    h("button", {
      type: "button", class: "icon-button fold", title: open ? "Fold" : "Edit", "aria-label": open ? "Fold" : "Edit", "aria-expanded": String(open),
      onclick: toggle,
    }, icon("chevron")));
  if (!open) {
    const title = plain(item.title).trim(), subtitle = plain(item.subtitle).trim();
    const words = [title && h("b", null, title), subtitle && h("i", null, subtitle)];
    return [
      h("button", { type: "button", class: "summary", onclick: () => app.focus(`${item.id}.${title || !subtitle ? "title" : "subtitle"}`) },
        h("span", { class: "names" }, title || subtitle ? words : h("em", null, "Untitled entry")),
        h("span", { class: "date" }, toDom(item.date))),
      tools,
    ];
  }
  // Right below the section's title or a subheading there is never extra space.
  const above = section.items.slice(0, section.items.indexOf(item)).findLast((other) => !other.hidden);
  const gap = above && above.kind !== "heading" && h("input", {
    type: "text", value: item.gap, placeholder: "none", spellcheck: "false", size: "7", list: "gaps", "aria-label": "Space above",
    oninput: () => {
      const value = gap.value.replace(/\s/g, "");
      const valid = /^(\d*\.?\d+(mm|cm|in|pt|em|ex))?$/.test(value);
      gap.setAttribute("aria-invalid", String(!valid));
      if (!valid) return;
      item.gap = value;
      app.typed(`${item.id}.gap`);
    },
  });
  return [
    h("div", { class: "body" },
      h("div", { class: "entry-top" },
        field(app, item, "title", "Title", { class: "title", without: ["b"] }),
        field(app, item, "date", "Date", { class: "date", without: ["i"] })),
      field(app, item, "subtitle", "Subtitle", { class: "subtitle", without: ["i"] }),
      field(app, item, "tagline", "Keywords", { class: "tagline", without: ["i"] }),
      rows(app, item.bullets, "bullet"),
      gap && h("label", { class: "gap" }, "Space above", gap)),
    tools,
  ];
}
