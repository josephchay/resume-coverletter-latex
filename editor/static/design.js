/* The "Design" card: paper, margins, font, spacing, headings and footer of the whole document. */

import { button, h, toast } from "./ui.js";
import { card, labelled } from "./form.js";
import { nameOf } from "./files.js";
import { SETUP, UNIT } from "./doc.js";
import { fewestSteps, stepsOf, tighten } from "./fit.js";

const SERIFS = [["lmodern", "Latin Modern"], ["times", "Times"], ["palatino", "Palatino"], ["schoolbook", "Century Schoolbook"], ["bookman", "Bookman"]];
const PLAIN = [["sans", "Latin Modern Sans"], ["helvetica", "Helvetica"], ["avantgarde", "Avant Garde"], ["fira", "Fira Sans"]];
const LOOKS = { // several settings with one click; what a file does not have, or a font that is not installed, is left out
  Classic: { font: "lmodern", headsize: "large", headcolor: "text", headrule: "yes", bullet: "circle" },
  Modern: { font: "fira", headsize: "large", headcolor: "accent", headrule: "no", bullet: "dot" },
  Formal: { font: "times", headsize: "large", headcolor: "text", headrule: "yes", bullet: "dot" },
  Book: { font: "palatino", headsize: "larger", headcolor: "accent", headrule: "yes", bullet: "dash" },
};
const FINEST = { top: 1, bottom: 1, left: 1, right: 1, entryright: 2, bulletgap: 0.2 }; // steps of the arrows in mm; 0.5 for the rest

export function designCard(app) {
  const { setup } = app.session.doc;
  const use = (values) => app.edit(() => Object.assign(setup, values));
  const store = (name, value) => {
    setup[name] = value;
    app.typed(`setup.${name}`);
  };
  const select = (name, groups) => h("select", { onchange: (event) => store(name, event.target.value) }, groups.map((entry) => {
    const option = ([value, text]) => h("option", { value, selected: setup[name] === value }, text);
    return Array.isArray(entry[1]) ? h("optgroup", { label: entry[0] }, entry[1].map(option)) : option(entry);
  }));
  const choice = (name, options, hint) => name in setup && labelled(SETUP[name], select(name, options), hint);
  const tick = (name, label) => name in setup && h("label", { class: "check" }, h("input", {
    type: "checkbox", checked: setup[name] === "yes", onchange: (event) => store(name, event.target.checked ? "yes" : "no"),
  }), label);
  const number = (name, more) => {
    const first = setup[name], [, amount, unit = ""] = first.match(UNIT) || [];
    if (amount === undefined) return null;
    const input = h("input", {
      type: "number", min: "0", max: "300", value: Number(amount), ...more,
      oninput: () => {
        const valid = input.value !== "" && Number(input.value) >= Number(input.min) && Number(input.value) <= Number(input.max);
        input.setAttribute("aria-invalid", String(!valid));
        // The same number goes back into the file the way it was written there.
        if (valid) store(name, Number(input.value) === Number(amount) ? first : `${Number(Number(input.value).toFixed(3))}${unit}`);
      },
    });
    return h("span", { class: "measure" }, input, unit && h("i", null, unit));
  };
  const length = (name, hint) => {
    if (!(name in setup)) return null;
    const step = (FINEST[name] || 0.5) * ({ cm: 0.1, in: 0.05, pt: 2, em: 0.2, ex: 0.4 }[setup[name].match(UNIT)?.[2]] || 1);
    return labelled(SETUP[name], number(name, { step: Number(step.toFixed(2)) }), hint);
  };
  const colors = Object.keys(setup.colors).map((name) => labelled(SETUP[name] || name, h("input", {
    type: "color", value: setup.colors[name],
    oninput: (event) => {
      setup.colors[name] = event.target.value;
      app.typed(`setup.${name}`);
    },
  })));
  const group = (title, ...content) => {
    const some = content.flat().filter(Boolean);
    return some.length > 0 && h("fieldset", { class: "group" }, h("legend", null, title), h("div", { class: "grid" }, some));
  };
  const here = (fonts) => fonts.filter(([name]) => app.files.fonts?.includes(name) || setup.font === name);
  const entries = app.session.kind === "resume";
  return card(app, "setup", "Design",
    h("div", { class: "row looks" }, "headrule" in setup && looks(app, use), sameAs(app, use)),
    group("Page", choice("paper", [["a4paper", "A4"], ["letterpaper", "US Letter"]]), length("top"), length("bottom"), length("left"), length("right")),
    group("Text",
      choice("font", [["With serifs", here(SERIFS)], ["Without serifs", here(PLAIN)]]),
      choice("size", [["10pt", "10 pt"], ["11pt", "11 pt"], ["12pt", "12 pt"]]),
      "stretch" in setup && labelled(SETUP.stretch, number("stretch", { min: "0.8", max: "3", step: "0.05" })),
      length("paragraphgap"), colors),
    group("Section titles",
      choice("headsize", [["normal", "Like the text"], ["large", "Large"], ["larger", "Larger"]]),
      choice("headcolor", [["text", "Like the text"], ["accent", "Accent colour"]]),
      length("sectionabove"), length("sectionbelow"), tick("headrule", "Line below")),
    group(entries ? "Entries" : "Lists",
      choice("bullet", [["circle", "○  Circle"], ["dot", "•  Dot"], ["dash", "–  Dash"]]),
      length("bulletgap"), length("entryright"), tick("linkarrow", "Arrow after links")),
    group("Footer",
      choice("pagenumber", [["number", "1"], ["of", "1 / 8"], ["no", "None"]]), tick("footername", "Full name in the middle")),
    fitRow(app));
}

function looks(app, use) {
  const { setup } = app.session.doc;
  const parts = (look) => Object.fromEntries(Object.entries(look).filter(([name, value]) => name in setup && (name !== "font" || app.files.fonts?.includes(value))));
  return h("span", { class: "look-list" }, "Look:", Object.entries(LOOKS).map(([name, look]) => {
    const values = parts(look), on = Object.entries(values).every(([key, value]) => setup[key] === value);
    return button(name, () => use(values), { class: `quiet ${on ? "is-on" : ""}`, "aria-pressed": String(on) });
  }));
}

/** "Same design as…": the settings of another resume or letter. */
function sameAs(app, use) {
  const { session, files } = app;
  const { setup } = session.doc;
  const others = (session.kind === "resume" ? files.resumes : [...files.letters, ...files.templates]).filter(({ path }) => path !== session.path);
  if (!others.length) return null;
  const select = h("select", {
    "aria-label": "Take the design of another document",
    onchange: async () => {
      const { value } = select;
      select.value = "";
      try {
        const other = (await app.api(`open?path=${encodeURIComponent(value)}`)).doc.setup;
        if (session !== app.session) return;
        const common = (from, to) => Object.fromEntries(Object.entries(from).filter(([name, one]) => name in to && typeof one === "string"));
        use({ ...common(other, setup), colors: { ...setup.colors, ...common(other.colors, setup.colors) } });
        app.undoToast(`Same design as “${nameOf(value)}” now`);
      } catch (problem) {
        toast(problem.message, { kind: "error" });
      }
    },
  }, h("option", { value: "" }, "Same design as…"), others.map(({ path }) => h("option", { value: path }, nameOf(path))));
  return select;
}

/** A new preview can have another number of pages. */
export function refreshFit(app, form) {
  const row = form.querySelector(".fit");
  if (row && row.dataset.pages !== String(app.session.preview?.pages) && !row.querySelector(":disabled")) row.replaceWith(fitRow(app));
}

/** "Fit on 1 page": makes the spacing, then the margins, then the text smaller, as little as possible. */
function fitRow(app) {
  const { session } = app;
  const now = session.preview?.pages, dataset = { pages: String(now) };
  if (!now || now < 2) return h("p", { class: "fit", dataset }, now && h("small", null, "It fits on one page."));
  const size = (count) => `${count} ${count === 1 ? "page" : "pages"}`;
  const pages = h("select", { "aria-label": "Pages" }, Array.from({ length: now - 1 }, (_, index) => h("option", { value: now - 1 - index }, size(now - 1 - index))));
  const go = button("Fit on", async () => {
    const goal = Number(pages.value), before = session.now, most = stepsOf(session.doc);
    try {
      go.disabled = true;
      const { count, pages: reached } = await fewestSteps(app, { most, pages: goal, take: tighten, tell: (done, all) => { go.textContent = `Trying… ${done + 1} of ${all}`; } });
      if (session !== app.session || session.now !== before) return toast("You changed something meanwhile, so the design stays as it is.");
      if (reached > goal) {
        toast(`Even with tight spacing and margins it has ${size(reached)}. ${session.kind === "resume" ? "Hiding what matters least helps more." : "Shortening the text helps more."}`,
          { label: "Make it tight anyway", action: () => { if (session === app.session) app.edit(() => tighten(session.doc, most)); } });
      } else {
        app.edit(() => tighten(session.doc, count));
        app.undoToast(`${size(reached)} now, with tighter spacing${count > most / 2 ? " and margins" : ""}`);
      }
    } catch (problem) {
      toast(problem.message, { kind: "error" });
    }
    [go.disabled, go.textContent] = [false, "Fit on"];
  });
  return h("p", { class: "fit", dataset }, h("span", { class: "shorten" }, go, pages), h("small", null, "Makes the spacing tighter, then the margins, and only as much as needed."));
}
