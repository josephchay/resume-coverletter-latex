/* Small building blocks: elements, icons, menus, popovers, dialogs, messages, and drag and drop. */

/** Create an element: h("button", { class: "x", onclick: f }, "text", child, ...) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "value" || key === "checked" || key === "contentEditable") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
  return el;
}

const ICONS = {
  calendar: "M3 4.4h10v8.4H3zM3 7.2h10M5.6 3v2.4M10.4 3v2.4",
  undo: "M4 6.5h6a3.5 3.5 0 0 1 0 7H7.5M4 6.5 6.6 3.9M4 6.5l2.6 2.6",
  redo: "M12 6.5H6a3.5 3.5 0 0 0 0 7h2.5M12 6.5 9.4 3.9M12 6.5 9.4 9.1",
  plus: "M8 3.5v9M3.5 8h9",
  minus: "M3.5 8h9",
  eye: "M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8ZM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z",
  "eye-off": "m2.5 2.5 11 11M6.4 4A6 6 0 0 1 8 3.8c4 0 6.2 4.2 6.2 4.2a10.6 10.6 0 0 1-1.7 2.2M4.2 5.2A10.3 10.3 0 0 0 1.8 8S4 12.2 8 12.2c1 0 1.9-.3 2.7-.7M6.8 6.8a1.8 1.8 0 0 0 2.5 2.5",
  trash: "M3 4.5h10M6.2 4.5V3.2h3.6v1.3M4.2 4.5l.6 8.3h6.4l.6-8.3M6.8 7v3.5M9.2 7v3.5",
  copy: "M5.5 5.5V3.2h7.3v7.3h-2.3M3.2 5.5h7.3v7.3H3.2z",
  grip: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  chevron: "M6 3.8 10.2 8 6 12.2",
  link: "m6.6 9.4 2.8-2.8M7.4 4.8l1-1a2.7 2.7 0 0 1 3.8 3.8l-1 1M8.6 11.2l-1 1a2.7 2.7 0 0 1-3.8-3.8l1-1",
  external: "M6.5 3.5h-3v9h9v-3M9 3.2h3.8V7M12.6 3.4l-5 5",
  folder: "M2.2 4.2h4l1.2 1.5h6.4v7H2.2z",
  close: "m4 4 8 8M12 4l-8 8",
  warn: "M8 2.8 14.2 13.2H1.8zM8 6.6v3M8 11.4h.01",
  up: "M8 12.5v-9M4.5 7 8 3.5 11.5 7",
  down: "M8 3.5v9M4.5 9 8 12.5 11.5 9",
  list: "M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01",
  letter: "M2.2 4h11.6v8.2H2.2zM2.4 4.4 8 8.8l5.6-4.4",
  page: "M4 2.5h8v11H4zM6 5.5h4M6 8h4M6 10.5h2.4",
  search: "M7 11.4A4.4 4.4 0 1 0 7 2.6a4.4 4.4 0 0 0 0 8.8ZM10.2 10.2l3.4 3.4",
  check: "m3.2 8.4 3 3 6.6-6.8",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", `icon icon-${name}`);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

/** A time in seconds, in words: "today 18:14", "yesterday 9:05", "21 Dec 19:35", "3 May 2025". */
export function when(seconds) {
  const date = new Date(seconds * 1000), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(date.getFullYear(), date.getMonth(), date.getDate())) / 86400000);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  if (date.getFullYear() !== now.getFullYear()) return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}

/** A button that shows only an icon. `label` is its tooltip and its name for screen readers. */
export function iconButton(name, label, onclick, props = {}) {
  return h("button", { type: "button", title: label, "aria-label": label, onclick, ...props, class: `icon-button ${props.class || ""}` }, icon(name));
}

export function button(label, onclick, props = {}) {
  const { icon: name, ...rest } = props;
  return h("button", { type: "button", onclick, ...rest, class: `button ${props.class || ""}` }, name && icon(name), label);
}

// ---------------------------------------------------------------- popovers and menus

let closeOpen = null;

export function closePopover() {
  closeOpen?.();
}

/** Show `content` next to `anchor` until the user clicks elsewhere or presses Escape. */
export function popover(anchor, content, { kind = "popover", onclose } = {}) {
  closePopover();
  const box = h("div", { class: kind }, content);
  document.body.append(box);
  const at = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = box;
  const below = at.bottom + 6 + height <= innerHeight || at.top < innerHeight / 2;
  box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`;
  box.style.top = `${Math.max(8, below ? Math.min(at.bottom + 6, innerHeight - height - 8) : at.top - height - 6)}px`;
  const returnTo = document.activeElement;

  const close = () => {
    if (closeOpen !== close) return;
    closeOpen = null;
    box.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", escape, true);
    onclose?.();
  };
  const outside = (event) => {
    if (!box.contains(event.target)) close();
  };
  const escape = (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
    close();
    if (returnTo?.isConnected) returnTo.focus();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escape, true);
  closeOpen = close;
  return { box, close };
}

/** items: [{ label, icon, action, danger, disabled, hint }], or null for a dividing line */
export function menu(anchor, items) {
  const buttons = items.map((item) =>
    item
      ? h("button", {
          type: "button", role: "menuitem", disabled: item.disabled, class: item.danger && "danger",
          onclick: () => { opened.close(); item.action(); },
        }, item.icon ? icon(item.icon) : h("span", { class: "icon" }), h("span", null, item.label), item.hint && h("small", null, item.hint))
      : h("hr"));
  const list = h("div", { role: "menu" }, buttons);
  const opened = popover(anchor, list, { kind: "popover menu" });
  const usable = buttons.filter((el) => el.tagName === "BUTTON" && !el.disabled);
  usable[0]?.focus();
  list.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    usable[(usable.indexOf(document.activeElement) + step + usable.length) % usable.length].focus();
  });
}

// ---------------------------------------------------------------- dialogs and messages

/** Ask something. Resolves to the chosen action's value, or null when cancelled. */
export function ask({ title, body, actions }) {
  return new Promise((resolve) => {
    const finish = (answer) => {
      dialog.close();
      dialog.remove();
      resolve(answer);
    };
    const form = h("form", { method: "dialog" },
      h("h2", null, title),
      typeof body === "string" ? h("p", null, body) : body,
      h("div", { class: "dialog-actions" },
        button("Cancel", () => finish(null), { class: "quiet" }),
        actions.map((action, index) =>
          h("button", {
            type: "submit", class: `button ${index === actions.length - 1 ? "primary" : ""}`,
            onclick: (event) => {
              event.preventDefault();
              if (form.reportValidity()) finish(action.value);
            },
          }, action.label))));
    const dialog = h("dialog", { "aria-label": title, oncancel: () => finish(null) }, form);
    document.body.append(dialog);
    dialog.showModal();
    (form.querySelector("input, textarea") || form.querySelector(".primary")).focus();
  });
}

/** A short message at the bottom of the window, optionally with something to click. Returns its element. */
export function toast(message, { action, label, kind = "", lasting = false } = {}) {
  const box = h("div", { class: `toast ${kind}` }, h("span", null, message),
    label && h("button", { type: "button", onclick: () => { box.remove(); action(); } }, label),
    iconButton("close", "Dismiss", () => box.remove()));
  const area = document.getElementById("toasts");
  [...area.children].find((old) => old.textContent === box.textContent)?.remove();
  while (area.childElementCount > 2) area.firstElementChild.remove();
  area.append(box);
  let timer;
  const start = () => { timer = setTimeout(() => box.remove(), kind === "error" || label ? 9000 : 4500); };
  if (lasting) return box;
  box.addEventListener("pointerenter", () => clearTimeout(timer));
  box.addEventListener("pointerleave", start);
  start();
  return box;
}

/** Show a message for as long as something takes. Resolves or fails like `work`. */
export async function during(message, work) {
  const box = toast(message, { lasting: true });
  try {
    return await work;
  } finally {
    box.remove();
  }
}

// ---------------------------------------------------------------- drag and drop

/**
 * Let the user reorder things by their .grip handle.
 *
 * A draggable element has data-sort="kind" and `node`; the element around a list of them has data-list="kind" and
 * `array`. Things can move between lists of the same kind. onDrop(node, fromArray, toArray, index) does the move.
 */
export function sortable(root, scroller, onDrop) {
  root.addEventListener("pointerdown", (down) => {
    const grip = down.target.closest(".grip");
    const item = grip?.closest("[data-sort]");
    if (!item || down.button !== 0) return;
    down.preventDefault();
    const kind = item.dataset.sort;
    const line = h("div", { class: "drop-line" });
    let target = null, moving = false, frame = 0, x = down.clientX, y = down.clientY;

    const place = () => {
      frame = 0;
      const edge = scroller.getBoundingClientRect();
      if (y < edge.top + 50) scroller.scrollTop -= 12;
      else if (y > edge.bottom - 50) scroller.scrollTop += 12;
      let best = Infinity;
      target = null;
      for (const list of root.querySelectorAll(`[data-list="${kind}"]`)) {
        if (item.contains(list) || !list.checkVisibility()) continue;
        const items = [...list.children].filter((el) => el.dataset.sort === kind && el.checkVisibility());
        const spots = items.map((el) => ({ el, at: el.getBoundingClientRect() }));
        const points = spots.map(({ el, at }) => ({ y: at.top, left: at.left, width: at.width, before: el }));
        const last = spots.at(-1)?.at || list.getBoundingClientRect();
        points.push({ y: spots.length ? last.bottom : last.top, left: last.left, width: last.width, before: null });
        for (const point of points) {
          const distance = Math.abs(point.y - y);
          if (distance < best) {
            best = distance;
            target = { list, ...point };
          }
        }
      }
      if (target) Object.assign(line.style, { top: `${target.y - 1}px`, left: `${target.left}px`, width: `${target.width}px` });
      line.hidden = !target;
      if (moving && (y < edge.top + 50 || y > edge.bottom - 50)) frame = requestAnimationFrame(place);
    };
    const move = (event) => {
      x = event.clientX;
      y = event.clientY;
      if (!moving && Math.hypot(x - down.clientX, y - down.clientY) > 4) {
        moving = true;
        item.classList.add("dragging");
        document.body.classList.add("is-dragging");
        document.body.append(line);
      }
      if (moving && !frame) frame = requestAnimationFrame(place);
    };
    const stop = (event) => {
      cancelAnimationFrame(frame);
      item.classList.remove("dragging");
      document.body.classList.remove("is-dragging");
      line.remove();
      for (const [name, handler] of [["pointermove", move], ["pointerup", stop], ["pointercancel", stop], ["keydown", cancel]]) {
        document.removeEventListener(name, handler, true);
      }
      if (!moving) return;
      // The browser may still send a click for this, which would open the handle's menu.
      const swallow = (click) => click.stopPropagation();
      window.addEventListener("click", swallow, true);
      setTimeout(() => window.removeEventListener("click", swallow, true));
      if (event.type !== "pointerup" || !target) return;
      const from = item.parentElement.array, to = target.list.array;
      let index = target.before ? to.indexOf(target.before.node) : to.length;
      if (from === to && from.indexOf(item.node) < index) index -= 1;
      if (from !== to || from.indexOf(item.node) !== index) onDrop(item.node, from, to, index);
    };
    const cancel = (event) => {
      if (event.key === "Escape") stop(event);
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", stop, true);
    document.addEventListener("pointercancel", stop, true);
    document.addEventListener("keydown", cancel, true);
  });
}
