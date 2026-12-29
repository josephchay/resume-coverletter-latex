/* The job applications the user keeps track of, and the job ad that is being worked on. */

import { plain } from "./rich.js";

export const STATUS = {
  preparing: "Preparing", applied: "Applied", interview: "Interview", offer: "Offer", accepted: "Accepted", rejected: "Rejected", withdrawn: "Withdrawn",
};
export const CLOSED = ["accepted", "rejected", "withdrawn"];

const EMPTY = { text: "", link: "", company: "", role: "", deadline: "", street: "", city: "", industry: "" };

/** What the server found in an ad, as facts about an application: only the best guess for each. */
export function factsOf({ text, link, deadline, found }) {
  const best = (name) => found[name]?.[0]?.[0] || "";
  return {
    text, link, deadline, company: best("companyname"), role: best("senderrole"),
    street: best("recipientaddress"), city: best("recipientcity"), industry: best("companyindustry"),
  };
}

/** The other way round: what is known about a job, as suggestions for the details of a letter. */
export function suggestionsFrom(job) {
  const pairs = { companyname: job.company, senderrole: job.role, recipientaddress: job.street, recipientcity: job.city, companyindustry: job.industry };
  return Object.fromEntries(Object.entries(pairs).filter(([, value]) => value).map(([name, value]) => [name, [[value, "from your applications"]]]));
}

/** What has to be done next for an application, and when: { what, date, days }, or null. */
export function dueOf({ status, deadline, next, nextdate }) {
  if (CLOSED.includes(status)) return null;
  const dates = [nextdate && { what: next || "Next step", date: nextdate }, deadline && status === "preparing" && { what: "Apply", date: deadline }].filter(Boolean);
  const first = dates.sort((a, b) => (a.date < b.date ? -1 : 1))[0];
  return first ? { ...first, days: daysUntil(first.date) } : next ? { what: next, date: "", days: NaN } : null;
}

/** Whole days from today until a date such as "2027-01-31". */
function daysUntil(date) {
  const today = new Date();
  return Math.round((Date.parse(`${date}T00:00Z`) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
}

export function inWords(days) {
  if (Number.isNaN(days)) return "";
  if (Math.abs(days) < 2) return ["yesterday", "today", "tomorrow"][days + 1];
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

export const nameOfJob = ({ company, role }, otherwise = "Untitled application") => [role, company].filter(Boolean).join(" at ") || otherwise;

export class Jobs {
  constructor(api) {
    this.api = api;
    this.list = [];
    this.current = localStorage.getItem("job"); // the application whose ad was used last, or "pasted"
    try {
      this.pasted = JSON.parse(localStorage.getItem("ad")); // an ad that belongs to no application, at least not yet
    } catch {
      this.pasted = null;
    }
  }

  async load() {
    this.list = (await this.api("applications")).applications;
  }

  get(id) {
    return this.list.find((job) => job.id === id);
  }

  /** The application a document was made for. The main resume belongs to none, because many use it. */
  of(session) {
    if (!session?.path) return this.get(session?.job);
    return this.list.find(({ letter, resume }) => session.path === letter || (session.path === resume && session.path.startsWith("resumes/")));
  }

  /** The ad to compare a document with: { id, text, link, company, role, … }, or null. */
  adFor(session) {
    const wanted = session.against ?? this.of(session)?.id ?? this.current;
    if (wanted === "pasted") return this.pasted && { id: "pasted", ...EMPTY, ...this.pasted };
    const job = this.get(wanted);
    return job?.ad ? { ...job, id: job.id, text: job.ad } : null;
  }

  /** Use this ad for a document, and for every other one that has none of its own. */
  use(session, id) {
    session.against = this.current = id;
    localStorage.setItem("job", id);
  }

  /** Read an ad: a link or its text. Returns what the server found: { found, note, … }. */
  async read(source, session) {
    const answer = await this.api("autofill", { source });
    if (answer.text) {
      this.pasted = factsOf(answer);
      localStorage.setItem("ad", JSON.stringify(this.pasted));
      if (session) this.use(session, "pasted");
    }
    return answer;
  }

  /** Change an application, or add one when `id` is null. */
  async change(id, changes) {
    const job = await this.api("application", { id, changes });
    if (id) this.list = this.list.map((one) => (one.id === id ? job : one));
    else this.list = [job, ...this.list];
    return job;
  }

  /** Keep track of an application for an ad. The ad itself moves there. */
  async track({ text = "", ...facts }, more = {}) {
    const known = Object.fromEntries(["company", "role", "link", "deadline", "street", "city", "industry"].map((name) => [name, facts[name] || ""]));
    const job = await this.change(null, { ...known, ad: text, ...more });
    if (this.pasted && this.pasted.text === text) this.forgetPasted();
    return job;
  }

  forgetPasted() {
    this.pasted = null;
    localStorage.removeItem("ad");
    if (this.current === "pasted") localStorage.removeItem("job");
  }

  async remove(id) {
    const job = this.get(id);
    await this.api("application-remove", { id });
    this.list = this.list.filter((one) => one.id !== id);
    return async () => {
      const back = await this.api("application-restore", { application: job });
      this.list = [back, ...this.list].sort((a, b) => b.created - a.created);
    };
  }
}

/** The facts about the job that a letter itself contains. */
export function jobOfLetter({ fields }) {
  const text = (...names) => names.map((name) => plain(fields[name]).trim()).find(Boolean) || "";
  return { company: text("companyname"), role: text("senderrole", "subject"), street: text("recipientaddress"), city: text("recipientcity"), industry: text("companyindustry") };
}
