"""Reads a job ad or company website, using supplements/source_analyzer.py: its text, and what a letter needs to know."""

from __future__ import annotations

import html
import re
import sys
import time
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent.parent / "supplements"))

import source_analyzer as analyzer  # noqa: E402

from store import Problem  # noqa: E402

analyzer.say = lambda message="": None  # its progress messages are meant for a terminal

NOT_COMPANIES = {"we", "our", "us", "you", "they", "it", "this", "the"}  # from sentences such as "We are hiring"
MAX_TEXT = 30_000  # characters of an ad that are kept
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
DATE = r"(\d{4}-\d\d-\d\d|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\.?,?\s+\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}[/.]\d{1,2}[/.]\d{4})"
DEADLINE_RE = re.compile(
    r"(?:closing date|closes?(?: on)?|deadline|apply (?:by|before)|applications? (?:close[sd]?|due)|last day to apply|valid (?:until|through))"
    r"[^\n\d]{0,40}?" + DATE, re.I,
)


def suggest(source: str) -> dict:
    """Read a link or the pasted text of an ad.

    Returns {"found": {field: [[value, where found], ...]}, "note": something to tell the user,
    "text": the text of the ad, "link": its address, "deadline": "2027-01-31" or ""}.
    """
    text = source.strip()
    if not text:
        raise Problem("Paste a link or the text of the job ad first.")
    note = link = ""
    if url := analyzer.normalize_url(text):
        try:
            page = analyzer.load_url(url)
        except analyzer.SourceError as err:
            raise Problem(f"That page could not be read: {err}. Paste the text of the ad instead.", 422) from None
        documents = [page]
        if not analyzer.find_addresses(page):
            documents += analyzer.follow_contact_pages(page)
        if len(page.text) < analyzer.MIN_TEXT:
            note = "That page has very little readable text. Pasting the text of the ad usually works better."
        link, text = page.source, _ad(page)
    else:
        documents = [analyzer.Document(source="pasted text", text=text)]
    found = analyzer.analyze(documents)
    companies = [item for item in found.pop("companyname", []) if item[0].lower() not in NOT_COMPANIES]
    if companies:
        found["companyname"] = companies
    if not found and not note:
        note = "Nothing usable was found there. Fill in the details below by hand."
    return {"found": found, "note": note, "text": text[:MAX_TEXT], "link": link, "deadline": _deadline(documents[0], text)}


def _posting(page) -> dict:
    """What the page tells search engines about the job."""
    return next((node for node in page.json_ld if "JobPosting" in analyzer._types(node)), {})


def _ad(page) -> str:
    """The text of the ad, without the menus around it when the page says which part it is."""
    parts = []
    for key in ("title", "description", "responsibilities", "qualifications", "skills", "experienceRequirements", "educationRequirements"):
        value = _posting(page).get(key)
        value = value if isinstance(value, str) else analyzer._text(value)
        if value:
            parts.append(analyzer.parse_html(html.unescape(value), "").text or value)
    ad = "\n\n".join(dict.fromkeys(parts))
    return ad if len(ad) > 200 else page.text


def _deadline(page, text: str) -> str:
    """The last day to apply as 2027-01-31, if the ad names one."""
    posted = _posting(page).get("validThrough")
    written = DEADLINE_RE.search(text)
    return _day(posted if isinstance(posted, str) else "") or (_day(written.group(1)) if written else "")


def _day(text: str) -> str:
    """A date in one of the usual forms, as 2027-01-31. 3/4/2027 could mean two different days, so it means none."""
    numbers = [int(number) for number in re.findall(r"\d+", text)]
    month = next((MONTHS.index(word[:3].lower()) + 1 for word in re.findall(r"[A-Za-z]{3,}", text) if word[:3].lower() in MONTHS), 0)
    if m := re.match(r"(\d{4})-(\d\d)-(\d\d)", text):
        year, month, day = map(int, m.groups())
    elif month and len(numbers) == 2:
        day, year = numbers
    elif len(numbers) == 3 and (numbers[0] > 12 or numbers[1] > 12 or numbers[0] == numbers[1]):
        day, month, year = sorted(numbers[:2], reverse=True) + numbers[2:]
    else:
        return ""
    try:
        return time.strftime("%Y-%m-%d", time.strptime(f"{year}-{month}-{day}", "%Y-%m-%d"))
    except ValueError:
        return ""
