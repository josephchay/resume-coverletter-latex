/* The editor: opens documents, keeps form and preview in step, saves. */

import { button, closePopover, h, icon, iconButton, sortable, toast, when } from "./ui.js";
import { refreshFit } from "./design.js";
import { cursor, hooks, insertDetail, placeCursor, refreshDetails, toolbar } from "./rich.js";
import { Session } from "./session.js";
import { Preview } from "./preview.js";
import { Side, divider } from "./side.js";
import { Find } from "./find.js";
import { checkTool } from "./check-panel.js";
import { matchTool } from "./match-panel.js";
import { versionsTool } from "./versions-panel.js";
import { Drafts } from "./drafts.js";
import { Jobs, nameOfJob, suggestionsFrom } from "./jobs.js";
import { fileActions } from "./files.js";
import { emailDialog, exportDialog, exportFor } from "./export.js";
import { applicationsPage, applicationsRail, isStoring, storeWaiting } from "./applications.js";
import { setTheme, showShortcuts, windowMenu } from "./window.js";
import { resumeForm, resumeRail, revealInResume } from "./resume.js";
import { fillFrom, letterDetail, letterForm, letterRail, lettersHome, missingDetails, prepareLetter, revealInLetter } from "./letter.js";

const PAUSE = 450; // milliseconds without typing before the preview is made again
const SOON = 60; // milliseconds: after a click there is nothing to wait for

const app = {
  files: { resumes: [], letters: [], templates: [], images: [], attachments: [], trash: [], ignored: {} },
  sessions: new Map(), // path (or a made-up name for new letters) -> Session
  session: null,
  last: {}, // the session that was open last in each view
  view: "resume", // or "letters", "applications"
  job: null, // the application that is open: its id, "new", or null for the list
  showHidden: localStorage.getItem("showHidden") !== "no",

  /** The part of the window that scrolls the form. */
  get scroller() {
    return ui.scroller;
  },

  get mainResume() {
    return this.files.resumes[0]?.path || "";
  },

  // -------------------------------------------------------------- talking to the server

  async api(name, data) {
    let response;
    try {
      const file = data instanceof Blob, body = file ? data : JSON.stringify(data);
      // A small request still arrives when the window is closed right after it. Browsers cannot do that with files.
      response = await fetch(`/api/${name}`, data === undefined ? {} : { method: "POST", body, keepalive: !file && body.length < 60000 });
    } catch {
      throw Object.assign(new Error("The editor is not running any more. Start it again with “py editor”; your changes stay here."), { status: 0 });
    }
    const answer = await response.json();
    if (!response.ok) throw Object.assign(new Error(answer.error), answer, { status: response.status });
    return answer;
  },

  async refreshFiles() {
    this.files = await this.api("files");
    this.preview.draws = this.files.draws;
  },

  // -------------------------------------------------------------- opening documents

  async open(path) {
    try {
      let session = this.sessions.get(path), draft = null;
      if (!session) {
        const file = await this.api(`open?path=${encodeURIComponent(path)}`);
        session = new Session(file);
        draft = file.draft && this.drafts.recover(session, file.draft) ? file.draft : null;
        this.sessions.set(path, session);
      }
      this.show(session);
      if (draft) toast(`Changes from ${when(draft.when)} that you had not saved are back`, { label: "Discard them", action: () => this.reload(session) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  /** Letters that were never saved are kept too. Bring them back into the list. */
  async openDrafts() {
    const { drafts } = await this.api("drafts");
    const back = drafts.map((file) => {
      const session = new Session(file, null, file.draft.key);
      this.drafts.recover(session, file.draft);
      this.sessions.set(session.key, session);
      return session;
    });
    if (back.length) {
      toast(back.length === 1 ? "A letter you had not saved is back" : `${back.length} letters you had not saved are back`,
        { label: "Show it", action: () => this.show(back.at(-1)) });
    }
  },

  /** Bring an open document to the front. */
  show(session) {
    this.leave();
    this.session = session;
    this.view = session.kind === "letter" ? "letters" : "resume";
    this.last[this.view] = session;
    this.address(session.path || "letters");
    this.render();
    if (session.preview) this.preview.show(session.preview);
    else this.preview.clear();
    this.side.draw();
    this.side.update(0);
    if (session.problem || !session.preview || session.previewed !== session.now) this.refreshPreview(0);
    this.checkDisk();
  },

  /** Put what is open into the address, so that the browser's Back button leads to what was open before. */
  address(to) {
    const now = decodeURIComponent(location.hash.slice(1));
    if (to !== now) history[now && !this.following ? "pushState" : "replaceState"](null, "", `#${to}`);
  },

  /** Open what the address says. */
  async follow() {
    const wanted = decodeURIComponent(location.hash.slice(1)), { files, last } = this;
    this.following = true;
    if ([...files.resumes, ...files.letters, ...files.templates].some(({ path }) => path === wanted)) await this.open(wanted);
    else if (wanted.startsWith("applications")) this.showApplication(wanted.split("/")[1] || null);
    else if (wanted === "letters" && last.letters && !last.letters.path) this.show(last.letters); // one that is not saved yet
    else if (wanted !== "letters" && this.mainResume) await this.open(this.mainResume);
    if (!this.session && this.view !== "applications" || (wanted === "letters" && this.session?.path)) this.home();
    this.following = false;
  },

  leave() {
    if (this.session) this.session.scroll = ui.scroller.scrollTop;
    this.drawer(false);
  },

  switchTo(view) {
    if (view === "applications") this.showApplication(this.view === view ? null : this.job);
    else if (view === this.view) return;
    else if (this.last[view]) this.show(this.last[view]);
    else if (view === "letters") this.home();
    else if (this.files.resumes.length) this.open(this.mainResume);
    else toast("There is no resume (.tex file) in the project folder.");
  },

  /** The start page of the cover letters. `ad` is the job that the next letter is for. */
  home(ad = null) {
    this.leave();
    this.session = null;
    this.view = "letters";
    this.last.letters = null;
    this.letterFor = ad;
    this.address("letters");
    this.render();
    ui.scroller.scrollTop = 0;
  },

  /** Start a letter from a template, or from another letter. It becomes a file when it is saved. */
  async newLetter(path) {
    const ad = this.letterFor;
    try {
      const file = await this.api(`open?path=${encodeURIComponent(path)}`);
      const session = new Session({ ...file, doc: prepareLetter(file.doc) }, null, `new letter ${Date.now()}`);
      session.ignored = new Set(this.files.ignored[path]); // it starts with the same text
      this.sessions.set(session.key, session);
      if (ad) {
        session.job = this.jobs.get(ad.id)?.id;
        session.against = ad.id;
        this.letterFor = null;
      }
      this.show(session);
      if (ad) fillFrom(this, suggestionsFrom(ad));
      ui.form.querySelector("textarea, .rich")?.focus();
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  // -------------------------------------------------------------- applications

  /** Show an application, the list of all of them (null), or the form for a new one ("new"). */
  showApplication(id) {
    this.leave();
    this.session = null;
    this.view = "applications";
    this.job = id === "new" || this.jobs.get(id) ? id : null;
    this.address(this.job ? `applications/${this.job}` : "applications");
    this.render();
    ui.scroller.scrollTop = 0;
  },

  /** Another window may have changed the list of applications. */
  async refreshJobs() {
    const before = JSON.stringify(this.jobs.list);
    try {
      if (isStoring()) return;
      await this.jobs.load();
      if (this.view === "applications" && !isStoring() && JSON.stringify(this.jobs.list) !== before) this.render();
    } catch {
      // The next change reports it when the editor is not reachable.
    }
  },

  /** Write a cover letter for a job: choose a template first. */
  startLetter(ad) {
    this.home(ad);
  },

  /** Keep track of the application that an ad is for. */
  async track(ad) {
    try {
      const { session } = this;
      const job = await this.jobs.track(ad, { resume: this.mainResume, ...(session?.kind === "letter" ? { letter: session.path || "" } : session && { resume: session.path }) });
      if (session) this.jobs.use(session, job.id);
      if (session && !session.path) session.job = job.id;
      this.side.draw();
      toast(`${nameOfJob(job)} is with your applications now`, { label: "Open", action: () => this.showApplication(job.id) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  /** Open the resume of an application next to what its ad asks for. */
  async compareWith(job) {
    await this.open(this.exists(job.resume) ? job.resume : this.mainResume);
    if (!this.session) return;
    this.jobs.use(this.session, job.id);
    this.side.show("match");
  },

  /** Have a resume at hand while something else is open: the one with this path, or the main one. */
  async loadResume(path) {
    const wanted = this.exists(path) ? path : this.mainResume;
    if (!wanted) return;
    const open = this.sessions.get(wanted);
    if (open) this.resumeDoc = { path: wanted, doc: open.doc };
    else if (this.resumeDoc?.path !== wanted) this.resumeDoc = { path: wanted, doc: (await this.api(`open?path=${encodeURIComponent(wanted)}`)).doc };
  },

  exportFor(job) {
    return exportFor(this, job);
  },

  email(job) {
    return emailDialog(this, job);
  },

  // -------------------------------------------------------------- drawing

  render() {
    closePopover();
    const { session } = this;
    const scroll = ui.scroller.scrollTop;
    const page = session ? { letter: letterForm, resume: resumeForm }[session.kind] : { letters: lettersHome, applications: applicationsPage }[this.view];
    const typing = session === ui.drawn && placeOf(document.activeElement);
    ui.form.replaceChildren(...[page(this)].flat(Infinity).filter(Boolean));
    if (typing) goTo(fieldOf(typing.key), typing);
    ui.scroller.scrollTop = session && session !== ui.drawn ? session.scroll : scroll;
    ui.drawn = session;
    ui.root.classList.toggle("no-document", !session);
    ui.root.classList.toggle("hide-hidden", !this.showHidden);
    ui.hidden.setAttribute("aria-pressed", String(this.showHidden));
    ui.insert.hidden = !(session?.kind === "letter" && "companyname" in session.doc.fields);
    this.find.refresh();
    this.renderBar();
    this.renderRail();
  },

  renderRail() {
    const rail = { letters: letterRail, applications: applicationsRail, resume: this.session && resumeRail }[this.view];
    ui.rail.replaceChildren(...(rail ? rail(this).filter(Boolean) : []));
    this.markSection();
  },

  renderBar() {
    const { session } = this;
    for (const [view, tab] of Object.entries(ui.tabs)) tab.setAttribute("aria-selected", String(view === this.view));
    ui.file.hidden = ui.actions.hidden = !session;
    ui.storing.hidden = !(this.view === "applications" && this.jobs.get(this.job));
    if (!session) {
      ui.storing.textContent = isStoring(this.job) ? "Saving…" : "Everything is saved";
      document.title = this.view === "letters" ? "Cover letters" : "Applications";
      return;
    }
    ui.name.textContent = session.path || "New letter";
    ui.state.textContent = session.saving ? "Saving…" : !session.path ? "Not saved yet" : session.dirty ? "Unsaved changes" : "Saved";
    ui.state.className = `state ${session.dirty ? "dirty" : ""}`;
    ui.undo.disabled = !session.past.length;
    ui.redo.disabled = !session.future.length;
    ui.save.disabled = Boolean(session.saving);
    document.title = `${session.dirty ? "• " : ""}${session.path || "New letter"}`;
  },

  // -------------------------------------------------------------- changing the document

  /** Change the document's structure, then draw the form again. `focus` is the key of the field to go to. */
  edit(change, focus) {
    const { session } = this;
    session.scroll = ui.scroller.scrollTop;
    const before = document.activeElement.closest(".rich, [data-key]")?.dataset.key;
    change();
    if (!session.commit({ before, after: focus?.key || focus })) return;
    this.undoBox?.remove();
    this.render();
    if (focus) this.focus(focus);
    this.changed(SOON);
  },

  /** A field was changed while typing: the form already shows it. */
  typed(key) {
    if (!this.session.commit({ typed: key })) return;
    this.undoBox?.remove();
    if (key.startsWith("field:")) {
      refreshDetails(ui.form);
      this.markMissing();
    }
    if (key.endsWith(".title") || key.startsWith("field:")) this.renderRail();
    this.changed();
  },

  /** Go on with other content for the open document, such as an earlier version. */
  replace(doc, rev) {
    if (!this.session.replace(doc, rev)) return false;
    this.undoBox?.remove();
    this.render();
    this.changed(SOON);
    return true;
  },

  /** Tell everything that depends on the document. `pause` is how long the tabs on the right wait, in case more is typed. */
  changed(pause) {
    this.drafts.changed(this.session);
    this.renderBar();
    this.refreshPreview();
    this.find.refresh();
    this.side.update(pause);
  },

  markMissing() {
    const missing = missingDetails(this.session);
    for (const el of ui.form.querySelectorAll("[data-detail]")) {
      const label = el.querySelector("span");
      const on = missing.includes(label.firstChild.data);
      el.classList.toggle("missing", on);
      label.querySelector("em")?.remove();
      if (on) label.append(h("em", null, "still empty"));
    }
  },

  travel(direction) {
    if (!this.session) return;
    const step = this.session[direction]();
    if (!step) return;
    this.undoBox?.remove();
    this.render();
    if (step.focus) this.focus(step.focus);
    this.changed(SOON);
  },

  /** Say what was just changed, and offer to undo it. The offer ends with the next change. */
  undoToast(message) {
    this.undoBox = toast(message, { label: "Undo", action: () => this.travel("undo") });
  },

  /** Find a field with `look`. When it is not on screen, whatever contains the item `id` is unfolded first. */
  reach(id, look) {
    ui.root.classList.remove("show-side");
    const field = look();
    if (field?.checkVisibility()) return field;
    (this.session.kind === "letter" ? revealInLetter : revealInResume)(this, id);
    this.render();
    return look();
  },

  /** Put the cursor in the field with this key. With { key, at } it goes to a place in it, with { key, at, to } that text is selected. */
  focus(target) {
    const { key, at, to } = typeof target === "string" ? { key: target } : target;
    const el = this.reach(key, () => fieldOf(key));
    if (!el) return;
    goTo(el, { at, to });
    el.scrollIntoView({ block: "nearest" });
  },

  /** Something was clicked in the preview, or an error points at it. */
  pick(id) {
    const el = this.reach(id, () => {
      const title = fieldOf(`${id}.title`), subtitle = fieldOf(`${id}.subtitle`);
      return fieldOf(id) || fieldOf(`${id}.text`) || (subtitle && !title.textContent ? subtitle : title)
        || ui.form.querySelector(`[data-item="${CSS.escape(id)}"] .rich`);
    });
    if (!el) return;
    ui.picked = true;
    this.focus(el.dataset.key);
    ui.picked = false;
    const at = el.getBoundingClientRect(), pane = ui.scroller.getBoundingClientRect();
    if (at.top < pane.top + 60 || at.bottom > pane.top + pane.height * 0.75) el.scrollIntoView({ block: "center" });
  },

  scrollTo(id) {
    this.drawer(false);
    const block = document.getElementById(`s-${id}`);
    if (block?.tagName === "DETAILS") block.open = true;
    block?.scrollIntoView({ block: "start" });
    this.preview.focus(id === "person" ? "name" : `${id}.title`);
  },

  /** Show in the outline which section is on screen. */
  markSection() {
    if (this.view !== "resume") return;
    const top = ui.scroller.getBoundingClientRect().top + 90;
    const blocks = [...ui.form.querySelectorAll("[id^=s-]")].filter((el) => el.checkVisibility());
    const editing = blocks.find((el) => el.contains(document.activeElement));
    const shown = editing && editing.getBoundingClientRect().bottom > top && editing.getBoundingClientRect().top < innerHeight;
    const atEnd = ui.scroller.scrollTop > 0 && ui.scroller.scrollTop + ui.scroller.clientHeight >= ui.scroller.scrollHeight - 2;
    const now = shown ? editing : atEnd ? blocks.at(-1) : blocks.findLast((el) => el.getBoundingClientRect().top <= top) || blocks[0];
    for (const link of ui.rail.querySelectorAll("[data-to]")) {
      const current = `s-${link.dataset.to}` === now?.id;
      if (current && !link.hasAttribute("aria-current")) link.scrollIntoView({ block: "nearest" });
      link.toggleAttribute("aria-current", current);
    }
  },

  drawer(open) {
    ui.root.classList.toggle("show-rail", open);
  },

  /** In a narrow window, form and preview take turns. */
  showSide() {
    ui.root.classList.add("show-side");
  },

  /** Open the PDF as it is now, to look at or to print. */
  openPdf() {
    if (this.preview.result) window.open(this.preview.pdfUrl(), "_blank");
  },

  // -------------------------------------------------------------- preview

  refreshPreview(pause = PAUSE) {
    clearTimeout(this.timer);
    this.preview.busy(true);
    this.timer = setTimeout(() => this.makePreview(), pause);
  },

  async makePreview() {
    const { session } = this;
    if (!session) return;
    if (this.making) {
      this.waiting = true;
      return;
    }
    this.making = true;
    const { now } = session;
    let problem = null;
    try {
      session.preview = await this.api("preview", { path: session.path || "new letter", rev: session.rev, doc: session.doc });
    } catch (error) {
      if (error.superseded) { // another window has the same document open and was quicker
        this.making = false;
        return void (session === this.session && this.refreshPreview());
      }
      problem = error;
    }
    this.making = false;
    session.previewed = now;
    session.problem = problem;
    if (this.waiting) {
      this.waiting = false;
      this.makePreview();
    } else if (session === this.session) {
      if (problem) this.preview.fail(problem);
      else this.preview.show(session.preview);
      refreshFit(this, ui.form);
    }
  },

  /** Show the PDF of something else in the preview for a while: { path, rev, doc }. */
  async peek({ path, rev, doc }, label) {
    const { session } = this;
    this.side.show("preview");
    this.preview.busy(true);
    try {
      const result = await this.api("preview", { path, rev, doc, aside: " earlier" });
      if (session === this.session) this.preview.peek(result, label, () => (session.preview ? this.preview.show(session.preview) : this.refreshPreview(0)));
    } catch (problem) {
      this.preview.busy(false);
      if (!problem.superseded) toast(problem.message, { kind: "error" });
    }
  },

};

Object.assign(app, fileActions);
app.drafts = new Drafts((name, data) => app.api(name, data));
app.jobs = new Jobs((name, data) => app.api(name, data));

// ---------------------------------------------------------------- the window

const ui = {};

const fieldOf = (key) => ui.form.querySelector(`[data-key="${CSS.escape(key)}"]`);

/** Which field of the form the cursor is in, and where: { key, at, to }, or null. */
function placeOf(el) {
  if (!el?.dataset.key || !ui.form.contains(el)) return null;
  const { start, end } = (el.classList.contains("rich") && cursor(el)) || { start: el.selectionStart, end: el.selectionEnd };
  return { key: el.dataset.key, at: start ?? undefined, to: end ?? undefined };
}

/** Put the cursor in a field, at the place `at` or at its end. Up to `to`, the text is selected. */
function goTo(el, { at, to }) {
  if (el?.classList.contains("rich")) return placeCursor(el, at, to);
  el?.focus({ preventScroll: true });
  if (at != null && el?.setSelectionRange) el.setSelectionRange(at, to ?? at);
  return undefined;
}

function build() {
  const tab = (view, label) => h("button", { type: "button", role: "tab", onclick: () => app.switchTo(view) }, label);
  ui.tabs = { resume: tab("resume", "Resume"), letters: tab("letters", "Cover letters"), applications: tab("applications", "Applications") };
  ui.storing = h("span", { class: "state", role: "status", hidden: true });
  ui.name = h("span", { class: "name" });
  ui.state = h("span", { class: "state", role: "status" });
  ui.file = h("div", { class: "file" },
    h("button", { type: "button", title: "File", "aria-haspopup": "menu", onclick: (event) => app.fileMenu(event.currentTarget) }, ui.name, icon("chevron")), ui.state);
  ui.undo = iconButton("undo", "Undo (Ctrl+Z)", () => app.travel("undo"));
  ui.redo = iconButton("redo", "Redo (Ctrl+Y)", () => app.travel("redo"));
  ui.export = button("Export", () => exportDialog(app), { class: "quiet export-button", title: "As PDF, Word document or plain text (Ctrl+E)" });
  ui.save = button("Save", () => app.save(), { class: "primary", title: "Write the .tex file and its PDF (Ctrl+S)" });
  const pane = (name, label) => h("button", { type: "button", onclick: () => ui.root.classList.toggle("show-side", name === "side") }, label);
  ui.actions = h("div", { class: "actions" }, h("div", { class: "panes" }, pane("form", "Edit"), pane("side", "Preview")), ui.undo, ui.redo, ui.export, ui.save);

  const insert = (name, label) => h("button", { type: "button", class: "tool wide", title: `Insert: ${label}`, onclick: () => insertDetail(name) }, icon("plus"), label);
  ui.insert = h("span", { class: "insert" }, insert("jobtitle", "Position"), insert("companyname", "Company"));
  ui.hidden = h("button", {
    type: "button", class: "tool wide", title: "Show or fold away everything that is hidden from the PDF",
    onclick: () => {
      app.showHidden = !app.showHidden;
      localStorage.setItem("showHidden", app.showHidden ? "yes" : "no");
      app.render();
    },
  }, icon("eye-off"), "Hidden items");
  ui.rail = h("nav", { id: "rail", "aria-label": "Outline" });
  ui.form = h("div", { class: "form-body" });
  ui.scroller = h("div", { class: "scroller" }, ui.form);
  const outline = iconButton("list", "Outline", () => app.drawer(!ui.root.classList.contains("show-rail")), { class: "outline-button" });
  app.find = new Find(app);
  app.preview = new Preview({
    onpick: (id) => app.pick(id),
    onfix: (id) => app.pick(id),
    pdfUrl: (build) => `/pdf/${build}/${encodeURIComponent((app.session.path || "cover-letter").split("/").at(-1).replace(/\.tex$/, ""))}.pdf`,
  });
  app.side = new Side(app, app.preview, { check: checkTool, match: matchTool, versions: versionsTool });
  ui.root = h("div", { id: "app" },
    h("header", { class: "bar" }, h("div", { class: "tabs", role: "tablist" }, Object.values(ui.tabs)), ui.file, h("span", { class: "spacer" }), ui.storing, ui.actions,
      iconButton("more", "More", (event) => windowMenu(app, event.currentTarget), { "aria-haspopup": "menu" })),
    ui.rail,
    h("main", { id: "editor" },
      h("div", { class: "pane-bar" }, outline, toolbar(ui.insert), h("span", { class: "spacer" }),
        iconButton("search", "Find and replace (Ctrl+F)", () => (app.find.open ? app.find.close() : app.find.show())), ui.hidden),
      app.find.bar, ui.scroller),
    app.side.root);
  app.side.root.before(divider(ui.root));
  document.body.prepend(ui.root);
  document.body.append(h("datalist", { id: "gaps" }, ["0.2cm", "0.4cm", "0.8cm"].map((value) => h("option", { value }))));
}

function connect() {
  hooks.detail = (name) => letterDetail(app, name);
  hooks.openDetail = (name) => app.focus(`field:${name === "jobtitle" ? "senderrole" : name}`);
  hooks.undo = () => app.travel("undo");
  hooks.redo = () => app.travel("redo");

  sortable(ui.root, ui.scroller, (node, from, to, index) => app.edit(() => {
    from.splice(from.indexOf(node), 1);
    to.splice(index, 0, node);
  }));
  ui.form.addEventListener("focusin", (event) => {
    const key = event.target.closest("[data-key]")?.dataset.key;
    if (key) app.preview.focus(key, !ui.picked);
    app.markSection();
  });
  let frame = 0;
  ui.scroller.addEventListener("scroll", () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => app.markSection());
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest("#rail, .outline-button, .popover")) app.drawer(false);
  });
  document.addEventListener("keydown", shortcut);
  window.addEventListener("focus", () => {
    app.checkDisk();
    app.refreshJobs();
  });
  window.addEventListener("beforeunload", (event) => {
    app.drafts.storeAll();
    storeWaiting(app);
    if ([...app.sessions.values()].some((session) => session.unsaved)) event.preventDefault();
  });
}

/** Keys that work everywhere. The ones for lists of bullets are in form.js, the ones for text in rich.js; window.js lists all of them. */
function shortcut(event) {
  const key = event.key.toLowerCase();
  const command = (event.ctrlKey || event.metaKey) && !event.altKey;
  const { session } = app;
  if (key === "escape") {
    app.drawer(false);
    if (event.target.closest("#editor")) app.find.close(false);
    return;
  }
  const inDialog = document.querySelector("dialog[open]");
  const action = {
    "f1": () => showShortcuts(),
    ...(command && { "/": () => showShortcuts(), "s": () => app.save() }),
    ...(session && { "f3": () => (app.find.open ? app.find.go(event.shiftKey ? -1 : 1) : app.find.show()) }),
    ...(session && command && { "f": () => app.find.show(), "h": () => app.find.show(true), "p": () => app.openPdf(), "e": () => exportDialog(app) }),
    // Small forms such as the find bar undo their own typing.
    ...(command && !event.target.closest(".popover, .fill, .find, .panel input, .panel textarea") && {
      "z": () => app.travel(event.shiftKey ? "redo" : "undo"), "y": () => app.travel("redo"),
    }),
  }[key];
  if (!action) return;
  event.preventDefault();
  if (!inDialog) action();
}

async function start() {
  setTheme();
  build();
  connect();
  try {
    await Promise.all([app.refreshFiles(), app.jobs.load()]);
    await app.openDrafts();
  } catch (problem) {
    toast(problem.message, { kind: "error" });
    return;
  }
  await app.follow();
  window.addEventListener("hashchange", () => app.follow());
}

start();
