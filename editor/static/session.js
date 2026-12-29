/* An open document: its content, undo history and whether it is saved. */

const TYPING_PAUSE = 1000; // milliseconds; quicker changes to one field are undone together
const MAX_HISTORY = 200;

export class Session {
  /** `file` is what /api/open answers. A new letter has no path until it is saved; `key` names it until then. */
  constructor(file, path = file.path, key = path) {
    this.path = path;
    this.key = key;
    this.rev = file.rev; // the version the doc was read from; the server writes changes relative to it
    this.disk = path ? file.disk : ""; // the version now on disk, to notice changes made outside the editor
    this.kind = file.kind;
    this.doc = file.doc;
    this.now = JSON.stringify(file.doc);
    this.saved = path ? { doc: this.now, rev: this.rev } : null;
    this.past = [];
    this.future = [];
    this.expanded = new Set(); // ids of the entries that are unfolded
    this.ignored = new Set(); // ids of the findings in the Check tab that the user does not want to see
    this.scroll = 0;
    this.preview = null;
    this.count = 0;
  }

  get dirty() {
    return this.now !== this.saved?.doc || this.rev !== this.saved.rev;
  }

  /** Whether closing the window would lose work. A new letter nobody typed in yet does not count. */
  get unsaved() {
    return this.path ? this.dirty : this.past.length > 0;
  }

  /** An id for something new. Ids from the file start with n or p. */
  newId() {
    this.count += 1;
    return `x${this.count}`;
  }

  /**
   * Record that the doc was changed. `before` and `after` are the fields to return to when this is undone or redone;
   * typing in one field (`typed`) makes a single undo step. Returns false when nothing is different.
   */
  commit({ typed, before = typed, after = typed, rev = this.rev } = {}) {
    const next = JSON.stringify(this.doc);
    if (next === this.now && rev === this.rev) return false;
    const goingOn = typed && typed === this.lastTyped && Date.now() - this.lastTime < TYPING_PAUSE;
    if (!goingOn) this.past.push({ doc: this.now, rev: this.rev, before, after });
    if (this.past.length > MAX_HISTORY) this.past.shift();
    this.now = next;
    this.rev = rev;
    this.future = [];
    this.lastTyped = typed;
    this.lastTime = Date.now();
    return true;
  }

  /** Go on with other content, which was read from the version `rev`. This can be undone. */
  replace(doc, rev) {
    this.doc = structuredClone(doc);
    const used = [...JSON.stringify(doc).matchAll(/"id":"x(\d+)"/g)].map((m) => Number(m[1]));
    this.count = Math.max(this.count, ...used);
    return this.commit({ rev });
  }

  /** Go one step back or forward. Returns { focus }, the field to go to, or null when there is no such step. */
  travel(from, to) {
    const step = from.pop();
    if (!step) return null;
    to.push({ ...step, doc: this.now, rev: this.rev });
    this.now = step.doc;
    this.rev = step.rev;
    this.doc = JSON.parse(step.doc);
    this.lastTyped = null;
    return { focus: from === this.past ? step.before : step.after };
  }

  undo() {
    return this.travel(this.past, this.future);
  }

  redo() {
    return this.travel(this.future, this.past);
  }
}
