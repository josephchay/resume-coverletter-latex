/* The Versions tab: earlier versions of the document, what was different in them, and other documents to take text from. */

import { button, h, icon, toast, when } from "./ui.js";
import { compare } from "./compare.js";
import { block } from "./check-panel.js";
import { nameOf } from "./files.js";

const SHOWN = 300; // differences listed at once
const NEAR = 8, SHORT = 20; // words shown of a text that did not change: next to a change, and when nothing did
const KINDS = { changed: "Changed", added: "New", removed: "Gone", hidden: "Hidden", shown: "Shown", moved: "Moved" };
const UNDO = { changed: "Use the old text", added: "Remove", removed: "Bring back", hidden: "Show again", shown: "Hide again", moved: "Move back" };
const TAKE = { changed: "Use that text", removed: "Add it here", hidden: "Show it", shown: "Hide it", moved: "Move it there" };

const opened = new Map(); // what earlier() and other files answered: name -> { rev, doc }

async function update(app, visible) {
  const { session } = app;
  if (visible && session.other) await readOther(app);
  if (!visible || !session.path || session.listed === session.disk) return;
  const { versions } = await app.api(`versions?path=${encodeURIComponent(session.path)}`);
  session.versions = versions;
  session.listed = session.disk;
}

function draw(app) {
  const { session } = app;
  const list = session.versions;
  return [
    block("Earlier versions",
      h("p", null, "The editor keeps a copy whenever you save. Versions that are in git are listed too."),
      !session.path ? h("p", null, "This letter has none yet, because it was never saved.")
        : !list ? h("p", null, "Looking…")
          : h("ul", { class: "versions" }, list.map((version) => versionRow(app, version)))),
    otherBlock(app),
  ];
}

function versionRow(app, version) {
  const { session } = app;
  const { id, note, current } = version;
  const time = when(version.when);
  const picked = session.picked === id;
  const pick = async () => {
    session.picked = picked ? null : id;
    app.side.draw();
    if (picked || opened.has(id)) return;
    await load(app, id, `earlier?path=${encodeURIComponent(session.path)}&id=${id}`);
  };
  return h("li", { class: picked ? "picked" : "" },
    h("button", { type: "button", class: "version", "aria-expanded": String(picked), onclick: pick },
      icon("chevron"), h("b", null, time), h("span", null, note ? `“${note}” in git` : "Copy kept by the editor"), current && h("span", { class: "tag" }, "The file now")),
    picked && (opened.has(id) ? h("div", { class: "version-body" },
      h("div", { class: "row" },
        button("Go back to this version", () => {
          const { rev, doc } = opened.get(id);
          if (app.replace(doc, rev)) app.undoToast(`This is the version from ${time} again. Save to keep it.`);
          else toast("It already looks like that.");
        }),
        button("Show its PDF", () => app.peek({ path: session.path, ...opened.get(id) }, `${nameOf(session.path)} as it was ${time}`), { class: "quiet" })),
      differences(app, opened.get(id).doc, UNDO)) : h("p", { class: "version-body" }, "Reading…")));
}

/** Have the document to compare with as it is now: it may be open too, or it was changed since it was read. */
async function readOther(app) {
  const { other } = app.session, name = `file ${other}`;
  const open = app.sessions.get(other);
  if (open) return void opened.set(name, { rev: open.rev, doc: open.doc });
  const { disk } = await app.api(`version?path=${encodeURIComponent(other)}`);
  if (disk && opened.get(name)?.disk !== disk) await load(app, name, `open?path=${encodeURIComponent(other)}`);
  return undefined;
}

async function load(app, name, address) {
  try {
    opened.set(name, await app.api(address));
  } catch (problem) {
    toast(problem.message, { kind: "error" });
    app.session.picked = app.session.other = null;
  }
  app.side.draw();
}

// ---------------------------------------------------------------- other documents

function otherBlock(app) {
  const { session, files } = app;
  const letter = session.kind === "letter";
  const all = letter ? [...files.letters, ...files.templates] : files.resumes;
  const others = all.filter(({ path }) => path !== session.path);
  if (!others.length) return null;
  const choose = h("select", { "aria-label": "Compare with", onchange: async () => {
    session.other = choose.value;
    app.side.draw();
    if (choose.value) await app.side.update(0);
  } },
    h("option", { value: "" }, "Choose…"),
    others.map(({ path, company, role }) => h("option", { value: path, selected: path === session.other }, [company || nameOf(path), role].filter(Boolean).join(", "))));
  const other = session.other && opened.get(`file ${session.other}`);
  return block(letter ? "Take text from another letter" : "Compare with another resume", choose,
    session.other && (other ? differences(app, other.doc, TAKE, nameOf(session.other)) : h("p", null, "Reading…")));
}

// ---------------------------------------------------------------- differences

/** Some words of a changed text. Of a long part that is the same, only what is next to a change is shown. */
function wordsOf(text, mark, first, last) {
  if (mark === "old") return [h("del", null, text), /\s$/.test(text) ? "" : " "];
  if (mark === "new") return h("ins", null, text);
  const words = text.split(/(?<=\s)/);
  const head = first ? [] : words.slice(0, NEAR), tail = last ? [] : words.slice(-NEAR);
  return first && last ? (words.length > 2 * SHORT ? `${words.slice(0, SHORT).join("")}…` : text)
    : words.length <= head.length + tail.length + 3 ? text : `${head.join("")}… ${tail.join("")}`;
}

/** The list of differences to `old`: an earlier version, or with `other` the content of the document with that name. */
function differences(app, old, labels, other) {
  const look = () => compare(old, app.session.doc, () => app.session.newId(), { apart: Boolean(other) });
  const list = look();
  if (!list.length) return h("p", { class: "quiet" }, other ? `Both say the same.` : "Its content is no different from now.");
  const undo = (id) => {
    // The document may have changed since the list was drawn, so find the difference again.
    const wanted = look().find((difference) => difference.id === id);
    if (wanted) app.edit(wanted.undo);
    app.side.draw();
  };
  const groups = Map.groupBy(list.slice(0, SHOWN), ({ where }) => where);
  return h("div", { class: "differences" },
    h("p", null, `${list.length} ${list.length === 1 ? "difference" : "differences"} ${other ? `to ${other}. “Gone” is only there, “New” is only here` : "between then and now"}:`),
    [...groups].map(([where, some]) => h("section", null, h("h3", null, where), h("ul", null, some.map((difference) => {
      const { id, kind, what, key, words, sameWords } = difference;
      return h("li", { class: `difference ${kind}` },
        h("div", { class: "text", onclick: () => app.focus(key), title: "Show me" },
          h("small", null, [KINDS[kind], what].filter(Boolean).join(": ")),
          h("p", null, words.map(([text, mark], index) => wordsOf(text, mark, index === 0, index === words.length - 1))),
          sameWords && h("small", null, "The words are the same: formatting, a link or hidden text is different.")),
        labels[kind] && h("button", { type: "button", class: "fix", onclick: () => undo(id) }, labels[kind]));
    })))),
    list.length > SHOWN && h("p", { class: "quiet" }, `and ${list.length - SHOWN} more.`));
}

export const versionsTool = { label: "Versions", update, draw };
