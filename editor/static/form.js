/* Parts used by both forms: text fields bound to the document, lists of bullets or paragraphs, and cards. */

import { h, icon, iconButton, menu } from "./ui.js";
import { lengthOf, plain, richField } from "./rich.js";

/** A text field for node[prop]. */
export function field(app, node, prop, label, more = {}) {
  const key = more.key || `${node.id}.${prop}`;
  return richField({
    nodes: node[prop], label, key,
    onchange: (nodes) => {
      node[prop] = nodes;
      app.typed(key);
    },
    ...more,
  });
}

/** The handle in front of things that can be moved: drag it, or click it for a menu. */
export function grip(items) {
  return h("button", {
    type: "button", class: "grip", title: "Drag to move, click for more", "aria-label": "Move or change", "aria-haspopup": "menu",
    onclick: (event) => menu(event.currentTarget, items()),
  }, icon("grip"));
}

export function eye(app, node, what) {
  return iconButton(node.hidden ? "eye-off" : "eye", node.hidden ? `Show this ${what} in the PDF` : `Hide this ${what} from the PDF`,
    () => app.edit(() => { node.hidden = !node.hidden; }), { class: "eye", "aria-pressed": String(node.hidden) });
}

/** Move a node within its list by one place, passing over things that are not shown right now. */
export function shift(app, list, node, step, focus) {
  const visible = (item) => app.showHidden || !item.hidden;
  let to = list.indexOf(node) + step;
  while (list[to] && !visible(list[to])) to += step;
  if (!list[to]) return;
  app.edit(() => {
    list.splice(list.indexOf(node), 1);
    list.splice(to, 0, node);
  }, focus);
}

export function remove(app, list, node, what, focus) {
  app.edit(() => list.splice(list.indexOf(node), 1), focus);
  if (!isBlank(node)) app.undoToast(`${what[0].toUpperCase()}${what.slice(1)} deleted`);
}

const isBlank = (node) => !plain(node.text || node.title || []).trim() && !(node.bullets || node.sub || node.items || []).length;

/** A copy that counts as new to the server. */
export function duplicate(app, node) {
  const copy = structuredClone(node);
  const renew = (item) => {
    item.id = app.session.newId();
    delete item.anchor; // the target of a link must stay unique
    for (const children of [item.items, item.bullets, item.sub, item.paras]) children?.forEach(renew);
  };
  renew(copy);
  return copy;
}

const joined = (first, second) => {
  const a = first.at(-1), b = second[0];
  return typeof a === "string" && typeof b === "string" ? [...first.slice(0, -1), a + b, ...second.slice(1)] : [...first, ...second];
};

/**
 * Bullets or paragraphs: one field each, where Enter, Backspace and pasting lines work as in a text editor.
 * `outer` is where a nested bullet goes when it is moved out: { list, node }.
 */
export function rows(app, list, what, { outer, without } = {}) {
  const bullets = what === "bullet";
  const blank = (text = []) => ({ id: app.session.newId(), hidden: false, text, ...(bullets && { sub: [] }), ...(app.session.kind === "resume" && !bullets && { gap: "" }) });

  const row = (node) => {
    const key = `${node.id}.text`;
    const index = () => list.indexOf(node);
    const addAfter = (nodes) => list.splice(index() + 1, 0, ...nodes);

    const nest = () => {
      const above = list[index() - 1];
      if (bullets && !outer && above) app.edit(() => above.sub.push(...list.splice(index(), 1)), key);
    };
    const moveOut = () => {
      if (!outer) return;
      app.edit(() => outer.list.splice(outer.list.indexOf(outer.node) + 1, 0, ...list.splice(index(), 1)), key);
    };
    const join = (first, second) => {
      const at = lengthOf(first.text);
      app.edit(() => {
        first.text = joined(first.text, second.text);
        first.sub?.push(...(second.sub || []));
        list.splice(list.indexOf(second), 1);
      }, { key: `${first.id}.text`, at });
      return true;
    };

    const text = field(app, node, "text", bullets ? "Bullet" : "Paragraph", {
      without,
      onsplit: (before, after) => {
        const next = blank(after);
        if (!before.length && !after.length) return outer ? moveOut() : undefined;
        if (!before.length) return app.edit(() => list.splice(index(), 0, blank()), { key, at: 0 });
        return app.edit(() => {
          if (after.length) node.text = before;
          addAfter([next]);
        }, { key: `${next.id}.text`, at: 0 });
      },
      onjoin: (direction) => {
        const other = list[index() + direction];
        if (other) return direction < 0 ? join(other, node) : join(node, other);
        if (direction < 0 && outer) {
          moveOut();
          return true;
        }
        return false;
      },
      onlines: (lines, around) => {
        const added = lines.map((line) => blank([line]));
        app.edit(() => {
          if (around) node.text = joined(...around);
          if (node.text.length) addAfter(added);
          else list.splice(index(), 1, ...added);
        }, `${added.at(-1).id}.text`);
      },
      onkey: (event) => {
        const move = event.altKey && { ArrowUp: -1, ArrowDown: 1 }[event.key];
        const level = (event.ctrlKey || event.metaKey) && { "]": nest, "[": moveOut }[event.key];
        if (!move && !level) return false;
        event.preventDefault();
        if (move) shift(app, list, node, move, key);
        else level();
        return true;
      },
    });

    const item = h(bullets ? "li" : "div", { class: `row-item ${what} ${node.hidden ? "is-hidden" : ""}`, dataset: { sort: what } },
      grip(() => [
        { label: "Move up", icon: "up", hint: "Alt+↑", action: () => shift(app, list, node, -1, key) },
        { label: "Move down", icon: "down", hint: "Alt+↓", action: () => shift(app, list, node, 1, key) },
        bullets && !outer && { label: "Nest under the one above", hint: "Ctrl+]", disabled: index() === 0, action: nest },
        outer && { label: "Move out one level", hint: "Ctrl+[", action: moveOut },
        { label: "Duplicate", icon: "copy", action: () => app.edit(() => addAfter([duplicate(app, node)])) },
        null,
        { label: "Delete", icon: "trash", danger: true, action: () => remove(app, list, node, what) },
      ].filter((entry) => entry !== false && entry !== undefined)),
      text,
      h("span", { class: "row-tools" }, eye(app, node, what), iconButton("trash", `Delete this ${what}`, () => remove(app, list, node, what))),
      node.sub?.length > 0 && rows(app, node.sub, what, { outer: { list, node } }));
    item.node = node;
    return item;
  };

  const box = h(bullets ? "ul" : "div", { class: `rows ${what}s`, dataset: { list: what } }, list.map(row));
  box.array = list;
  if (outer) return box;
  const add = () => {
    const node = blank();
    app.edit(() => list.push(node), `${node.id}.text`);
  };
  return [box, h("button", { type: "button", class: "add", onclick: add }, icon("plus"), `Add ${what}`)];
}

/** A labelled control. */
export function labelled(label, control, hint) {
  return h("label", { class: "labelled" }, h("span", null, label), control, hint && h("small", null, hint));
}

/** A block of the form that can be folded away. */
export function card(app, id, title, ...content) {
  const { expanded } = app.session;
  const box = h("details", { class: "card", id: `s-${id}`, open: expanded.has(id) },
    h("summary", null, icon("chevron"), h("h2", null, title)), content);
  box.addEventListener("toggle", () => (box.open ? expanded.add(id) : expanded.delete(id)));
  return box;
}
