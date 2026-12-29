/* What the app does with files: saving, versions of the resume, copies, renaming, deleting. These are methods of `app`. */

import { ask, during, h, menu, toast, when } from "./ui.js";
import { Session } from "./session.js";
import { missingDetails } from "./letter.js";
import { exportDialog } from "./export.js";
import { jobOfLetter } from "./jobs.js";
import { plain } from "./rich.js";

const MAIN = "rs.tex"; // the resume that cannot be renamed or deleted
const NAME = "[\\p{L}\\p{N}_][\\p{L}\\p{N}_ .\\(\\)&,'+\\-]*"; // file names the server accepts

export const nameOf = (path) => path.split("/").at(-1).replace(/\.tex$/, "");
const encoded = encodeURIComponent;

/** Ask for a file name. Resolves to the name without its ending, or null. */
async function askName({ title, value, hint, action }) {
  const name = h("input", { type: "text", required: true, maxlength: 100, pattern: NAME, title: "Letters, digits, spaces and - _ . ( ) & , ' +", value, spellcheck: "false" });
  setTimeout(() => name.select());
  const answer = await ask({ title, body: h("label", { class: "labelled" }, h("span", null, "Name"), name, hint && h("small", null, hint)), actions: [{ label: action, value: "ok" }] });
  return answer && name.value.trim().replace(/\.tex$/, "").replace(/[ .]+$/, "");
}

export const fileActions = {
  /** Whether a document with this path is in the project. */
  exists(path) {
    return Boolean(path) && [...this.files.resumes, ...this.files.letters, ...this.files.templates].some((file) => file.path === path);
  },

  // -------------------------------------------------------------- saving

  /** Write the .tex file and its PDF. Resolves to the path, or to null when nothing was saved. */
  async save(options = {}, session = this.session) {
    if (!session || session.saving) return null;
    const inLetters = session.kind === "letter" && !(session.path && !session.path.startsWith("letters/"));
    const missing = inLetters && !options.anyway ? missingDetails(session) : [];
    if (missing.length) {
      const answer = await ask({
        title: "Some details are still empty",
        body: `${missing.join(", ")}: the letter would show a placeholder or a gap there.`,
        actions: [{ label: "Save anyway", value: "save" }],
      });
      if (!answer) return null;
    }
    session.saving = true;
    this.renderBar();
    const { now, rev } = session;
    try {
      const { anyway: _, path = session.path, ...rest } = options;
      const answer = await this.api("save", { path, rev: session.rev, disk: session.disk, doc: session.doc, ...rest });
      const isNew = answer.path !== session.path;
      const ignored = [...session.ignored, ...(this.files.ignored[session.path] || [])];
      session.saving = false;
      session.path = session.key = answer.path;
      session.disk = answer.disk;
      session.saved = { doc: now, rev };
      this.drafts.store(session);
      if (isNew && ignored.length) await this.api("ignore", { path: session.path, ids: ignored, on: true });
      if (answer.preview) {
        session.preview = answer.preview;
        session.previewed = now;
        session.problem = null;
        if (session === this.session && session.now === now) this.preview.show(answer.preview);
      }
      for (const [key, open] of this.sessions) if (open === session || key === answer.path) this.sessions.delete(key);
      this.sessions.set(answer.path, session);
      this.renderBar();
      if (answer.warning) toast(answer.warning, { kind: "error" });
      else toast(`Saved ${answer.saved[0]}${answer.saved[1] ? " and its PDF" : ""}`, { label: "Show in folder", action: () => this.reveal(answer.path) });
      await this.refreshFiles();
      if (isNew && session === this.session) history.replaceState(null, "", `#${session.path}`);
      if (isNew && inLetters) await this.trackLetter(session);
      if (isNew && session === this.session) this.render();
      else this.renderRail();
      this.side.update(0);
      this.renderBar();
      return answer.path;
    } catch (problem) {
      session.saving = false;
      this.renderBar();
      return this.saveFailed(problem, options, session);
    }
  },

  async saveFailed(problem, options, session) {
    if (problem.reason === "changed") {
      const answer = await ask({
        title: "This file was changed outside the editor",
        body: `“Keep mine” saves your version over ${session.path} and keeps the outside version in the Versions tab. “Load the file” drops your unsaved changes here.`,
        actions: [{ label: "Load the file", value: "load" }, { label: "Keep mine", value: "keep" }],
      });
      if (answer === "keep") return this.save({ ...options, anyway: true, force: true }, session);
      if (answer === "load") await this.reload(session);
    } else if (problem.reason === "latex") {
      const answer = await ask({
        title: "The PDF cannot be made",
        body: `${problem.message} Nothing was saved.`,
        actions: [{ label: "Save only the .tex file", value: "tex" }, ...(problem.item ? [{ label: "Show me", value: "show" }] : [])],
      });
      if (answer === "tex") return this.save({ ...options, anyway: true, tex_only: true }, session);
      if (answer === "show") {
        if (session !== this.session) this.show(session);
        this.pick(problem.item);
      }
    } else {
      toast(problem.message, { kind: "error" });
    }
    return null;
  },

  /** A letter was saved for the first time: put it with its application, or start one. */
  async trackLetter(session) {
    const facts = jobOfLetter(session.doc), same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
    try {
      let job = this.jobs.get(session.job) || this.jobs.list.find((one) => facts.company && same(one.company, facts.company) && same(one.role, facts.role));
      if (job?.letter && this.exists(job.letter)) return; // that application has its letter already
      if (job) job = await this.jobs.change(job.id, { letter: session.path });
      else {
        const ad = session.against === "pasted" ? this.jobs.pasted : null;
        job = await this.jobs.track({ ...ad, ...facts }, { letter: session.path, resume: this.mainResume });
      }
      session.against = undefined;
      toast(`It is with your applications now: ${job.company || job.role || "untitled"}`, { label: "Open", action: () => this.showApplication(job.id) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  async saveCopy() {
    const { session } = this;
    const name = await askName({ title: "Save a copy", value: `${nameOf(session.path)} copy`, action: "Save copy", hint: "You go on editing the copy. The original stays as it was last saved." });
    if (name) await this.save({ path: `${session.path.slice(0, session.path.lastIndexOf("/") + 1)}${name}.tex`, copy: true, anyway: true }, session);
  },

  /** Make another version of the resume that is open, for a job if `ad` is given. */
  async newVersion(ad) {
    if (this.session?.kind !== "resume") await this.open(this.exists(ad?.resume) ? ad.resume : this.mainResume);
    const { session } = this;
    if (session?.kind !== "resume") return;
    const name = await askName({
      title: ad ? "Make a version for this job" : "New version of the resume", value: ad ? [ad.company, ad.role].filter(Boolean).join(" - ").replace(/[^\p{L}\p{N}_ .()&,'+-]/gu, "").slice(0, 80) : "",
      action: "Make it", hint: `It starts as a copy of what you see here. ${session.path} stays as it was last saved.`,
    });
    if (!name) return;
    const path = await this.save({ path: `resumes/${name}.tex`, copy: true }, session);
    if (!path || !ad) return;
    try {
      const job = this.jobs.get(ad.id) ? await this.jobs.change(ad.id, { resume: path }) : await this.jobs.track(ad, { resume: path });
      session.against = undefined;
      this.jobs.use(session, job.id);
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
    this.side.show("match");
  },

  /** Turn the letter that is open into a template: what is about the company becomes something to fill in. */
  async makeTemplate() {
    const { session } = this;
    const name = await askName({ title: "Make a template from this letter", value: "", action: "Make it",
      hint: "Position, company and address become placeholders. Everything else stays, and this letter is not changed." });
    if (!name) return;
    const doc = structuredClone(session.doc);
    const said = { companyname: plain(doc.fields.companyname).trim(), jobtitle: plain(doc.fields.senderrole).trim() };
    // Where the text itself names the company or the position, it uses the detail from now on.
    const generalize = (nodes) => nodes.flatMap((node) => {
      if (typeof node !== "string") return [node.c ? { ...node, c: generalize(node.c) } : node];
      return Object.entries(said).filter(([, text]) => text.length > 2).reduce((parts, [detail, text]) => parts.flatMap((part) =>
        (typeof part !== "string" ? [part] : part.split(text).flatMap((piece, index) => (index ? [{ t: "var", name: detail }, piece] : [piece])))), [node]).filter((part) => part !== "");
    });
    for (const para of doc.paras) para.text = generalize(para.text);
    for (const field of ["senderrole", "companyname", "companyindustry", "recipientaddress", "recipientcity"]) if (field in doc.fields) doc.fields[field] = null;
    try {
      const { path } = await during("Making the template…", this.api("save", { path: `${name}.tex`, rev: session.rev, disk: "", doc, copy: true }));
      await this.refreshFiles();
      this.renderRail();
      toast(`The template “${nameOf(path)}” is ready`, { label: "Open", action: () => this.open(path) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  // -------------------------------------------------------------- the file on disk

  /** Read the file from disk again and forget what was changed here. */
  async reload(session) {
    await this.drafts.forget(session);
    const fresh = new Session(await this.api(`open?path=${encoded(session.path)}`));
    fresh.scroll = session === this.session ? this.scroller.scrollTop : session.scroll;
    this.sessions.set(session.path, fresh);
    if (session === this.session) this.show(fresh);
    else for (const view of Object.keys(this.last)) if (this.last[view] === session) this.last[view] = fresh;
  },

  /** The .tex files may also be edited by hand or by git; notice that when the user comes back to this window or document. */
  async checkDisk() {
    const { session } = this;
    if (!session?.path || session.saving) return;
    try {
      const { disk } = await this.api(`version?path=${encoded(session.path)}`);
      if (session.saving || !disk || disk === session.disk || session.noticed === disk) return;
      session.noticed = disk;
      if (session.dirty) toast(`${session.path} was changed outside the editor.`, { label: "Load it", action: () => this.reload(session) });
      else {
        await this.reload(session);
        toast(`${session.path} was changed outside the editor, so it was loaded again.`);
      }
    } catch {
      // The next save or preview reports it when the editor is not reachable.
    }
  },

  reveal(path) {
    this.api("reveal", { path }).catch((problem) => toast(problem.message, { kind: "error" }));
  },

  // -------------------------------------------------------------- renaming and deleting

  async rename(path) {
    const name = await askName({ title: `Rename ${nameOf(path)}`, value: nameOf(path), action: "Rename", hint: "Its PDF and its earlier versions go with it." });
    if (!name || name === nameOf(path)) return;
    const session = this.sessions.get(path);
    try {
      const { path: now } = await this.api("rename", { path, name });
      if (session) {
        this.sessions.delete(path);
        this.sessions.set(now, session);
        session.path = session.key = now;
        session.listed = null;
        this.drafts.store(session);
        if (session === this.session) history.replaceState(null, "", `#${now}`);
      }
      await Promise.all([this.refreshFiles(), this.jobs.load()]);
      this.render();
      this.side.update(0);
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  /** Move a letter, a template or a version of the resume to the trash. */
  async remove(path) {
    const what = path.startsWith("letters/") ? "Letter" : path.startsWith("resumes/") ? "Version" : "Template";
    if (what === "Template" && !(await ask({ title: `Delete the template ${nameOf(path)}?`, body: "Letters made from it stay. You can bring it back from the list of deleted documents.", actions: [{ label: "Delete", value: "delete" }] }))) return;
    try {
      const { token } = await this.api("delete", { path });
      const session = this.sessions.get(path);
      this.sessions.delete(path);
      if (session) this.drafts.forget(session);
      for (const view of Object.keys(this.last)) if (this.last[view] === session) this.last[view] = null;
      await this.refreshFiles();
      if (!session || session !== this.session) this.render();
      else if (session.kind === "letter") this.home();
      else await this.open(this.mainResume);
      toast(`${what} deleted`, { label: "Undo", action: () => this.restore(token, session) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  /** Bring back a deleted document. `session` still has its unsaved changes when it was deleted a moment ago. */
  async restore(token, session) {
    try {
      const { path } = await this.api("restore", { token });
      if (session) {
        this.sessions.set(path, session);
        this.drafts.store(session);
      }
      await this.refreshFiles();
      this.render();
      toast(`${nameOf(path)} is back`, { label: "Open", action: () => this.open(path) });
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
  },

  /** Throw away a letter that was never saved. */
  discard(session) {
    this.sessions.delete(session.key);
    this.drafts.forget(session);
    if (session === this.session) this.home();
    else this.renderRail();
    toast("Letter thrown away", {
      label: "Undo",
      action: () => {
        this.sessions.set(session.key, session);
        this.drafts.store(session);
        this.show(session);
      },
    });
  },

  // -------------------------------------------------------------- menus

  fileMenu(anchor) {
    const { session, files } = this;
    const { path } = session;
    const resume = session.kind === "resume", letter = path?.startsWith("letters/");
    const deleted = files.trash.filter(({ kind }) => kind === "resumes");
    menu(anchor, [
      ...(resume && files.resumes.length > 1 ? [...files.resumes.map((file) => ({ label: file.path, icon: file.path === path ? "check" : null, action: () => file.path !== path && this.open(file.path) })), null] : []),
      { label: "Export…", icon: "external", action: () => exportDialog(this) },
      resume ? { label: "New version…", icon: "plus", action: () => this.newVersion() } : { label: "Save a copy…", icon: "copy", disabled: !path, action: () => this.saveCopy() },
      !resume && { label: "Make a template from it…", icon: "page", action: () => this.makeTemplate() },
      { label: "Show in folder", icon: "folder", disabled: !path, action: () => this.reveal(path) },
      { label: "Load the last saved version", icon: "undo", disabled: !path || !session.dirty, action: () => this.reload(session) },
      null,
      path && path !== MAIN && { label: "Rename…", action: () => this.rename(path) },
      path && path !== MAIN && { label: `Delete this ${resume ? "version" : letter ? "letter" : "template"}`, icon: "trash", danger: true, action: () => this.remove(path) },
      !path && { label: "Throw this letter away", icon: "trash", danger: true, action: () => this.discard(session) },
      resume && deleted.length > 0 && { label: "Bring back a deleted version…", icon: "undo", action: () => menu(anchor, deleted.map(({ token, name, when: time }) => ({ label: name, hint: when(time), action: () => this.restore(token) }))) },
    ].filter((item, index, list) => item !== false && item !== undefined && !(item === null && !list.slice(index + 1).some(Boolean))));
  },
};
