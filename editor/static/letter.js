/* The cover letter form, the list of letters, and the start page for a new one. */

import { button, h, icon, iconButton, menu, toast, when } from "./ui.js";
import { plain, shown } from "./rich.js";
import { JOB, LABELS, RECIPIENT, SENDER } from "./doc.js";
import { card, field, rows } from "./form.js";
import { designCard } from "./design.js";
import { nameOf } from "./files.js";
import { STATUS, nameOfJob } from "./jobs.js";

const HINTS = { companyindustry: "Continues the sentence after the company name, for example “a company operating within the robotics sector”." };
const LENGTH = /^\d{1,2}(\.\d+)?(mm|cm|in|pt)$/;

/** A detail such as the company name, for the chips inside the text. `known`: this document has it. */
export function letterDetail(app, name) {
  const fields = app.session?.doc.fields || {};
  const key = name === "jobtitle" ? "senderrole" : name;
  const text = name === "today" ? today() : plain(fields[key]);
  return { label: LABELS[name] || name, text, known: name === "today" || key in fields };
}

const today = () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** Details the letter's text uses that are still empty: they would be printed as COMPANYNAME and so on. */
export function missingFields(session) {
  if (isTemplate(session)) return [];
  const text = JSON.stringify([printed(session.doc), shown(session.doc.fields.applicationtitle)]);
  return JOB.filter((name) => name in session.doc.fields && !plain(session.doc.fields[name]).trim())
    .filter((name) => text.includes(`"name":"${name}"`) || (name === "senderrole" && text.includes('"name":"jobtitle"')) || name === "companyname");
}

/** The same as labels. */
export const missingDetails = (session) => missingFields(session).map((name) => LABELS[name]);

/** What the paragraphs print. */
const printed = (doc) => doc.paras.filter((para) => !para.hidden).map((para) => shown(para.text));

/** Turn a freshly opened template into the start of a letter: address lines nobody filled in are left out. */
export function prepareLetter(doc) {
  for (const name of ["recipientaddress", "recipientcity"]) if (doc.fields[name] === null) doc.fields[name] = [];
  return doc;
}

const isTemplate = (session) => Boolean(session.path) && !session.path.startsWith("letters/");

// ---------------------------------------------------------------- the form

export function letterForm(app) {
  const { doc } = app.session;
  const { fields } = doc;
  const template = isTemplate(app.session);
  const block = (title, id, ...content) => h("section", { class: "section", id: `s-${id}` }, h("h2", { class: "block-title" }, title), content);
  const some = (names) => names.filter((name) => name in fields && !(template && fields[name] === null)).map((name) => detail(app, name));
  const job = some(JOB), recipient = some(RECIPIENT);
  return [
    template && h("p", { class: "notice" }, h("span", null, "This is the template itself. Changes here apply to every new letter made from it."),
      button("New letter from it", () => app.newLetter(app.session.path))),
    !template && jobLine(app),
    !template && !app.jobs.of(app.session)?.ad && JOB.some((name) => name in fields) && fillPanel(app),
    (job.length > 0 || recipient.length > 0) && block("Who it is for", "job", h("div", { class: "details" }, job, recipient)),
    block("Letter", "letter",
      h("div", { class: "details" }, some(["applicationtitle", "subject", "salutation"])),
      rows(app, doc.paras, "paragraph"),
      h("div", { class: "details" }, some(["closing"]))),
    card(app, "you", "Your details", h("div", { class: "details" }, some(SENDER), dateDetail(app), signature(app))),
    designCard(app),
  ];
}

/** Which application the letter belongs to. */
function jobLine(app) {
  const job = app.jobs.of(app.session);
  return job && h("p", { class: "notice" }, h("span", null, "Application: ", h("b", null, nameOfJob(job)), ` – ${STATUS[job.status]}`),
    button("Open the application", () => app.showApplication(job.id), { class: "quiet" }));
}

export function revealInLetter(app, key) {
  const name = key.replace("field:", "");
  if (SENDER.includes(name) || ["letterdate", "signatureimage"].includes(name)) app.session.expanded.add("you");
  if (key.startsWith("setup")) app.session.expanded.add("setup");
}

function detail(app, name) {
  const { doc, found } = app.session;
  const missing = missingDetails(app.session).includes(LABELS[name]);
  const input = field(app, doc.fields, name, LABELS[name], {
    key: `field:${name}`, placeholder: "", breaks: name === "recipient", class: "boxed",
  });
  const now = plain(doc.fields[name]).trim();
  const others = (found?.[name] || []).filter(([value]) => value !== now);
  return h("div", { class: `labelled ${missing ? "missing" : ""}`, dataset: { detail: name } },
    h("span", null, LABELS[name], missing && h("em", null, "still empty")),
    input,
    HINTS[name] && h("small", null, HINTS[name]),
    others.length > 0 && h("div", { class: "suggestions" }, h("small", null, "Also found:"), others.map(([value, origin]) =>
      h("button", { type: "button", title: origin, onclick: () => app.edit(() => { doc.fields[name] = [value]; }, `field:${name}`) }, value))));
}

function dateDetail(app) {
  const { fields } = app.session.doc;
  if (!("letterdate" in fields)) return null;
  const automatic = JSON.stringify(fields.letterdate) === '[{"t":"var","name":"today"}]';
  const change = (event) => app.edit(() => { fields.letterdate = event.target.checked ? [{ t: "var", name: "today" }] : [today()]; });
  return h("div", { class: "labelled" }, h("span", null, "Date"),
    automatic ? h("div", { class: "boxed fixed", tabindex: "-1", dataset: { key: "field:letterdate" } }, today()) : field(app, fields, "letterdate", "Date", { key: "field:letterdate", class: "boxed" }),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: automatic, onchange: change }), "Always the day the PDF is made"));
}

// ---------------------------------------------------------------- auto-fill

function fillPanel(app) {
  const { session } = app;
  const source = h("textarea", {
    rows: "2", value: session.source || "", "aria-label": "Job ad", placeholder: "Paste a link to the job ad or the company’s website, or the text of the ad",
    oninput: () => { session.source = source.value; },
  });
  const go = button("Fill in details", async () => {
    go.disabled = true;
    go.textContent = "Reading…";
    try {
      const { found, note } = await app.jobs.read(source.value, session);
      if (app.session === session) fillFrom(app, found);
      if (note) toast(note);
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
    go.disabled = false;
    go.textContent = "Fill in details";
  });
  return h("section", { class: "section fill" }, source, go);
}

/** Take the best suggestion for every detail that is still empty, and offer the rest next to it. */
export function fillFrom(app, found) {
  const { doc } = app.session;
  // "a company operating within the robotics" needs a last word, unless the letter itself goes on with it.
  const goesOn = /"name":"companyindustry"\},"\s*(sector|industry)/.test(JSON.stringify(printed(doc)));
  for (const candidate of found.companyindustry || []) {
    if (!goesOn && !/(sector|industry)$/.test(candidate[0])) candidate[0] += " sector";
  }
  app.session.found = found;
  app.edit(() => {
    for (const [name, [[value]]] of Object.entries(found)) {
      if (name in doc.fields && !plain(doc.fields[name]).trim()) doc.fields[name] = [value];
    }
  });
  app.render();
}

// ---------------------------------------------------------------- signature

function signature(app) {
  const { doc } = app.session;
  const { image, hidden } = doc.signature;
  if (!image) return null;
  const { images } = app.files;
  const found = images.includes(image);
  const upload = h("input", { type: "file", accept: "image/png,image/jpeg", hidden: true, onchange: () => upload.files[0] && add(app, upload.files[0]) });
  const width = h("input", {
    type: "text", value: doc.signature.width, spellcheck: "false", size: "6", "aria-label": "Signature width",
    oninput: () => {
      const value = width.value.replace(/\s/g, ""), valid = LENGTH.test(value);
      width.setAttribute("aria-invalid", String(!valid));
      if (!valid) return;
      doc.signature.width = value;
      app.typed("signature.width");
    },
  });
  return h("div", { class: "labelled signature" }, h("span", null, "Signature"),
    h("div", { class: "row" },
      !hidden && (found ? h("img", { src: `/image/${encodeURIComponent(image)}`, alt: "Your signature" }) : h("span", { class: "missing-picture" }, `${image} is not in the project folder`)),
      h("select", { "aria-label": "Signature picture", dataset: { key: "field:signatureimage" }, onchange: (event) => app.edit(() => usePicture(doc, event.target.value)) },
        hidden != null && h("option", { value: "", selected: hidden }, "No picture"),
        [...new Set([image, ...images])].map((name) => h("option", { value: name, selected: !hidden && name === image }, name))),
      button("Add picture…", () => upload.click()), upload, !hidden && width),
    h("small", null, "Empty space around a new picture is cut off automatically."));
}

/** `name`: "" for a letter without a picture. */
function usePicture({ signature: sign }, name) {
  sign.image = name || sign.image;
  if (sign.hidden != null) sign.hidden = !name;
}

async function add(app, file) {
  const { session } = app;
  try {
    const picture = await cropped(file);
    const { name } = await app.api(`image?name=${encodeURIComponent(`${file.name.replace(/(-cropped)?\.\w+$/, "")}-cropped.png`)}`, picture);
    await app.refreshFiles();
    if (app.session === session) app.edit(() => usePicture(session.doc, name));
  } catch (problem) {
    toast(problem.message || "That picture cannot be read.", { kind: "error" });
  }
}

/** Cut the empty border off a scanned signature: everything that looks like the top left corner. */
async function cropped(file) {
  const picture = await createImageBitmap(file);
  const canvas = h("canvas", { width: picture.width, height: picture.height });
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  paint.drawImage(picture, 0, 0);
  const { data } = paint.getImageData(0, 0, canvas.width, canvas.height);
  const differs = (i) => data[i + 3] > 16 && (data[3] <= 16 || [0, 1, 2].some((k) => Math.abs(data[i + k] - data[k]) > 40));
  let left = canvas.width, right = -1, top = canvas.height, bottom = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (!differs((y * canvas.width + x) * 4)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) throw new Error("That picture looks empty.");
  const width = right - left + 1, height = bottom - top + 1, scale = Math.min(1, 1400 / width);
  const result = h("canvas", { width: Math.round(width * scale), height: Math.max(1, Math.round(height * scale)) });
  result.getContext("2d").drawImage(picture, left, top, width, height, 0, 0, result.width, result.height);
  return new Promise((resolve) => { result.toBlob(resolve, "image/png"); });
}

// ---------------------------------------------------------------- lists

export function letterRail(app) {
  const { letters, templates } = app.files;
  const item = (path, title, subtitle, session) => {
    const current = session ? session === app.session : path === app.session?.path;
    const open = session || app.sessions.get(path);
    return h("li", null,
      h("button", { type: "button", class: "rail-link", "aria-current": current ? "page" : null, onclick: () => (session ? app.show(session) : app.open(path)) },
        h("span", null, title, subtitle && h("small", null, subtitle)), open?.unsaved && h("i", { class: "dot", title: "Not saved yet" })),
      iconButton("more", "More",
        (event) => menu(event.currentTarget, session ? [{ label: "Throw away", icon: "trash", danger: true, action: () => app.discard(session) }] : letterMenu(app, path))));
  };
  const drafts = [...app.sessions.values()].filter((session) => session.kind === "letter" && !session.path);
  return [
    button("New letter", () => app.home(), { icon: "plus", class: "new" }),
    h("h2", null, "Letters"),
    drafts.length + letters.length > 0
      ? h("ul", null,
          drafts.map((session) => item(null, plain(session.doc.fields.companyname) || "New letter", plain(session.doc.fields.senderrole) || "Not saved yet", session)),
          letters.map((letter) => item(letter.path, letter.company || nameOf(letter.path), letter.role)))
      : h("p", { class: "empty" }, "Letters you write are kept here."),
    h("h2", null, "Templates"),
    h("ul", null, templates.map((template) => item(template.path, nameOf(template.path)))),
  ];
}

const letterMenu = (app, path) => [
  { label: path.startsWith("letters/") ? "New letter with this text" : "New letter from it", icon: "copy", action: () => app.newLetter(path) },
  { label: "Rename…", action: () => app.rename(path) },
  { label: "Show in folder", icon: "folder", action: () => app.reveal(path) },
  null,
  { label: "Delete", icon: "trash", danger: true, action: () => app.remove(path) },
];

/** The start page: pick a template, or go on with an earlier letter. */
export function lettersHome(app) {
  const { letters, templates } = app.files;
  const ad = app.letterFor;
  const deleted = app.files.trash.filter(({ kind }) => kind !== "resumes");
  return [
    h("section", { class: "home" },
      h("h1", null, "New cover letter"),
      ad ? h("p", { class: "notice" }, h("span", null, "For ", h("b", null, nameOfJob(ad)), ". Choose a template: the details are filled in."), button("Not for this job", () => app.home(), { class: "quiet" }))
        : h("p", null, "Start from one of your templates. The template itself stays as it is."),
      h("div", { class: "templates" }, templates.map((template) => {
        const picture = h("img", { src: `/thumbnail/${template.path}?${template.modified}`, alt: "", onerror: () => picture.remove() });
        return h("button", { type: "button", onclick: () => app.newLetter(template.path) },
          h("span", { class: "paper" }, picture), h("b", null, nameOf(template.path)),
          h("small", null, template.blank ? "Asks for position, company and address" : "Fixed text to rewrite"));
      })),
      templates.length === 0 && h("p", { class: "notice" }, "There are no letter templates (.tex files) in the project folder."),
      letters.length > 0 && [
        h("h2", null, "Your letters"),
        h("ul", { class: "letters" }, letters.map((letter) => h("li", null,
          h("button", { type: "button", onclick: () => app.open(letter.path) },
            icon("letter"), h("b", null, letter.company || nameOf(letter.path)), h("span", null, letter.role), h("small", null, when(letter.modified)))))),
      ],
      deleted.length > 0 && h("details", { class: "deleted" }, h("summary", null, `Deleted (${deleted.length})`),
        h("ul", { class: "letters" }, deleted.map(({ token, name, title, when: time, kind }) => h("li", null, h("div", null,
          icon("trash"), h("b", null, title || name), h("span", null, `${kind === "templates" ? "Template, d" : "D"}eleted ${when(time)}`),
          button("Bring back", () => app.restore(token)))))))),
  ];
}
