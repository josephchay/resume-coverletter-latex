/* The right half of the window: the PDF preview, and the tools that look at the document, as tabs. */

import { h } from "./ui.js";

const PAUSE = 900; // milliseconds after the last change before the tools look at the document again

/**
 * A tool is {
 *   label            the name on its tab
 *   update(app, visible)   the document was changed, another one was opened, or the tab was chosen; may be async
 *   draw(app)        what to show, as a list of elements
 *   count(app)       a number for the tab, optional
 *   scroll           whether to go back to the top when it is opened, optional
 * }
 */
export class Side {
  constructor(app, preview, tools) {
    this.app = app;
    this.preview = preview;
    this.tools = tools;
    this.name = "preview";
    const tab = (name, label) => {
      const count = h("small", { class: "count", hidden: true });
      const el = h("button", { type: "button", role: "tab", "aria-selected": String(name === "preview"), onclick: () => this.show(name) }, label, count);
      el.count = count;
      return el;
    };
    this.tabs = { preview: tab("preview", "Preview"), ...Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, tab(name, tool.label)])) };
    this.panel = h("div", { class: "panel", hidden: true, onpointerdown: () => { this.pressed = true; } });
    const released = () => setTimeout(() => {
      this.pressed = false;
      if (this.late) this.draw();
    });
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, released);
    this.root = h("section", { id: "side", "aria-label": "Preview and tools" },
      h("div", { class: "pane-bar" }, h("div", { class: "tabs small", role: "tablist" }, Object.values(this.tabs)), h("span", { class: "spacer" }), preview.tools),
      preview.problem, preview.banner, preview.pages, this.panel);
  }

  show(name) {
    const changed = name !== this.name;
    this.name = name;
    const tool = this.tools[name];
    for (const [key, tab] of Object.entries(this.tabs)) tab.setAttribute("aria-selected", String(key === name));
    this.preview.tools.hidden = this.preview.pages.hidden = Boolean(tool);
    this.root.classList.toggle("in-tool", Boolean(tool));
    this.panel.hidden = !tool;
    this.app.showSide();
    if (changed) this.panel.scrollTop = 0;
    if (!tool) return this.preview.layout();
    this.draw();
    return this.update(0);
  }

  /** The document was changed, or another one was opened. */
  update(pause = PAUSE) {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      const { session } = this.app;
      if (!session) return;
      for (const [name, tool] of Object.entries(this.tools)) {
        try {
          await tool.update?.(this.app, name === this.name);
        } catch {
          // The preview tells when the editor cannot be reached.
        }
      }
      if (session === this.app.session) this.draw();
    }, pause);
  }

  draw() {
    // A click would get lost if the panel was drawn again while the mouse button is down.
    this.late = Boolean(this.pressed);
    if (this.late) return;
    for (const [name, tool] of Object.entries(this.tools)) {
      const count = this.app.session ? tool.count?.(this.app) : 0;
      this.tabs[name].count.textContent = count || "";
      this.tabs[name].count.hidden = !count;
    }
    const tool = this.tools[this.name];
    if (!tool) return;
    // Drawing again must not lose the place, or what the user is typing in the panel.
    const { scrollTop } = this.panel;
    const controls = () => [...this.panel.querySelectorAll("button, input, textarea, select, summary")];
    const at = controls().indexOf(document.activeElement);
    const typing = document.activeElement?.matches("input, textarea") && at >= 0;
    if (typing) return;
    this.panel.replaceChildren(...(this.app.session ? tool.draw(this.app) : []).flat(Infinity).filter(Boolean));
    this.panel.scrollTop = scrollTop;
    if (at >= 0) (controls()[at] || controls().at(-1))?.focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------- the line between form and preview

/** A line that can be dragged to give the form or the right half more room. */
export function divider(root) {
  const LIMIT = [25, 75];
  const set = (share) => {
    const value = Math.min(Math.max(share, LIMIT[0]), LIMIT[1]);
    root.style.setProperty("--form", `${value}fr`);
    root.style.setProperty("--side", `${100 - value}fr`);
    line.setAttribute("aria-valuenow", String(Math.round(value)));
    return value;
  };
  const store = (share) => localStorage.setItem("split", String(set(share)));
  const now = () => Number(line.getAttribute("aria-valuenow"));
  const line = h("div", {
    class: "divider", role: "separator", tabindex: "0", title: "Drag to change the size, double-click for halves",
    "aria-orientation": "vertical", "aria-label": "Size of the form", "aria-valuemin": LIMIT[0], "aria-valuemax": LIMIT[1],
    ondblclick: () => store(50),
    onkeydown: (event) => {
      const step = { ArrowLeft: -3, ArrowRight: 3 }[event.key];
      if (!step) return;
      event.preventDefault();
      store(now() + step);
    },
    onpointerdown: (down) => {
      down.preventDefault();
      line.setPointerCapture(down.pointerId);
      line.classList.add("active");
      const editor = document.getElementById("editor").getBoundingClientRect(), side = document.getElementById("side").getBoundingClientRect();
      const move = (event) => set(((event.clientX - editor.left) / (side.right - editor.left)) * 100);
      const stop = () => {
        line.classList.remove("active");
        line.removeEventListener("pointermove", move);
        store(now());
      };
      line.addEventListener("pointermove", move);
      line.addEventListener("pointerup", stop, { once: true });
      line.addEventListener("pointercancel", stop, { once: true });
    },
  });
  set(Number(localStorage.getItem("split")) || 50);
  return line;
}
