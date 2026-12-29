/* The PDF preview: page images with clickable areas on top of them. */

import { button, h, icon, iconButton } from "./ui.js";

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
const POINT = 96 / 72; // CSS pixels per PDF point at 100%

export class Preview {
  /** onpick(id): an area was clicked. onfix(id): "Show me" was clicked in an error message. */
  constructor({ onpick, onfix, pdfUrl }) {
    this.onpick = onpick;
    this.onfix = onfix;
    this.pdfUrl = () => pdfUrl(this.result.build);
    this.zoom = Number(localStorage.getItem("zoom")) || 0; // 0 = as wide as the pane
    this.result = null;
    this.key = null;
    this.status = h("span", { class: "status", role: "status" });
    this.scale = h("button", { type: "button", class: "scale", title: "Fit the page to the pane", onclick: () => this.setZoom(0) });
    this.zooming = [iconButton("minus", "Zoom out", () => this.step(-1)), this.scale, iconButton("plus", "Zoom in", () => this.step(1))];
    this.openPdf = h("a", { class: "icon-button", target: "_blank", title: "Open the PDF in its own tab, to print it (Ctrl+P)", "aria-label": "Open the PDF" }, icon("external"));
    this.openPdf.addEventListener("click", () => { this.openPdf.href = this.pdfUrl(); });
    // These three are placed by side.js.
    this.tools = h("div", { class: "preview-tools" }, this.status, this.zooming, this.openPdf);
    this.problem = h("div", { class: "problem", role: "alert", hidden: true });
    this.banner = h("div", { class: "banner", hidden: true });
    this.pages = h("div", { class: "pages", tabindex: "0", "aria-label": "Pages" });
    this.pages.addEventListener("wheel", (event) => {
      if (!event.ctrlKey || !this.draws) return;
      event.preventDefault();
      this.step(event.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    this.pages.addEventListener("pointermove", (event) => this.hover(event));
    this.pages.addEventListener("pointerleave", () => this.mark("hover", null));
    this.pages.addEventListener("click", (event) => {
      const box = this.boxAt(event);
      if (box) this.onpick(box.id);
    });
    this.seen = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        target.visible = isIntersecting;
        if (isIntersecting) this.load(target);
      }
    }, { root: this.pages, rootMargin: "300px" });
    new ResizeObserver(() => this.layout()).observe(this.pages);
  }

  // -------------------------------------------------------------- results

  /** Show another PDF until the next change or until the user goes back. `label` says which one it is. */
  peek(result, label, onback) {
    this.show(result);
    this.banner.replaceChildren(h("span", null, label), button("Back to now", onback));
    this.banner.hidden = false;
  }

  /** Show a finished build: { build, pages, boxes, width, height } */
  show(result) {
    this.result = result;
    this.banner.hidden = true;
    this.busy(false);
    this.problem.hidden = true;
    this.pages.classList.remove("outdated");
    for (const el of this.zooming) el.hidden = !this.draws; // the browser's own PDF view has these itself
    if (!this.draws) {
      this.pages.replaceChildren(h("iframe", { src: `/pdf/${result.build}/preview.pdf`, title: "PDF preview" }));
      return;
    }
    const sheets = this.sheets();
    while (sheets.length > result.pages) sheets.pop().remove();
    while (sheets.length < result.pages) {
      const sheet = h("div", { class: "sheet" }, h("img", { alt: `Page ${sheets.length + 1}`, draggable: "false" }));
      this.pages.append(sheet);
      this.seen.observe(sheet);
      sheets.push(sheet);
    }
    for (const sheet of sheets) sheet.style.aspectRatio = `${result.width} / ${result.height}`;
    this.layout();
    this.focus(this.key, false);
  }

  /** The document does not compile. The last good pages stay visible. */
  fail({ message, item, details }) {
    this.busy(false);
    this.pages.classList.add("outdated");
    this.problem.hidden = false;
    this.problem.replaceChildren(
      icon("warn"),
      h("div", null,
        h("strong", null, this.result ? "The preview shows the last version that worked" : "The PDF cannot be made yet"),
        h("p", null, message),
        details && h("details", null, h("summary", null, "What LaTeX said"), h("pre", null, details))),
      item && button("Show me", () => this.onfix(item)));
  }

  clear() {
    this.result = this.key = null;
    this.problem.hidden = this.banner.hidden = true;
    this.pages.classList.remove("outdated");
    this.pages.replaceChildren();
    this.busy(false);
  }

  busy(on) {
    clearTimeout(this.timer);
    const count = this.result?.pages;
    if (on) this.timer = setTimeout(() => { this.status.textContent = "Updating…"; }, 250);
    else this.status.textContent = count ? `${count} ${count === 1 ? "page" : "pages"}` : "";
    this.openPdf.toggleAttribute("inert", !this.result);
  }

  // -------------------------------------------------------------- pages

  sheets() {
    return [...this.pages.querySelectorAll(".sheet")];
  }

  layout() {
    if (!this.result || !this.draws) return;
    const room = this.pages.clientWidth - 40;
    if (room <= 0) return;
    const natural = this.result.width * POINT;
    const width = Math.round(this.zoom ? natural * this.zoom : Math.min(room, natural * 1.5));
    this.scale.textContent = this.zoom ? `${Math.round(this.zoom * 100)}%` : "Fit";
    this.current = width / natural;
    for (const sheet of this.sheets()) {
      sheet.style.width = `${width}px`;
      if (sheet.visible) this.load(sheet);
    }
  }

  setZoom(zoom) {
    this.zoom = zoom;
    localStorage.setItem("zoom", zoom);
    this.layout();
  }

  step(direction) {
    const next = direction > 0 ? ZOOMS.find((zoom) => zoom > this.current + 0.02) : ZOOMS.findLast((zoom) => zoom < this.current - 0.02);
    if (next) this.setZoom(next);
  }

  /** Fetch the picture of a page, and swap it in once it is there so nothing flickers. */
  load(sheet) {
    const url = `/page/${this.result.build}/${this.sheets().indexOf(sheet) + 1}`;
    if (sheet.wanted === url) return;
    sheet.wanted = url;
    const image = new Image();
    image.onload = () => {
      if (sheet.wanted === url) sheet.querySelector("img").src = url;
    };
    image.onerror = () => {
      if (sheet.wanted === url) sheet.wanted = null;
    };
    image.src = url;
  }

  // -------------------------------------------------------------- areas

  boxAt(event) {
    const sheet = event.target.closest(".sheet");
    if (!sheet || !this.result || !this.banner.hidden) return null;
    const page = this.sheets().indexOf(sheet) + 1;
    const at = sheet.getBoundingClientRect();
    const x = (event.clientX - at.left) / at.width, y = (event.clientY - at.top) / at.height, slack = 2 / at.height;
    // Boxes are sorted from large to small, so the last hit is the most specific one.
    return this.result.boxes.findLast((box) =>
      box.page === page && x >= box.x && x <= box.x + box.w && y >= box.y - slack && y <= box.y + box.h + slack);
  }

  hover(event) {
    const box = this.boxAt(event);
    this.pages.classList.toggle("can-pick", Boolean(box));
    this.mark("hover", box?.id);
  }

  /** Draw a frame around everything an item prints. */
  mark(kind, id) {
    if (kind === "hover" && this.hovered === id) return null;
    if (kind === "hover") this.hovered = id;
    for (const el of this.pages.querySelectorAll(`.mark.${kind}`)) el.remove();
    const marks = [];
    for (const box of (id && this.result?.boxes) || []) {
      if (box.id !== id) continue;
      const el = h("div", { class: `mark ${kind}` });
      Object.assign(el.style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
      this.sheets()[box.page - 1]?.append(el);
      marks.push(el);
    }
    return marks;
  }

  /** Frame what is being edited, and scroll to it unless that is where the user came from. */
  focus(key, scroll = true) {
    this.key = key;
    if (!this.draws || !this.banner.hidden) return;
    const names = key ? [key, key.replace(/\.(text|title|url)$/, "")] : [];
    const name = names.find((candidate) => this.result?.boxes.some((box) => box.id === candidate));
    const [first] = this.mark("active", name) || [];
    if (!first || !scroll) return;
    const at = first.getBoundingClientRect(), pane = this.pages.getBoundingClientRect();
    if (at.top < pane.top + 30 || at.bottom > pane.bottom - 30) {
      this.pages.scrollTo({ top: this.pages.scrollTop + at.top - pane.top - pane.height / 3, behavior: "smooth" });
    }
  }
}
