/* Things that belong to the whole window: the menu at the top right, light or dark, and the list of shortcuts. */

import { button, h, menu } from "./ui.js";

const THEMES = { "": "Like the computer", light: "Light", dark: "Dark" };

export function setTheme(name = localStorage.getItem("theme") || "") {
  localStorage.setItem("theme", name);
  document.documentElement.dataset.theme = name;
}

export function windowMenu(app, anchor) {
  const now = document.documentElement.dataset.theme;
  const narrow = app.session && !document.querySelector(".file").checkVisibility();
  menu(anchor, [
    ...(narrow ? [{ label: "This document…", icon: "page", action: () => app.fileMenu(anchor) }, null] : []),
    { label: "Keyboard shortcuts", hint: "F1", action: showShortcuts },
    { label: "Open the project folder", icon: "folder", action: () => app.reveal("") },
    null,
    ...Object.entries(THEMES).map(([name, label]) => ({ label, icon: name === now ? "check" : null, action: () => setTheme(name) })),
  ]);
}

const SHORTCUTS = {
  "Everywhere": [
    ["Ctrl S", "Save the .tex file and its PDF"], ["Ctrl Z", "Undo"], ["Ctrl Y", "Redo"], ["Ctrl F", "Find"], ["Ctrl H", "Replace"],
    ["F3", "Next place found (Shift: previous)"], ["Ctrl P", "Open the PDF, to print it"], ["Ctrl E", "Export"], ["Ctrl /", "This list"],
  ],
  "In a text": [
    ["Ctrl B", "Bold"], ["Ctrl I", "Italic"], ["Ctrl K", "Add or change a link"], ["↑ ↓", "Go to the field above or below"],
  ],
  "In bullets and paragraphs": [
    ["Enter", "New bullet, or split this one"], ["Shift Enter", "Line break"], ["Backspace", "At the start: join with the one above"],
    ["Alt ↑ ↓", "Move up or down"], ["Ctrl ]", "Nest under the one above"], ["Ctrl [", "Move out one level"],
  ],
  "In the preview": [["Click", "Edit what you click on"], ["Ctrl wheel", "Zoom"]],
};

export function showShortcuts() {
  if (document.querySelector("dialog[open]")) return;
  const keys = (text) => text.split(" ").map((key) => h("kbd", null, key));
  const dialog = h("dialog", { class: "wide", "aria-label": "Keyboard shortcuts", onclose: () => dialog.remove() },
    h("h2", null, "Keyboard shortcuts"),
    h("div", { class: "shortcuts" }, Object.entries(SHORTCUTS).map(([title, list]) => h("section", null,
      h("h3", null, title), h("dl", null, list.map(([key, what]) => h("div", null, h("dt", null, keys(key)), h("dd", null, what))))))),
    h("div", { class: "dialog-actions" }, button("Close", () => dialog.close(), { class: "primary" })));
  document.body.append(dialog);
  dialog.showModal();
}

