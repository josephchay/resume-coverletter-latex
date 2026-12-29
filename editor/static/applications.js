/* The Applications view: every job applied for, what is next, and the documents and files that belong to it. */

import { ask, button, h, icon, iconButton, menu, toast, when } from "./ui.js";
import { CLOSED, STATUS, dueOf, inWords, nameOfJob } from "./jobs.js";
import { download } from "./export.js";
import { nameOf } from "./files.js";

const SAVE_PAUSE = 500; // milliseconds without typing before a change is stored
const FEW = 6; // with more applications than this there is a search field

const longDate = (date) => new Date(`${date}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

// ---------------------------------------------------------------- list on the left

export function applicationsRail(app) {
  const { list } = app.jobs;
  const link = (job) => h("li", null, h("button", {
    type: "button", class: "rail-link", "aria-current": app.job === job.id ? "page" : null, onclick: () => app.showApplication(job.id),
  }, h("span", null, job.company || job.role || "Untitled", job.company && job.role && h("small", null, job.role))));
  const groups = Object.entries(STATUS).map(([status, label]) => [label, list.filter((job) => job.status === status)]).filter(([, jobs]) => jobs.length);
  return [
    button("New application", () => app.showApplication("new"), { icon: "plus", class: "new" }),
    h("ul", null, h("li", null, h("button", { type: "button", class: "rail-link", "aria-current": !app.job ? "page" : null, onclick: () => app.showApplication(null) }, h("span", null, "All applications"), h("small", null, list.length || "")))),
    ...groups.flatMap(([label, jobs]) => [h("h2", null, label), h("ul", null, jobs.map(link))]),
  ];
}

export function applicationsPage(app) {
  if (app.job === "new") return newPage(app);
  const job = app.jobs.get(app.job);
  return job ? detailsPage(app, job) : listPage(app);
}

// ---------------------------------------------------------------- all applications

function listPage(app) {
  const { list } = app.jobs;
  if (!list.length) return [h("section", { class: "home" }, h("h1", null, "Applications"), h("p", null, "Keep track of the jobs you apply for: their deadlines, what is next, and which letter and resume you sent."), startBlock(app))];
  const counts = Object.entries(STATUS).map(([status, label]) => [status, label, list.filter((job) => job.status === status).length]).filter(([, , count]) => count);
  const body = h("tbody");
  const fill = () => {
    const words = (app.jobSearch || "").toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (job) => words.every((word) => [job.company, job.role, job.notes, job.contact, job.next].join(" ").toLowerCase().includes(word));
    const shown = list.filter((job) => (!app.jobFilter || job.status === app.jobFilter) && matches(job)).sort(byUrgency);
    body.replaceChildren(...(shown.length ? shown.map((job) => jobRow(app, job)) : [h("tr", null, h("td", { colspan: 4, class: "quiet" }, "None of your applications match."))]));
  };
  fill();
  const chip = (status, label, count) => h("button", {
    type: "button", class: "pill", "aria-pressed": String((app.jobFilter || "") === status), onclick: () => { app.jobFilter = status; app.render(); },
  }, label, h("small", null, count));
  return [h("section", { class: "home applications" },
    h("div", { class: "line" }, h("h1", null, "Applications"),
      button("New application", () => app.showApplication("new"), { icon: "plus", class: "primary" }),
      iconButton("more", "More", (event) => menu(event.currentTarget, [
        { label: "Save the list as a table (CSV)", icon: "page", action: () => download("Applications.csv", asCsv(list), "text/csv") },
        { label: "Open its folder", icon: "folder", action: () => app.reveal("applications/") },
      ]))),
    h("div", { class: "filters" }, counts.length > 1 && [chip("", "All", list.length), counts.map(([status, label, count]) => chip(status, label, count))],
      list.length > FEW && h("input", { type: "search", placeholder: "Search", "aria-label": "Search", value: app.jobSearch || "", oninput: (event) => { app.jobSearch = event.target.value; fill(); } })),
    h("table", { class: "jobs" }, h("thead", null, h("tr", null, h("th", null, "Job"), h("th", null, "Status"), h("th", null, "Next"), h("th", null, "Documents"))), body))];
}

/** What needs attention first comes first: by the date of the next step, then the newest. Closed ones are last. */
function byUrgency(a, b) {
  const closed = CLOSED.includes(a.status) - CLOSED.includes(b.status);
  const [first, second] = [dueOf(a)?.date || "9999", dueOf(b)?.date || "9999"];
  return closed || (first < second ? -1 : first > second ? 1 : b.created - a.created);
}

function jobRow(app, job) {
  const due = dueOf(job);
  const doc = (path, label) => path && button(label, () => app.open(path), { class: "quiet small", title: path, disabled: !app.exists(path) });
  return h("tr", { class: CLOSED.includes(job.status) ? "closed" : "" },
    h("td", null, h("button", { type: "button", class: "job", onclick: () => app.showApplication(job.id) }, h("b", null, job.role || job.company || "Untitled application"), job.role && job.company && h("span", null, job.company))),
    h("td", null, statusSelect(app, job)),
    h("td", null, due ? h("span", { class: `due ${due.days < 0 ? "late" : due.days < 4 ? "soon" : ""}`, title: longDate(due.date) }, due.what, h("small", null, inWords(due.days))) : job.applied && h("span", { class: "due" }, "Sent", h("small", null, longDate(job.applied)))),
    h("td", null, doc(job.letter, "Letter"), doc(job.resume, "Resume")));
}

function statusSelect(app, job) {
  const select = h("select", { class: `stage ${job.status}`, "aria-label": "Status", onchange: () => store(app, job.id, { status: select.value }, true) },
    Object.entries(STATUS).map(([status, label]) => h("option", { value: status, selected: status === job.status }, label)));
  return select;
}

/** The list for a spreadsheet. A cell must not start like a formula. */
function asCsv(list) {
  const columns = ["company", "role", "status", "deadline", "applied", "next", "nextdate", "contact", "link", "letter", "resume", "notes"];
  const cell = (value) => `"${String(value || "").replace(/^(?=[=+\-@\t\r])/, "'").replaceAll('"', '""')}"`;
  return `\ufeff${[columns, ...list.map((job) => columns.map((name) => (name === "status" ? STATUS[job.status] : job[name])))].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------- a new one

const newPage = (app) => [h("section", { class: "home" }, h("h1", null, "New application"), startBlock(app))];

function startBlock(app) {
  const source = h("textarea", { rows: "6", "aria-label": "Job ad", placeholder: "Paste a link to the job ad, or its text" });
  const go = button("Read the ad", async () => {
    go.disabled = true;
    go.textContent = "Reading…";
    try {
      const { note } = await app.jobs.read(source.value);
      if (app.jobs.pasted) app.showApplication((await app.jobs.track(app.jobs.pasted, { resume: app.mainResume })).id);
      if (note) toast(note);
    } catch (problem) {
      toast(problem.message, { kind: "error" });
      go.disabled = false;
      go.textContent = "Read the ad";
    }
  }, { class: "primary" });
  return h("div", { class: "start" }, source, h("div", { class: "row" }, go,
    button("Fill it in by hand", async () => app.showApplication((await app.jobs.change(null, { resume: app.mainResume })).id), { class: "quiet" })));
}

// ---------------------------------------------------------------- one application

const waiting = new Map(); // id -> { changes, timer } of what was typed but not stored yet

/** Store a change a moment after the last one. With `redraw` it is stored at once and the page is drawn again. */
export function store(app, id, changes, redraw = false) {
  const now = waiting.get(id) || { changes: {} };
  Object.assign(now.changes, changes);
  clearTimeout(now.timer);
  waiting.set(id, now);
  const send = async () => {
    waiting.delete(id);
    try {
      await app.jobs.change(id, now.changes);
      if (redraw) app.render();
      else app.renderRail();
    } catch (problem) {
      waiting.set(id, { ...now, changes: { ...now.changes, ...waiting.get(id)?.changes } });
      toast(problem.message, { kind: "error" });
    }
    if (app.job === id) app.renderBar();
  };
  if (redraw) return send();
  now.timer = setTimeout(send, SAVE_PAUSE);
  app.renderBar();
  return null;
}

/** Whether changes to this application, or to any, are not stored yet. */
export const isStoring = (id) => (id ? waiting.has(id) : waiting.size > 0);
export const storeWaiting = (app) => Promise.all([...waiting].map(([id, { changes }]) => store(app, id, changes, true)));

function detailsPage(app, job) {
  const input = (name, label, more = {}) => {
    const el = h(more.rows ? "textarea" : "input", {
      type: more.rows ? null : "text", value: job[name], spellcheck: more.spellcheck ?? "false", dataset: { key: `job:${name}` }, ...more,
      oninput: () => store(app, job.id, { [name]: el.value }),
    });
    return h("label", { class: `labelled ${more.class || ""}` }, h("span", null, label), el);
  };
  const date = (name, label, what) => {
    const el = h("input", { type: "date", value: job[name], dataset: { key: `job:${name}` }, onchange: () => (el.validity.valid ? store(app, job.id, { [name]: el.value }, true) : null) });
    return h("div", { class: "with-tool" }, h("label", { class: "labelled" }, h("span", null, label), el),
      job[name] && what && iconButton("calendar", "Put it in your calendar", () => download(`${label}.ics`, asEvent(job[name], what()), "text/calendar")));
  };
  return [h("section", { class: "home application" },
    h("div", { class: "line" }, h("h1", null, nameOfJob(job)), statusSelect(app, job),
      iconButton("more", "More for this application", (event) => menu(event.currentTarget, [
        { label: "Delete", icon: "trash", danger: true, action: () => remove(app, job) },
      ]))),
    h("div", { class: "grid" }, input("role", "Position"), input("company", "Company"),
      h("div", { class: "with-tool" }, input("link", "Link to the ad", { type: "url" }), /^https?:/.test(job.link) && h("a", { class: "icon-button", href: job.link, target: "_blank", rel: "noreferrer", title: "Open it", "aria-label": "Open it" }, icon("external"))),
      input("contact", "Contact person", { placeholder: "Name, email, phone" })),
    h("div", { class: "grid dates" }, date("deadline", "Apply by", () => `Apply: ${nameOfJob(job)}`), date("applied", "Applied on"),
      input("next", "Next step", { placeholder: "Interview, follow up, …" }), date("nextdate", "On", () => `${job.next || "Next step"}: ${nameOfJob(job)}`)),
    documentsBlock(app, job),
    filesBlock(app, job),
    input("notes", "Notes", { rows: "4", spellcheck: "true" }),
    h("details", { class: "card" }, h("summary", null, icon("chevron"), h("h2", null, "The job ad")), input("ad", "Text of the ad", { rows: "14" }),
      h("div", { class: "grid" }, input("street", "Street address"), input("city", "Postcode and city"), input("industry", "What the company does"))),
    h("p", { class: "quiet log" }, job.log.map(([time, status]) => `${STATUS[status]} ${when(time)}`).join(" · ")))];
}

function documentsBlock(app, job) {
  const { files } = app;
  const pick = (name, label, list, otherwise) => {
    const known = list.some(({ path }) => path === job[name]);
    return h("select", { "aria-label": label, onchange: (event) => store(app, job.id, { [name]: event.target.value }, true) },
      h("option", { value: "" }, otherwise),
      job[name] && !known && h("option", { value: job[name], selected: true }, `${nameOf(job[name])} (deleted)`),
      list.map(({ path, company, role }) => h("option", { value: path, selected: path === job[name] }, [company || nameOf(path), role].filter(Boolean).join(", "))));
  };
  const ad = { ...job, text: job.ad };
  return h("section", { class: "documents" }, h("h2", null, "Documents"),
    h("div", { class: "document" }, icon("letter"), h("b", null, "Cover letter"),
      (job.letter || files.letters.length > 0) && pick("letter", "Cover letter", files.letters, "None yet"),
      app.exists(job.letter) ? button("Open", () => app.open(job.letter)) : button("Write one", () => app.startLetter(ad), { class: job.letter ? "" : "primary" })),
    h("div", { class: "document" }, icon("page"), h("b", null, "Resume"),
      pick("resume", "Resume", files.resumes, "None chosen"),
      app.exists(job.resume) && button("Open", () => app.open(job.resume)),
      job.ad && button("Compare with the ad", () => app.compareWith(job), { class: "quiet" }),
      !job.resume.startsWith("resumes/") && button("Make a version for this job…", () => app.newVersion(ad), { class: "quiet" })));
}

function filesBlock(app, job) {
  const some = app.exists(job.letter) || app.exists(job.resume);
  if (!some && !job.files.length) return null;
  return h("section", { class: "documents" }, h("h2", null, "Files to send"),
    job.files.length > 0 && h("ul", { class: "files" }, job.files.map((file) => h("li", null,
      h("a", { href: `/sent/${encodeURIComponent(job.id)}/${encodeURIComponent(file.name)}`, target: "_blank" }, icon("page"), file.name), h("small", null, `made ${when(file.when)}`)))),
    h("div", { class: "row" },
      some && button(job.files.length ? "Make them again…" : "Make the files…", () => app.exportFor(job), { class: job.files.length ? "" : "primary" }),
      job.files.length > 0 && button("Show in folder", () => app.reveal(`applications/${job.folder}/`), { class: "quiet" }),
      job.files.length > 0 && button("Write the email…", () => app.email(job), { class: "quiet" }),
      job.status === "preparing" && job.files.length > 0 && button("I have applied", () => store(app, job.id, { status: "applied" }, true), { class: "quiet" })));
}

async function remove(app, job) {
  const letter = app.exists(job.letter);
  const answer = await ask({
    title: `Delete “${nameOfJob(job)}”?`,
    body: `It is taken off this list.${letter ? " Its letter stays with your cover letters." : ""}${job.files.length ? " The files you made stay in their folder." : ""}`,
    actions: [{ label: "Delete", value: "delete" }],
  });
  if (!answer) return;
  try {
    const undo = await app.jobs.remove(job.id);
    app.showApplication(null);
    toast("Application deleted", { label: "Undo", action: async () => { await undo(); app.showApplication(job.id); } });
  } catch (problem) {
    toast(problem.message, { kind: "error" });
  }
}

/** A whole day as a calendar file. */
function asEvent(date, title) {
  const day = (offset) => new Date(Date.parse(`${date}T12:00Z`) + offset * 86400000).toISOString().slice(0, 10).replaceAll("-", "");
  const text = title.replace(/[\\;,]/g, "\\$&").replace(/\s+/g, " ");
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//resume-cover-letter-editor//EN", "BEGIN:VEVENT", `UID:${crypto.randomUUID()}`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${day(0)}`, `DTEND;VALUE=DATE:${day(1)}`, `SUMMARY:${text}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
}
