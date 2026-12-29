/*
 * Text fields with formatting. Their content is a list of nodes, described at the top of editor/latex.py.
 *
 * The browser keeps the formatting as ordinary tags (<b>, <i>, <sup>, <a>, and <s> for hidden text). Footnotes, letter
 * details and raw LaTeX are "chips": blocks the cursor steps over, which carry their node in data-node.
 */

import { button, closePopover, h, icon, popover, toast } from "./ui.js";

const TAGS = { B: "b", STRONG: "b", I: "i", EM: "i", SUP: "sup", A: "a", S: "off", STRIKE: "off", DEL: "off" };
const CLIPBOARD = "application/x-resume-nodes";

/** What the fields need from the rest of the editor; app.js fills these in. */
export const hooks = {
  detail: (name) => ({ label: name, text: "", known: false }), // a letter detail's label and value, and whether this document has it
  openDetail: (_name) => {},
  undo: () => {},
  redo: () => {},
};

// ---------------------------------------------------------------- nodes <-> DOM

export function toDom(nodes) {
  const out = document.createDocumentFragment();
  for (const node of nodes || []) out.append(typeof node === "string" ? node : toElement(node));
  return out;
}

function toElement(node) {
  if (node.t === "br") return h("br");
  if (node.t === "a") {
    return h("a", { title: node.url, dataset: { url: node.url, ...(node.m && { m: node.m }) } }, toDom(node.c));
  }
  if (node.t === "off") return h("s", { title: "Hidden: kept in the file, not printed" }, toDom(node.c));
  if (node.c && node.t !== "note") return h(node.t, null, toDom(node.c));
  const chip = h("span", { contentEditable: "false" });
  fillChip(chip, node);
  return chip;
}

function fillChip(chip, node) {
  chip.className = `chip ${node.t}`;
  chip.dataset.node = JSON.stringify(node);
  if (node.t === "note") {
    chip.textContent = "note";
    chip.title = `Footnote: ${plain(node.c)}`;
  } else if (node.t === "var") {
    const { label, text } = hooks.detail(node.name);
    chip.textContent = text || label;
    chip.classList.toggle("empty", !text);
    chip.title = `${label}, from the details above`;
  } else {
    chip.textContent = node.tex.length > 28 ? `${node.tex.slice(0, 26)}…` : node.tex;
    chip.title = "LaTeX, used exactly as written";
  }
}

/** Show new values of letter details inside the text. */
export function refreshDetails(root) {
  for (const chip of root.querySelectorAll(".chip.var")) fillChip(chip, JSON.parse(chip.dataset.node));
}

export function fromDom(root) {
  const out = [];
  const add = (item) => {
    const last = out.at(-1);
    if (typeof item === "string") {
      const text = item.replace(/[\u200b\ufeff]/g, "").replace(/[\n\r\t]/g, " ");
      if (!text) return;
      if (typeof last === "string") out[out.length - 1] += text;
      else out.push(text);
    } else if (last && last.t === item.t && ["b", "i", "sup", "off"].includes(item.t)) {
      const inside = last.c.at(-1), first = item.c[0];
      if (typeof inside === "string" && typeof first === "string") last.c.splice(-1, 1, inside + first, ...item.c.slice(1));
      else last.c.push(...item.c);
    } else {
      out.push(item);
    }
  };
  for (const child of root.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) add(child.data);
    else if (child.nodeType !== Node.ELEMENT_NODE) continue;
    else if (child.dataset.node) add(JSON.parse(child.dataset.node));
    else if (child.tagName === "BR") add({ t: "br" });
    else {
      const inner = fromDom(child), t = TAGS[child.tagName];
      if (!inner.length) continue;
      if (t === "a") {
        const { url, m } = child.dataset;
        add({ t, url: url ?? child.getAttribute("href") ?? "", c: inner, ...(m && { m }) });
      } else if (t) add({ t, c: inner });
      else inner.forEach(add); // a wrapper the browser added
    }
  }
  return out;
}

/** The content of a field. A line break at the very end is only there to hold the cursor. */
function read(field) {
  const nodes = fromDom(field);
  while (nodes.at(-1)?.t === "br") nodes.pop();
  return nodes.length === 1 && typeof nodes[0] === "string" && !nodes[0].trim() ? [] : nodes;
}

/** The readable text, without hidden parts and footnotes. */
export function plain(nodes) {
  return (nodes || []).map((node) => {
    if (typeof node === "string") return node;
    if (node.t === "br") return " ";
    if (node.t === "var") return hooks.detail(node.name).text;
    return ["off", "note", "tex"].includes(node.t) ? "" : plain(node.c);
  }).join("");
}

/** The same content without its hidden parts. */
export const shown = (nodes) =>
  (nodes || []).filter((node) => node.t !== "off").map((node) => (node.c ? { ...node, c: shown(node.c) } : node));

/** Length of some nodes as the cursor counts it. */
export const lengthOf = (nodes) => size(toDom(nodes));

// ---------------------------------------------------------------- cursor

/** Length of some content as the cursor sees it: a chip or a line break counts as one. */
function size(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data.length;
  if (node.dataset?.node || node.tagName === "BR") return 1;
  return [...node.childNodes].reduce((sum, child) => sum + size(child), 0);
}

const selected = (field) => {
  const selection = getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0) : null;
  return range && field.contains(range.startContainer) && field.contains(range.endContainer) ? range : null;
};

/** Where the cursor is in a field: { start, end, length }, or null when it is somewhere else. */
export function cursor(field) {
  const range = selected(field);
  if (!range) return null;
  const upTo = (container, offset) => {
    const part = document.createRange();
    part.selectNodeContents(field);
    part.setEnd(container, offset);
    return size(part.cloneContents());
  };
  return { start: upTo(range.startContainer, range.startOffset), end: upTo(range.endContainer, range.endOffset), length: size(field) };
}

/** The place in a field after `at` characters, for a Range: [node, offset]. */
function pointAt(field, at) {
  let left = at;
  const walk = (node) => {
    for (const child of node.childNodes) {
      const length = size(child);
      if (child.nodeType === Node.TEXT_NODE && left <= length) return [child, left];
      if (left === 0) return [node, [...node.childNodes].indexOf(child)];
      if (child.nodeType === Node.ELEMENT_NODE && !child.dataset.node && child.tagName !== "BR" && left <= length) {
        const inside = walk(child);
        if (inside) return inside; // otherwise the place is right behind this child, and nothing is left to count
      } else left -= length;
    }
    return null;
  };
  return walk(field) || [field, field.childNodes.length];
}

/** The part of a field between two places. */
export function rangeOf(field, start, end) {
  const range = document.createRange();
  range.setStart(...pointAt(field, start));
  range.setEnd(...pointAt(field, end));
  return range;
}

/** Put the cursor in a field: `at` counts from the start, or from the end when it is missing. Up to `to`, the text is selected. */
export function placeCursor(field, at = Infinity, to = at) {
  field.focus({ preventScroll: true });
  const range = rangeOf(field, at, to);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

/** The content before and after the cursor or the selected text. */
function split(field) {
  const range = selected(field);
  const part = (setUp) => {
    const piece = document.createRange();
    piece.selectNodeContents(field);
    setUp(piece);
    return fromDom(piece.cloneContents());
  };
  return [
    part((piece) => piece.setEnd(range.startContainer, range.startOffset)),
    part((piece) => piece.setStart(range.endContainer, range.endOffset)),
  ];
}

// ---------------------------------------------------------------- the field

/**
 * options:
 *   key          names the field, e.g. "n21.title"
 *   nodes        its content
 *   label        its name, also shown while it is empty
 *   without      formatting it does not offer, e.g. "b" for titles, which are always bold
 *   breaks       Enter adds a line break
 *   onchange     (nodes) => ...
 *   onsplit      (before, after) => ...   Enter
 *   onjoin       (direction, field) => ... Backspace at the start (-1) or Delete at the end (1)
 *   onlines      (lines, around) => ...   several lines were pasted; `around` is what is left of the content before and
 *                                         after them when they replace selected text
 *   onkey        (event) => true when it handled the key
 */
export function richField(options) {
  const field = h("div", {
    class: `rich ${options.class || ""}`, contentEditable: "true", role: "textbox", spellcheck: "true",
    title: options.label, "aria-label": options.label, "data-placeholder": options.placeholder ?? options.label,
    dataset: { key: options.key },
  }, toDom(options.nodes));
  field.options = options;
  const original = options.nodes;
  const untouched = JSON.stringify(read(field));

  field.addEventListener("input", () => {
    const nodes = read(field);
    if (!nodes.length && !field.querySelector("br")) field.replaceChildren();
    // Text that is back to what it was keeps its original form, so the file does not change either.
    options.onchange(JSON.stringify(nodes) === untouched ? original : nodes);
  });
  field.addEventListener("beforeinput", (event) => {
    const mark = { formatBold: "b", formatItalic: "i", formatUnderline: "u" }[event.inputType];
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      event.inputType === "historyUndo" ? hooks.undo() : hooks.redo();
    } else if (mark && (mark === "u" || options.without?.includes(mark))) {
      event.preventDefault();
    }
  });
  field.addEventListener("keydown", (event) => keydown(event, field, options));
  field.addEventListener("copy", (event) => copy(event, field));
  field.addEventListener("cut", (event) => copy(event, field) && document.execCommand("delete"));
  field.addEventListener("paste", (event) => paste(event, field, options));
  field.addEventListener("drop", (event) => event.preventDefault());
  field.addEventListener("click", (event) => {
    const chip = event.target.closest(".chip");
    if (chip) openChip(chip, field);
    else if (event.target.closest("a") && getSelection().isCollapsed) editLink(field);
  });
  return field;
}

/** Tell the field that its content was changed by code. */
const touched = (field) => field.dispatchEvent(new InputEvent("input", { bubbles: true }));

function keydown(event, field, options) {
  if (event.isComposing || options.onkey?.(event)) return;
  const at = cursor(field);
  const command = event.ctrlKey || event.metaKey;
  if (event.key === "Enter") {
    event.preventDefault();
    if (options.breaks || (event.shiftKey && options.onsplit)) document.execCommand("insertLineBreak");
    else if (options.onsplit && at) options.onsplit(...split(field), at);
    else neighbour(field, 1)?.focus();
  } else if (event.key === "Backspace" && at?.start === 0 && at.end === 0 && options.onjoin) {
    if (options.onjoin(-1)) event.preventDefault();
  } else if (event.key === "Delete" && at && at.start === at.length && options.onjoin) {
    if (options.onjoin(1)) event.preventDefault();
  } else if (command && event.key.toLowerCase() === "k") {
    event.preventDefault();
    editLink(field);
  } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !command && !event.shiftKey && !event.altKey) {
    const step = event.key === "ArrowUp" ? -1 : 1;
    const next = onEdgeLine(field, step) && neighbour(field, step);
    if (next) {
      event.preventDefault();
      placeCursor(next, step < 0 ? Infinity : 0);
      next.scrollIntoView({ block: "nearest" });
    }
  }
}

/** The field above or below this one. */
function neighbour(field, step) {
  const all = [...document.querySelectorAll("#editor .rich")].filter((el) => el.checkVisibility());
  return all[all.indexOf(field) + step];
}

function onEdgeLine(field, step) {
  const range = selected(field)?.cloneRange();
  if (!range) return false;
  const box = field.getBoundingClientRect();
  const at = range.getClientRects()[0] || (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : field).getBoundingClientRect();
  const height = parseFloat(getComputedStyle(field).lineHeight) || 20;
  return step < 0 ? at.top - box.top < height : box.bottom - at.bottom < height;
}

// ---------------------------------------------------------------- clipboard

/** Letter details are copied with their value, for documents that do not have them. */
const changeDetails = (nodes, change) =>
  nodes.map((node) => (node.t === "var" ? change(node) : node.c ? { ...node, c: changeDetails(node.c, change) } : node));

function copy(event, field) {
  const range = selected(field);
  if (!range || range.collapsed) return false;
  event.preventDefault();
  const nodes = fromDom(range.cloneContents());
  event.clipboardData.setData(CLIPBOARD, JSON.stringify(changeDetails(nodes, (node) => ({ ...node, text: plain([node]) }))));
  event.clipboardData.setData("text/plain", plain(nodes));
  return true;
}

function paste(event, field, options) {
  event.preventDefault();
  const own = event.clipboardData.getData(CLIPBOARD);
  if (own) {
    insert(field, toDom(changeDetails(JSON.parse(own), ({ t, name, text }) => (hooks.detail(name).known ? { t, name } : text))));
    return;
  }
  const lines = event.clipboardData.getData("text/plain").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 1 && options.onlines) {
    options.onlines(lines.map((line) => line.replace(/^[•◦▪·*–-]\s+/, "")), selected(field)?.collapsed ? null : split(field));
  } else if (options.breaks && lines.length > 1) {
    insert(field, toDom(lines.flatMap((line, i) => (i ? [{ t: "br" }, line] : [line]))));
  } else {
    document.execCommand("insertText", false, lines.join(" "));
  }
}

function insert(field, content) {
  const range = selected(field);
  if (!range) return;
  range.deleteContents();
  const last = content.lastChild;
  range.insertNode(content);
  if (last) range.setStartAfter(last);
  range.collapse(true);
  touched(field);
}

// ---------------------------------------------------------------- chips and links

function openChip(chip, field) {
  const node = JSON.parse(chip.dataset.node);
  if (node.t === "var") return hooks.openDetail(node.name);
  const store = () => {
    fillChip(chip, node);
    touched(field);
  };
  const remove = button("Remove", () => {
    closePopover();
    chip.remove();
    touched(field);
    field.focus();
  }, { class: "quiet danger" });
  if (node.t === "note") {
    const text = richField({
      key: "note", nodes: node.c, label: "Footnote text",
      onchange: (nodes) => { node.c = nodes; store(); },
    });
    popover(chip, h("div", { class: "form" }, h("label", null, "Footnote"), text, h("div", { class: "row" }, remove)));
    return placeCursor(text);
  }
  const area = h("textarea", {
    class: "code", rows: Math.min(8, node.tex.split("\n").length + 1), value: node.tex, spellcheck: "false", "aria-label": "LaTeX",
    oninput: () => { node.tex = area.value; store(); },
  });
  popover(chip, h("div", { class: "form" }, h("label", null, "LaTeX, used exactly as written"), area, h("div", { class: "row" }, remove)));
  return area.focus();
}

function editLink(field) {
  const range = selected(field)?.cloneRange();
  if (!range) return;
  const start = range.startContainer;
  const existing = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement).closest("a");
  const internal = existing?.dataset.url.startsWith("#");
  const url = h("input", {
    type: "text", inputmode: "url", value: existing?.dataset.url || "", placeholder: "https://…", "aria-label": "Address", spellcheck: "false",
  });
  const apply = () => {
    closePopover();
    const address = url.value.trim();
    if (existing) {
      if (address && address !== existing.dataset.url) {
        existing.dataset.url = existing.title = withProtocol(address);
        touched(field);
      } else if (!address) unlink();
    } else if (address) {
      const link = toElement({ t: "a", url: withProtocol(address), c: [] });
      link.append(range.collapsed ? address.replace(/^(https?:\/\/|mailto:)/, "") : range.extractContents());
      range.insertNode(link);
      touched(field);
    }
    field.focus();
  };
  const unlink = () => {
    existing.replaceWith(...existing.childNodes);
    field.normalize();
    touched(field);
  };
  const form = h("form", { class: "form", onsubmit: (event) => { event.preventDefault(); apply(); } },
    h("label", null, internal ? "Links to this place in the PDF" : "Link to"), url,
    h("div", { class: "row" },
      existing && button("Remove link", () => { closePopover(); unlink(); field.focus(); }, { class: "quiet danger" }),
      existing && !internal && h("a", { class: "button quiet", href: existing.dataset.url, target: "_blank", rel: "noreferrer" }, "Open"),
      h("button", { type: "submit", class: "button primary" }, existing ? "Done" : "Add link")));
  popover(existing || { getBoundingClientRect: () => rectOf(range, field) }, form);
  if (!existing) url.focus();
}

const rectOf = (range, field) => (range.getClientRects().length ? range : field).getBoundingClientRect();

function withProtocol(address) {
  if (/^(#|[a-z][a-z0-9+.-]*:)/i.test(address)) return address;
  return /^[^\s/@]+@[^\s/@]+$/.test(address) ? `mailto:${address}` : `https://${address}`;
}

// ---------------------------------------------------------------- toolbar

const focusedField = () => document.activeElement?.closest?.(".rich");

function toggle(command, needsSelection) {
  const field = focusedField();
  if (!field) return;
  if (needsSelection && selected(field)?.collapsed) {
    toast(needsSelection);
    return;
  }
  document.execCommand("styleWithCSS", false, false);
  document.execCommand(command);
}

function addNote() {
  const field = focusedField(), range = field && selected(field);
  if (!range) return;
  range.collapse(false);
  const chip = toElement({ t: "note", c: [] });
  range.insertNode(chip);
  range.setStartAfter(chip);
  touched(field);
  openChip(chip, field);
}

/** Put a letter detail such as the company name at the cursor. */
export function insertDetail(name) {
  const field = focusedField();
  if (field) insert(field, toDom([{ t: "var", name }]));
}

/** The row of formatting buttons. They act on whichever field has the cursor. */
export function toolbar(...more) {
  const tool = (mark, label, shortcut, content, action) => h("button", {
    type: "button", class: "tool", title: shortcut ? `${label} (${shortcut})` : label, "aria-label": label, dataset: { mark }, onclick: action,
  }, content);
  const bar = h("div", { class: "toolbar", role: "toolbar", "aria-label": "Formatting", onpointerdown: (event) => event.preventDefault() },
    tool("b", "Bold", "Ctrl+B", h("b", null, "B"), () => toggle("bold")),
    tool("i", "Italic", "Ctrl+I", h("i", null, "I"), () => toggle("italic")),
    tool("sup", "Superscript", "", h("span", null, "x", h("sup", null, "2")), () => toggle("superscript")),
    tool("a", "Link", "Ctrl+K", icon("link"), () => focusedField() && editLink(focusedField())),
    tool("note", "Footnote", "", h("span", null, "ab", h("sup", null, "1")), addNote),
    tool("off", "Hide selected text", "", icon("eye-off"), () => toggle("strikeThrough", "Select the words you want to hide first.")),
    more);
  const refresh = () => {
    const field = focusedField();
    for (const el of bar.querySelectorAll("[data-mark]")) {
      const { mark } = el.dataset;
      el.disabled = !field || Boolean(field.options.without?.includes(mark)) || (field.options.key === "note" && mark === "note");
      const command = { b: "bold", i: "italic", sup: "superscript", off: "strikeThrough" }[mark];
      el.setAttribute("aria-pressed", String(!el.disabled && Boolean(command) && document.queryCommandState(command)));
    }
  };
  document.addEventListener("selectionchange", refresh);
  document.addEventListener("focusin", refresh);
  document.addEventListener("focusout", () => setTimeout(refresh));
  refresh();
  return bar;
}
