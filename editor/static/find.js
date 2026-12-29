/* Find and replace, in the text of the open document or in the addresses behind its links. */

import { h, icon, iconButton } from "./ui.js";
import { rangeOf } from "./rich.js";
import { findIn, replaceMatches } from "./doc.js";

const PAUSE = 120; // milliseconds without typing before the document is searched

export class Find {
  constructor(app) {
    this.app = app;
    this.matches = [];
    this.at = -1;
    this.how = { matchCase: false, wholeWords: false, links: false };
    const input = (label, onkey) => h("input", {
      type: "text", placeholder: label, "aria-label": label, spellcheck: "false", autocomplete: "off",
      onkeydown: (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        onkey(event);
      },
    });
    this.query = input("Find", (event) => this.go(event.shiftKey ? -1 : 1));
    this.query.addEventListener("input", () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.start(), PAUSE);
    });
    this.text = input("Replace with", () => this.replace());
    this.count = h("span", { class: "count", role: "status" });
    const option = (name, label, content) => h("button", {
      type: "button", class: "tool", title: label, "aria-label": label, "aria-pressed": "false",
      onclick: (event) => {
        this.how[name] = !this.how[name];
        event.currentTarget.setAttribute("aria-pressed", String(this.how[name]));
        this.start();
        this.query.focus();
      },
    }, content);
    this.one = h("button", { type: "button", class: "button", onclick: () => this.replace() }, "Replace");
    this.all = h("button", { type: "button", class: "button", onclick: () => this.replaceAll() }, "Replace all");
    this.bar = h("div", {
      class: "find", role: "search", hidden: true,
      onkeydown: (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        this.close();
      },
    },
      h("div", { class: "row" }, this.query, this.count,
        iconButton("up", "Previous (Shift+Enter)", () => this.go(-1)), iconButton("down", "Next (Enter)", () => this.go(1)),
        option("matchCase", "Match upper and lower case", "Aa"), option("wholeWords", "Whole words only", h("u", null, "ab")),
        option("links", "Search the addresses behind links instead of the text", icon("link")),
        h("span", { class: "spacer" }), iconButton("close", "Close (Esc)", () => this.close())),
      h("div", { class: "row" }, this.text, this.one, this.all));
  }

  get open() {
    return !this.bar.hidden;
  }

  /** Open the bar, looking for whatever is selected. */
  show(replacing = false) {
    const field = document.activeElement?.closest?.("#editor .rich, #editor [data-key]");
    this.from = field?.dataset.key ?? this.from;
    const picked = field && getSelection().toString().trim();
    if (picked && !picked.includes("\n")) this.query.value = picked;
    this.bar.hidden = false;
    const input = replacing && this.query.value ? this.text : this.query;
    input.focus();
    input.select();
    this.start();
  }

  /** `back`: go to the place that was found last. */
  close(back = true) {
    if (!this.open) return;
    const match = back && this.matches[this.at];
    this.bar.hidden = true;
    this.matches = [];
    this.at = -1;
    this.paint();
    if (match) this.app.focus({ key: match.field.key, at: match.link == null && match.field.note == null ? match.end : undefined });
  }

  /** Search from the field the user came from. */
  start() {
    this.search();
    if (!this.matches.length) return this.paint();
    const keys = [...document.querySelectorAll("#editor [data-key]")].map((el) => el.dataset.key);
    const from = keys.indexOf(this.from);
    const next = from < 0 ? 0 : this.matches.findIndex((match) => keys.indexOf(match.field.key) >= from);
    this.at = Math.max(next, 0) - 1;
    return this.go(1);
  }

  search() {
    const { session } = this.app;
    this.matches = session && this.open ? findIn(session.doc, this.query.value, { ...this.how, printed: !this.app.showHidden }) : [];
    this.at = Math.min(this.at, this.matches.length - 1);
  }

  /** The document or the form was changed: look again, and stay where we are. */
  refresh() {
    if (!this.open) return;
    this.search();
    this.paint();
  }

  go(step) {
    const { length } = this.matches;
    if (!length) return;
    this.at = (this.at + step + length) % length;
    const { field, start } = this.matches[this.at];
    this.from = field.key;
    const el = this.app.reach(field.key, () => fieldOf(field.key));
    this.paint();
    if (!el) return;
    if (el.tagName === "TEXTAREA") el.setSelectionRange(start, start);
    const at = (this.current || el).getBoundingClientRect(), pane = this.app.scroller.getBoundingClientRect();
    if (at.top < pane.top + 40 || at.bottom > pane.bottom - 40) this.app.scroller.scrollTop += at.top - pane.top - pane.height / 3;
  }

  replace() {
    if (this.at < 0) return this.go(1);
    const { at } = this;
    this.app.edit(() => replaceMatches([this.matches[at]], this.text.value));
    this.search();
    this.at = Math.min(at, this.matches.length) - 1;
    // Go on behind a replacement that contains what was searched for.
    if (this.matches[at] && this.text.value.includes(this.query.value)) this.at = at;
    return this.matches.length ? this.go(1) : this.paint();
  }

  replaceAll() {
    const { length } = this.matches;
    if (!length) return;
    this.app.edit(() => replaceMatches(this.matches, this.text.value));
    this.app.undoToast(`Replaced ${length} ${length === 1 ? "time" : "times"}`);
  }

  // -------------------------------------------------------------- marking what was found

  paint() {
    const { length } = this.matches;
    this.count.textContent = this.query.value ? (length ? `${this.at + 1} of ${length}` : "Not found") : "";
    this.count.classList.toggle("none", Boolean(this.query.value) && !length);
    this.one.disabled = this.all.disabled = !length;
    for (const el of document.querySelectorAll("#editor .found")) el.classList.remove("found");
    this.current = null;
    const ranges = [];
    this.matches.forEach((match, index) => {
      const el = fieldOf(match.field.key);
      if (!el) return;
      if (!el.classList.contains("rich")) {
        el.classList.add("found");
        if (index === this.at) this.current = el;
        return;
      }
      const inside = match.field.note != null ? el.querySelectorAll(".chip.note")[match.field.note] : match.link != null && el.querySelectorAll("a")[match.link];
      const range = inside ? rangeAround(inside) : rangeOf(el, match.start, match.end);
      if (index === this.at) this.current = range;
      ranges.push(range);
    });
    if (!CSS.highlights) return;
    CSS.highlights.set("find", new Highlight(...ranges));
    CSS.highlights.set("find-now", new Highlight(...ranges.filter((range) => range === this.current)));
  }
}

const fieldOf = (key) => document.querySelector(`#editor [data-key="${CSS.escape(key)}"]`);

function rangeAround(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range;
}
