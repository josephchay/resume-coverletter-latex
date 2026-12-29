/*
 * Checks the parts of the page that work on a document without showing it. test_editor.py runs this with the documents of
 * the project as input: { "rs.tex": doc, … }.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare } from "./static/compare.js";
import { check, readNames } from "./static/check.js";
import { readDates, span } from "./static/dates.js";
import { UNIT, MILLIMETRES, fieldsOf, findIn, printedFields, replaceMatches } from "./static/doc.js";
import { stepsOf, tighten } from "./static/fit.js";
import { listedIn, placesOf, termsOf } from "./static/match.js";
import { asText } from "./static/plaintext.js";

const documents = JSON.parse(readFileSync(0, "utf8"));
const names = readNames(readFileSync(new URL("./static/skills.txt", import.meta.url), "utf8"));
let count = 0;
const newId = () => `x${(count += 1)}`;
const bare = (doc) => JSON.stringify(doc, (key, value) => (["id", "anchor"].includes(key) ? undefined : value));
const lists = (node) => ["sections", "items", "bullets", "sub", "paras"].flatMap((key) => (node[key]?.length ? [node[key], ...node[key].flatMap(lists)] : []));

/** A few changes that are the same every time. */
function edited(doc, seed) {
  const copy = structuredClone(doc);
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  for (let turn = 0; turn < 4; turn += 1) {
    const list = pick(lists(copy)), node = pick(list);
    pick([
      () => { node.hidden = !node.hidden; },
      () => { if (list.length > 1) list.splice(list.indexOf(node), 1); },
      () => { list.push(...list.splice(list.indexOf(node), 1)); },
      () => { if (node.text) node.text = ["Fed ", { t: "b", c: ["otters"] }, " twice a day."]; },
      () => { if (node.title) node.title = ["Otter feeder"]; },
      () => { if (copy.signature) copy.signature.hidden = !copy.signature.hidden; },
    ])();
  }
  return copy;
}

const tests = {
  "taking back every difference gives the old document"(doc) {
    assert.equal(compare(doc, structuredClone(doc), newId).length, 0);
    for (let seed = 1; seed <= 12; seed += 1) {
      const now = edited(doc, seed);
      for (let left = compare(doc, now, newId), turn = 0; left.length; left = compare(doc, now, newId), turn += 1) {
        assert.ok(turn < 300, `the differences never end (seed ${seed})`);
        left[0].undo();
      }
      assert.equal(bare(now), bare(doc), `seed ${seed}`);
    }
  },

  "replacing changes every match and nothing else"(doc) {
    const now = structuredClone(doc), found = findIn(now, "the");
    replaceMatches(found, "~otter~");
    assert.equal(findIn(now, "~otter~").length, found.length);
    assert.equal(findIn(now, "the").length, 0);
    replaceMatches(findIn(now, "~otter~"), "the");
    assert.equal(findIn(now, "the").length, found.length);
  },

  "searching ignores upper and lower case unless asked"(doc) {
    const now = structuredClone(doc), { owner, prop } = printedFields(now).find(({ kind }) => ["bullet", "paragraph"].includes(kind));
    owner[prop] = ["Otterly, OTTERLY and otterlys"];
    assert.deepEqual([{}, { matchCase: true }, { wholeWords: true }].map((how) => findIn(now, "otterly", how).length), [3, 1, 2]);
  },

  "tightening never makes anything larger"(doc) {
    const size = (length) => { const [, number, unit] = length.match(UNIT); return number * MILLIMETRES[unit]; };
    const steps = Array.from({ length: stepsOf(doc) + 1 }, (_, number) => { const copy = structuredClone(doc); tighten(copy, number); return copy; });
    assert.equal(bare(steps[0]), bare(doc));
    for (const name of ["top", "left", "sectionabove", "bulletgap", "paragraphgap", "size"]) {
      if (!(name in doc.setup)) continue;
      const sizes = steps.map(({ setup }) => size(setup[name]));
      sizes.reduce((before, now) => { assert.ok(now <= before + 1e-6, `${name}: ${sizes}`); return now; });
    }
  },

  "the check finds a misspelled word and a doubled word"(doc) {
    const now = structuredClone(doc), { owner, prop } = printedFields(now).find(({ kind }) => ["bullet", "paragraph"].includes(kind));
    owner[prop] = ["I invovled the the otters."];
    const context = { names, spelling: { wrong: { invovled: ["involved"] }, regional: {} }, missing: [], images: [], others: [], contact: {}, ignored: new Set(), today: new Date(2027, 0, 1) };
    const said = check(now, context).map(({ text }) => text).join("\n");
    assert.match(said, /invovled/);
    assert.match(said, /the the/);
  },

  "an ad is compared with the document"(doc) {
    const terms = termsOf("We need Python and Kubernetes. Python is a must. You feed otters.", { names, own: doc.kind === "resume" ? listedIn(doc) : [], company: "River Zoo" });
    assert.ok(["Python", "Kubernetes"].every((name) => terms.some((term) => term.name === name)));
    const now = structuredClone(doc), { owner, prop } = printedFields(now).find(({ kind }) => ["bullet", "paragraph"].includes(kind));
    owner[prop] = ["Kubernetes for otters"];
    assert.ok(placesOf(terms, now).get(terms.find(({ name }) => name === "Kubernetes")).some(({ hidden }) => !hidden));
  },

  "the plain text has no LaTeX in it"(doc) {
    const text = asText(doc);
    assert.ok(text.length > 200);
    assert.doesNotMatch(text, /\\[a-z]+|[{}]|undefined|\[object|\S {2,}\S/);
  },

  "every field has a key of its own"(doc) {
    const keys = fieldsOf(doc).filter(({ note }) => note == null).map(({ key }) => key);
    assert.deepEqual(keys.filter((key, at) => keys.indexOf(key) !== at), []);
  },
};

const failed = [];
for (const [name, doc] of Object.entries(documents)) {
  for (const [title, test] of Object.entries(tests)) {
    try {
      test(doc);
    } catch (problem) {
      failed.push(`${name}: ${title}\n  ${String(problem.message).slice(0, 600)}`);
    }
  }
}
try {
  assert.deepEqual(["March 2023 – 12th June 2023", "Sep 2024, Nov 2026", "soon"].map((text) => readDates(text).length), [1, 2, 0]);
  assert.ok(span("Sep 2025 – present").end > span("Jan 2011 - Sep 2016").end);
} catch (problem) {
  failed.push(`dates\n  ${problem.message}`);
}
if (failed.length) {
  console.error(failed.join("\n"));
  process.exitCode = 1;
}
