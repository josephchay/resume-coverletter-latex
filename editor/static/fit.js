/* Making a document fit on a number of pages by trying: each try is a real PDF. */

import { MILLIMETRES, UNIT } from "./doc.js";

/**
 * The smallest number of steps after which the document has at most `pages` pages.
 *
 * `take(doc, count)` changes a copy of the document by the first `count` of `most` steps. `tell(done, all)` is called
 * while it works. Returns { count, pages }: `count` is `most` when even all steps are not enough.
 */
export async function fewestSteps(app, { most, pages, take, tell }) {
  const { session } = app;
  const tries = Math.ceil(Math.log2(most + 1)) + 1;
  let done = 0;
  const pagesWith = async (count) => {
    tell?.(done, tries);
    const doc = structuredClone(session.doc);
    take(doc, count);
    const result = await app.api("preview", { path: session.path || session.key, rev: session.rev, doc, aside: " fit" });
    done += 1;
    return result.pages;
  };
  let reached = await pagesWith(most);
  if (reached > pages) return { count: most, pages: reached };
  let low = 0, high = most; // `high` steps are enough, fewer than `low` are not
  while (low < high) {
    const middle = Math.floor((low + high) / 2), now = await pagesWith(middle);
    if (now <= pages) [high, reached] = [middle, now];
    else low = middle + 1;
  }
  return { count: high, pages: reached };
}

// ---------------------------------------------------------------- tighter spacing

const TIGHT = { sectionabove: 2, sectionbelow: 1, bulletgap: 0.2, paragraphgap: 1.5 }; // the least that still reads well, in millimetres
const MARGINS = { top: 13, bottom: 13, left: 15, right: 15 };
const ENTRY_GAP = 1;
const HALF = 5; // steps for the spacing, and as many for the margins; each point of text size above 10 is one more

/** How many steps `tighten` has for a document. */
export const stepsOf = (doc) => 2 * HALF + Math.max(0, parseInt(doc.setup.size || "10") - 10);

/** Tighten a document by the first `count` steps: first the spacing, then the margins, then the size of the text. */
export function tighten(doc, count) {
  const { setup } = doc;
  const spacing = Math.min(count / HALF, 1), margins = Math.min(Math.max(count / HALF - 1, 0), 1);
  for (const [limits, share] of [[TIGHT, spacing], [MARGINS, margins]]) {
    for (const [name, limit] of Object.entries(limits)) if (setup[name]) setup[name] = towards(setup[name], limit, share);
  }
  if (Number(setup.stretch) > 1) setup.stretch = String(Number((setup.stretch - (setup.stretch - 1) * spacing).toFixed(2)));
  for (const item of (doc.sections || []).flatMap((section) => section.items)) {
    for (const node of [item, ...(item.paras || [])]) if (node.gap) node.gap = towards(node.gap, ENTRY_GAP, spacing);
  }
  const smaller = Math.max(0, count - 2 * HALF);
  if (smaller) setup.size = `${Math.max(10, parseInt(setup.size) - smaller)}pt`;
}

/** A length on the way from what it is to `limit` millimetres, in its own unit. It never grows. */
function towards(length, limit, share) {
  const [, amount, unit] = length.match(UNIT) || [];
  const now = Number(amount) * MILLIMETRES[unit];
  if (!(now > limit) || !share) return length;
  return `${Number(((now + (limit - now) * share) / MILLIMETRES[unit]).toFixed(unit === "cm" || unit === "in" ? 2 : 1))}${unit}`;
}
