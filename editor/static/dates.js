/* Reading the dates of a resume, such as "19th Sep 2026", "March 2023 – 12th June 2023" or "Oct 2025 – present". */

export const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const SHORT = LONG.map((month) => month.slice(0, 3));
const DATE_RE = /(?:\b(\d{1,2})(?:st|nd|rd|th)?\s+)?\b([a-z]{3,9})\.?,?\s+(\d{4})\b|\b((?:19|20)\d{2})\b|\b(present|now|today|ongoing|current)\b/giu;
const RANGE_RE = /^(\s*)([–—-]|to|until|till)(\s*)$/i;

/** A day as a number that can be compared. */
const day = (year, month, date) => year * 400 + month * 32 + date;
const monthOf = (word) => {
  const name = word.toLowerCase();
  return name === "sept" ? 8 : LONG.findIndex((month) => month.toLowerCase().startsWith(name) && name.length >= 3);
};

export const dayOf = (date) => day(date.getFullYear(), date.getMonth(), date.getDate());

/**
 * Every date in a text: [{ start, end, at, to, month, dash }]. `start` and `end` are the first and last day it covers
 * (Infinity for "present"), `at` and `to` its place in the text, `month` the name of a month as it is written: [{ text,
 * at, index }], `dash` what stands between the two sides of a range: { text, at, to }.
 */
export function readDates(text) {
  const points = [];
  for (const m of text.matchAll(DATE_RE)) {
    const [all, date, word, year, onlyYear, now] = m;
    if (now) points.push({ start: Infinity, end: Infinity, at: m.index, to: m.index + all.length, month: [] });
    else if (onlyYear) points.push({ start: day(+onlyYear, 0, 1), end: day(+onlyYear, 11, 31), at: m.index, to: m.index + all.length, month: [] });
    else {
      const index = monthOf(word);
      const at = index < 0 ? text.indexOf(year, m.index + all.length - 4) : m.index;
      const month = index < 0 ? [] : [{ text: word, at: m.index + all.indexOf(word), index }];
      points.push(index < 0
        ? { start: day(+year, 0, 1), end: day(+year, 11, 31), at, to: at + 4, month }
        : { start: day(+year, index, +date || 1), end: day(+year, index, +date || 31), at, to: m.index + all.length, month });
    }
  }
  const dates = [];
  for (let i = 0; i < points.length; i += 1) {
    const from = points[i], to = points[i + 1];
    const between = to && RANGE_RE.exec(text.slice(from.to, to.at));
    if (!between) {
      dates.push(from);
      continue;
    }
    dates.push({ start: from.start, end: to.end, at: from.at, to: to.to, month: [...from.month, ...to.month], dash: { text: between[0], at: from.to, to: to.at } });
    i += 1;
  }
  return dates;
}

/** The whole time a text covers: { start, end }, or null without a date. */
export function span(text) {
  const dates = readDates(text);
  return dates.length ? { start: Math.min(...dates.map((date) => date.start)), end: Math.max(...dates.map((date) => date.end)) } : null;
}

/** Compare two time spans, newest first. What has no date stays where it is. */
export const newestFirst = (a, b) => (a && b ? compare(b.end, a.end) || compare(b.start, a.start) : 0);
const compare = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
