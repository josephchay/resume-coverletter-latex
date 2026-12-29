/* Unsaved work is kept on disk while it is being edited, so that a closed window or a computer that stops loses nothing. */

const PAUSE = 800; // milliseconds after the last change

export class Drafts {
  constructor(api) {
    this.api = api;
    this.waiting = new Map(); // session -> timer
    this.queue = Promise.resolve();
  }

  /** The session was changed, saved, or put back to what is saved. */
  changed(session) {
    clearTimeout(this.waiting.get(session));
    this.waiting.set(session, setTimeout(() => this.store(session), PAUSE));
  }

  /** Keep the session's unsaved content, or forget it when there is nothing unsaved. */
  store(session) {
    clearTimeout(this.waiting.get(session));
    this.waiting.delete(session);
    const { rev, disk, doc, path, key, source = "" } = session;
    const draft = session.unsaved ? { path, rev, disk, doc, source } : null;
    // One after another, so that an older state never replaces a newer one.
    this.queue = this.queue.then(async () => {
      if (session.kept && session.kept !== (draft && key)) await this.api("draft", { key: session.kept, draft: null });
      if (draft) await this.api("draft", { key, draft });
      session.kept = draft && key;
    }).catch(() => {}); // the preview already tells when the editor cannot be reached
    return this.queue;
  }

  /** The window is about to close. */
  storeAll() {
    for (const session of [...this.waiting.keys()]) this.store(session);
  }

  /** Put unsaved content from an earlier time into a session. Returns false when it is no different. */
  recover(session, draft) {
    session.kept = draft.key;
    session.source = draft.source;
    if (session.path) session.disk = draft.disk;
    return session.replace(draft.doc, draft.rev);
  }

  /** Forget the unsaved content of a session. */
  forget(session) {
    clearTimeout(this.waiting.get(session));
    this.waiting.delete(session);
    this.queue = this.queue.then(() => session.kept && this.api("draft", { key: session.kept, draft: null })).catch(() => {});
    return this.queue;
  }
}
