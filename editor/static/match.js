/*
 * What a job ad asks for, and where a document says it. This only compares words; nothing is sent anywhere.
 *
 * A term is
 *   { name, known, count, looks }
 *
 * `known` is true for skills and tools with a name (from skills.txt or the user's own lists), false for a word the ad
 * keeps repeating. `count` is how often the ad says it, and `looks` finds it in a text.
 */

import { fieldsOf, linksIn, textOf } from "./doc.js";

const SKIPPED = new Set(["address", "contact", "name", "date"]); // fields that say nothing about skills
const MOST_WORDS = 15; // repeated words that are listed
const LONGEST_NAME = 4; // words in an item of a list like "Stack: Python, PyTorch"

// Names that are also ordinary English words only count when they are written like a name.
const WORDS_TOO = new Set(["Swift", "Rust", "Ruby", "Dart", "Less", "Express", "Spring", "React", "Flask", "Unity", "Excel", "Notion",
  "Slack", "Sketch", "Jest", "Cypress", "Julia", "Composer", "Spark", "Eclipse", "Blender", "Bash", "Oracle", "Suno", "Electron", "Scala", "Perl",
  "Prettier", "Yarn", "Babel", "Rails", "Vue", "Redux", "Postman", "Swagger", "Looker", "Canva", "Trello", "Xero", "Vagrant", "Apache"]);
// These are so short that they also have to stand in a list or after a word like "in".
const LETTERS_TOO = new Set(["C", "R", "Go"]);

// Words that say nothing about a job, many of them because every ad uses them.
const EMPTY = new Set(`a about above across after again all also am an and any are as at be because been before being below best between both but by
can could did do does doing down during each either else etc even ever every few for from further get give given go good great had has have having he
her here him his how i if in into is it its itself just keep know let like little ll made make makes many may me might more most much must my need new no nor not
now of off often on once one only or other our out over own per please re same see she should since so some such than that the their them then there
these they this those through to together too two under until up upon us use used using very via want was way we well were what when where which while
who whom why will with within without would year years yes yet you your yours
ability able accept according additional address advantage age agency ago apply applicant applicants application applications around ask available based basis
become begin behind believe benefit benefits big bonus bring candidate candidates career careers cent click close closely closing come comfortable commensurate
committed companies company competitive complete consider considered contact contract cover current currently cv date day days deadline degree description desire
desired detail details different disability diverse diversity driven duties duty dynamic eg email employee employees employer employment encourage
ensure enjoy environment equal equivalent essential etc every exciting expect expected experience experienced expertise familiar familiarity fast field
find first five flexible flexibility following full fully gender group grow growth hands help high highly hiring hour hours ideal ie immediate important include
includes including individual individuals industry information interest interested interview join job jobs key kind knowledge large last leading learn level life
location long look looking love main major manner member members minimum mission month monthly months monday friday months national nationality needed needs next nice number offer
offers office open opportunity opportunities option order organisation organisations organization organizations orientation origin others outside part
participate passion passionate pay people perks permanent person personal place plus point position positions positive possess possible preferable preferably
preferred proficiency proficient proven provide provided provides providing qualification qualifications qualified quickly race range receive regular related relevant religion remote
report reporting request require required requirement requirements requires responsibilities responsible responsibility resume return right role roles
salary schedule search second seek seeking self send service set sex shall share short show similar site skill skills small solid sound special
staff start state status strong submit success successful such support take team teams tell term terms thing things think three time times today top total
toward towards travel type understand understanding unique unit up us vacancy various view visit website week weekly weeks welcome willing willingness work worked working
workplace works world write writing written www com http https`.split(/\s+/));

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Finds a name in a text, whether it is written with spaces or hyphens, in the singular or plural. `exact`: only with these capitals. */
function lookFor(form, exact = WORDS_TOO.has(form)) {
  if (LETTERS_TOO.has(form)) {
    return new RegExp(`(?<=^\\s*|[,/(|•·;:]\\s*|(?<![\\p{L}\\p{N}])(?:in|with|and|or|using|like|as|&)\\s+)${form}(?=\\s*(?:$|[,/)|.;•·])|\\s+(?:and|or|&|programming|language|developer|development)(?!\\p{L}))`, "gmu");
  }
  const plural = /[\p{L}]{4}$/u.test(form) ? "(?:s|es)?" : "";
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped(form).replace(/[\s-]+/g, "[\\s-]+")}${plural}(?![\\p{L}\\p{N}_+#])`, exact ? "gu" : "giu");
}

/** What several forms of a word begin with: "managing", "manages" and "management" all give "manag". */
function stem(word) {
  const short = word.replace(/['’]s$/, "").replace(/ies$/, "y").replace(/(?:ements?|ments?|ing|ed|es|s)$/, (end, at) => (at > 3 ? "" : end));
  return short.length > 4 ? short.replace(/([^aeiouls])\1$/, "$1").replace(/[ey]$/, "") : short;
}
const lookForStem = (start) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(start)}${start.length > 4 ? "\\p{L}{0,6}" : "(?:s|es|ed|ing)?"}(?!\\p{L})`, "giu");

/** The items of lists such as keywords, "Stack: Python, PyTorch" and "Frontend (HTML, React)". */
export function listedIn(doc) {
  const found = new Map();
  for (const field of fieldsOf(doc)) {
    if ((field.kind !== "tagline" && field.kind !== "bullet") || linksIn(field.owner[field.prop]).length) continue;
    const text = textOf(field).replace(/^[^:(,]{2,40}:\s/, "");
    const items = text.split(/[,;()]/).map((item) => item.replace(/^\s*(?:and|or)\s|[\s.]+$/g, "").trim()).filter((item) => /\p{L}/u.test(item));
    if (items.length < 2 || items.some((item) => item.split(/\s+/).length > LONGEST_NAME)) continue;
    for (const item of items) if (item.length > 2 && !EMPTY.has(item.toLowerCase())) found.set(item.toLowerCase(), item);
  }
  return [...found.values()];
}

/** The terms in an ad, the most important first. `names` comes from readNames(), `own` from listedIn(), `company` is left out. */
export function termsOf(ad, { names, own = [], company = "" }) {
  const listed = new Set(names.all.flatMap(({ forms }) => forms.map((form) => form.toLowerCase())));
  const wanted = [...names.all, ...own.filter((name) => !listed.has(name.toLowerCase())).map((name) => ({ name, forms: [name], own: true }))];
  const simple = (text) => text.toLowerCase().replace(/[\s-]+/g, " "), all = simple(ad);
  const places = wanted.filter(({ forms }) => forms.some((form) => all.includes(simple(form)))).flatMap(({ name, forms, own: mine }) => {
    // A single word from the user's lists, such as "Design", may be just a word in the ad.
    const looks = forms.map((form) => lookFor(form, WORDS_TOO.has(form) || (mine && !form.includes(" "))));
    return looks.flatMap((look) => [...ad.matchAll(look)].map((m) => ({ name, looks, start: m.index, end: m.index + m[0].length })));
  }).sort((a, b) => b.end - b.start - (a.end - a.start));
  // "React Native" is not also "React".
  const taken = new Uint8Array(ad.length), found = new Map();
  for (const { name, looks, start, end } of places) {
    if (taken.subarray(start, end).some(Boolean)) continue;
    taken.fill(1, start, end);
    const term = found.get(name) || { name, known: true, count: 0, at: start, looks };
    term.count += 1;
    term.at = Math.min(term.at, start);
    found.set(name, term);
  }
  const rest = [...ad].length === ad.length ? [...ad].map((letter, index) => (taken[index] ? "|" : letter)).join("") : ad;
  const named = [...found.values()].sort((a, b) => b.count - a.count || a.at - b.at);
  return [...named, ...repeated(rest, company)];
}

/** The words that an ad says more than once. */
function repeated(text, company) {
  const ours = new Set((company.toLowerCase().match(/\p{L}+/gu) || []).map(stem));
  const groups = new Map();
  for (const [word] of text.matchAll(/(?<![\p{L}\p{N}@.])\p{L}[\p{L}’'-]*\p{L}(?![\p{L}\p{N}@])/gu)) {
    const plain = word.toLowerCase(), key = stem(plain);
    if (key.length < 4 || EMPTY.has(plain) || EMPTY.has(key) || ours.has(key)) continue;
    const group = groups.get(key) || { forms: new Map(), count: 0 };
    group.count += 1;
    group.forms.set(plain, (group.forms.get(plain) || 0) + 1);
    groups.set(key, group);
  }
  return [...groups].filter(([, { count }]) => count > 1).sort(([, a], [, b]) => b.count - a.count).slice(0, MOST_WORDS)
    .map(([key, { forms, count }]) => ({ name: [...forms].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0], known: false, count, looks: [lookForStem(key)] }));
}

/** Where a document says each term: a Map of term -> [{ field, start, end, hidden }]. */
export function placesOf(terms, doc) {
  const texts = [];
  let all = "";
  for (const field of fieldsOf(doc)) {
    if (SKIPPED.has(field.kind)) continue;
    const text = textOf(field);
    texts.push({ field, from: all.length, printed: field.hidden ? "" : textOf(field, true) });
    all += `${text}\n`;
  }
  return new Map(terms.map((term) => {
    let at = 0;
    const found = term.looks.flatMap((look) => [...all.matchAll(look)]).sort((a, b) => a.index - b.index).map((m) => {
      while (texts[at + 1]?.from <= m.index) at += 1;
      const { field, from, printed } = texts[at], start = m.index - from, end = start + m[0].length;
      return { field, start, end, hidden: printed.slice(start, end) !== m[0] };
    });
    return [term, found];
  }));
}

/** The entries of a resume, those that say most of what the ad asks for first: [{ section, item, terms, score }]. */
export function entriesByFit(doc, places) {
  const entries = doc.sections.flatMap((section) => section.items.filter((item) => item.kind === "entry").map((item) => ({ section, item, terms: [], score: 0 })));
  const of = new Map(entries.map((entry) => [entry.item, entry]));
  for (const [term, where] of places) {
    // What is hidden inside an entry stays hidden when the entry is shown, so it does not count.
    for (const item of new Set(where.filter(({ field }) => !field.folded).map(({ field }) => field.item))) {
      const entry = of.get(item);
      if (!entry) continue;
      entry.terms.push(term);
      entry.score += term.known ? 1 + Math.min(term.count, 4) / 4 : 0.25;
    }
  }
  return entries.sort((a, b) => b.score - a.score);
}
