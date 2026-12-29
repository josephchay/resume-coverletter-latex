/* Files for other people: the export dialog, the files that are sent with an application, and the email for them. */

import { ask, button, during, h, toast } from "./ui.js";
import { plain } from "./rich.js";
import { asText, letterText } from "./plaintext.js";
import { nameOfJob } from "./jobs.js";

const LONGEST_MAILTO = 1900; // characters; mail programs cut off longer links
const FORMATS = { pdf: "PDF", docx: "Word", txt: "Plain text" };

/** Offer a file for download: its text, or the address where the server has it. */
export function download(name, text, type) {
  const url = type ? URL.createObjectURL(new Blob([text], { type })) : text;
  h("a", { href: url, download: name }).click();
  if (type) setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function copyText(text, message = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast("The browser did not allow copying.", { kind: "error" });
  }
}

/** The user's name as it is written on a document. "JANE DOE" is meant to look big, not to be shouted in a file name. */
function personOn(doc) {
  const name = plain(doc?.kind === "letter" ? doc.fields.sendername : doc?.header?.name).trim();
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(?<!\p{L})\p{L}/gu, (letter) => letter.toUpperCase()) : name;
}

/** What the server needs to know to make a file of a document. An open one is sent as it is in the form, saved or not. */
function sourceOf(app, path) {
  const session = app.sessions.get(path);
  return session ? { path: session.path || session.key, rev: session.rev, doc: session.doc } : { path };
}

const make = (app, wanted, message) => during(message, app.api("export", wanted));

/** Certificates and other PDFs that can be added. `chosen` is a Set of their names. */
function attachmentList(app, chosen) {
  const box = h("div", { class: "attachments" });
  const upload = h("input", { type: "file", accept: "application/pdf", multiple: true, hidden: true, onchange: async () => {
    for (const file of upload.files) {
      try {
        chosen.add((await app.api(`attachment?name=${encodeURIComponent(file.name)}`, file)).name);
      } catch (problem) {
        toast(problem.message, { kind: "error" });
      }
    }
    await app.refreshFiles();
    draw();
  } });
  const draw = () => box.replaceChildren(
    ...app.files.attachments.map((name) => h("label", { class: "check" },
      h("input", { type: "checkbox", checked: chosen.has(name), onchange: (event) => (event.target.checked ? chosen.add(name) : chosen.delete(name)) }), name)),
    button("Add a PDF…", () => upload.click(), { class: "quiet", title: "A certificate or transcript, for example. It is kept in the attachments folder" }), upload);
  draw();
  return box;
}

const nameField = (value, ending) => {
  const input = h("input", { type: "text", value, required: true, maxlength: 120, spellcheck: "false" });
  return { input, box: h("label", { class: "labelled" }, h("span", null, "File name"), h("span", { class: "with-ending" }, input, ending)) };
};

// ---------------------------------------------------------------- one document

export async function exportDialog(app) {
  const { session } = app;
  const letter = session.kind === "letter";
  const chosen = new Set();
  let format = localStorage.getItem("exportFormat") in FORMATS ? localStorage.getItem("exportFormat") : "pdf";
  let resume = "", addresses = true;
  const ending = h("span");
  const { input, box } = nameField(`${personOn(session.doc)} - ${letter ? "Cover Letter" : "Resume"}`.replace(/^ - /, ""), ending);
  const options = h("div", { class: "options" });
  const draw = () => {
    ending.textContent = `.${format}`;
    options.replaceChildren(...[
      format === "pdf" && h("details", { open: chosen.size > 0 || Boolean(resume) }, h("summary", null, "Add more to the same PDF"),
        letter && h("label", { class: "labelled" }, h("span", null, "Resume after the letter"),
          h("select", { onchange: (event) => { resume = event.target.value; } }, h("option", { value: "" }, "None"),
            app.files.resumes.map(({ path }) => h("option", { value: path, selected: path === resume }, path)))),
        attachmentList(app, chosen)),
      format === "docx" && h("p", null, "The text, headings, lists and links stay the same. The look is close to the PDF, but not identical."),
      format === "txt" && !letter && h("label", { class: "check" }, h("input", { type: "checkbox", checked: addresses, onchange: (event) => { addresses = event.target.checked; } }), "Write web addresses after links"),
      format === "txt" && button("Copy the text", () => copyText(asText(session.doc, { addresses })), { class: "quiet" }),
    ].filter(Boolean));
  };
  draw();
  const answer = await ask({
    title: "Export",
    body: h("div", { class: "export" },
      h("div", { class: "choices", role: "radiogroup", "aria-label": "Format" }, Object.entries(FORMATS).map(([value, label]) => h("label", null,
        h("input", { type: "radio", name: "format", value, checked: value === format, onchange: () => { format = value; draw(); } }), label))),
      box, options),
    actions: [{ label: "Download", value: "download" }],
  });
  if (!answer) return;
  localStorage.setItem("exportFormat", format);
  const name = input.value.trim();
  if (format === "txt") return void download(`${name}.txt`, asText(session.doc, { addresses }).replaceAll("\n", "\r\n"), "text/plain");
  const documents = [{ path: session.path || session.key, rev: session.rev, doc: session.doc }, ...(format === "pdf" && resume ? [sourceOf(app, resume)] : [])];
  try {
    const file = await make(app, { documents, extras: format === "pdf" ? [...chosen] : [], name, format }, `Making the ${format === "pdf" ? "PDF" : "Word document"}…`);
    download(file.name, `/${file.url.split("/").map(encodeURIComponent).join("/")}`);
  } catch (problem) {
    toast(problem.message, { kind: "error" });
  }
}

// ---------------------------------------------------------------- everything for an application

export async function exportFor(app, job) {
  await app.loadResume(job.resume);
  const chosen = new Set();
  const person = personOn(app.resumeDoc?.doc) || personOn(app.sessions.get(job.letter)?.doc);
  const parts = [["letter", "Cover Letter"], ["resume", "Resume"]].filter(([name]) => app.exists(job[name])).map(([name, label]) => ({ name, label, on: true }));
  let together = localStorage.getItem("sendTogether") === "yes", alsoWord = false;
  const { input, box } = nameField(person, h("span"));
  box.querySelector("span").textContent = "The files are named";
  const names = h("small", null);
  const draw = () => { names.textContent = (together ? [`${input.value} - Application.pdf`] : parts.filter(({ on }) => on).map(({ label }) => `${input.value} - ${label}.pdf`)).join(", "); };
  input.addEventListener("input", draw);
  draw();
  const check = (label, checked, onchange) => h("label", { class: "check" }, h("input", { type: "checkbox", checked, onchange: (event) => { onchange(event.target.checked); draw(); } }), label);
  const answer = await ask({
    title: "Files to send",
    body: h("div", { class: "export" },
      h("p", null, `They are put in a folder of their own${job.folder ? `, applications/${job.folder}` : " inside “applications”"}.`),
      parts.map((part) => check(part.label, true, (on) => { part.on = on; })),
      attachmentList(app, chosen),
      h("div", { class: "choices", role: "radiogroup", "aria-label": "How many files" },
        [[false, "Separate PDFs"], [true, "One PDF"]].map(([value, label]) => h("label", null, h("input", { type: "radio", name: "together", checked: together === value, onchange: () => { together = value; draw(); } }), label))),
      check("Word documents as well", false, (on) => { alsoWord = on; }),
      box, names),
    actions: [{ label: "Make them", value: "make" }],
  });
  if (!answer) return;
  localStorage.setItem("sendTogether", together ? "yes" : "no");
  const wanted = parts.filter(({ on }) => on), name = input.value.trim();
  const files = together
    ? [{ documents: wanted.map((part) => sourceOf(app, job[part.name])), extras: [...chosen], name: `${name} - Application` }]
    : [...wanted.map((part) => ({ documents: [sourceOf(app, job[part.name])], name: `${name} - ${part.label}` })),
      ...[...chosen].map((extra) => ({ documents: [], extras: [extra], name: extra.replace(/\.pdf$/i, "") }))];
  if (alsoWord) files.push(...wanted.map((part) => ({ documents: [sourceOf(app, job[part.name])], name: `${name} - ${part.label}`, format: "docx" })));
  try {
    for (const [index, file] of files.entries()) await make(app, { ...file, application: job.id }, `Making file ${index + 1} of ${files.length}…`);
    toast(files.length === 1 ? "The file is ready" : `${files.length} files are ready`, { label: "Show in folder", action: () => app.reveal(`applications/${app.jobs.get(job.id).folder}/`) });
  } catch (problem) {
    toast(problem.message, { kind: "error" });
  }
  await app.jobs.load();
  if (app.view === "applications") app.render();
}

// ---------------------------------------------------------------- email

const ADDRESS_RE = /[^\s<>,;]+@[^\s<>,;]+\.[^\s<>,;]+/;

export async function emailDialog(app, job) {
  await app.loadResume(job.resume);
  const person = personOn(app.resumeDoc?.doc);
  const letter = app.exists(job.letter) ? app.sessions.get(job.letter)?.doc || (await app.api(`open?path=${encodeURIComponent(job.letter)}`)).doc : null;
  const contact = job.contact.replace(ADDRESS_RE, "").split(",")[0].replace(/[<>()]/g, "").trim();
  const greeting = letter ? plain(letter.fields.salutation).trim() : contact ? `Dear ${contact},` : "Dear Sir or Madam,";
  const note = [greeting, `Please find attached my application for the position of ${job.role || "…"}${job.company ? ` at ${job.company}` : ""}.`,
    "I would be glad to tell you more in an interview.", `Kind regards,\n${person}`].join("\n\n");
  const to = h("input", { type: "email", value: job.contact.match(ADDRESS_RE)?.[0] || "", placeholder: "Leave it empty to fill it in later", spellcheck: "false" });
  const subject = h("input", { type: "text", value: `Application for ${nameOfJob(job, "…")}${person ? ` – ${person}` : ""}` });
  const text = h("textarea", { rows: "10", spellcheck: "true", value: note });
  const answer = await ask({
    title: "Email",
    body: h("div", { class: "export" },
      h("label", { class: "labelled" }, h("span", null, "To"), to),
      h("label", { class: "labelled" }, h("span", null, "Subject"), subject),
      letter && h("div", { class: "choices", role: "radiogroup", "aria-label": "Text" },
        [["note", "Short note"], ["letter", "The whole letter"]].map(([value, label], index) => h("label", null,
          h("input", { type: "radio", name: "text", checked: !index, onchange: () => { text.value = value === "note" ? note : letterText(letter, { body: true }); } }), label))),
      h("label", { class: "labelled" }, h("span", null, "Text"), text),
      h("small", null, "Your mail program opens with this text. Attach the files there: a web page is not allowed to do that.")),
    actions: [{ label: "Copy the text", value: "copy" }, { label: "Open in mail program", value: "open" }],
  });
  if (!answer) return;
  if (answer === "copy") return void copyText(text.value, "Copied. Paste it into your email");
  const link = (body) => `mailto:${encodeURIComponent(to.value.trim()).replaceAll("%40", "@")}?subject=${encodeURIComponent(subject.value)}${body ? `&body=${encodeURIComponent(body.replaceAll("\n", "\r\n"))}` : ""}`;
  const whole = link(text.value);
  if (whole.length > LONGEST_MAILTO) await copyText(text.value, "The text is too long for the mail program, so it was copied: paste it there");
  h("a", { href: whole.length > LONGEST_MAILTO ? link("") : whole }).click();
  if (job.files.length) app.reveal(`applications/${job.folder}/`);
}
