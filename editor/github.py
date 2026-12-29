"""Asks GitHub what everyone can see of a repository, to start a project entry with. Only runs when the user asks for it."""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from http.client import HTTPException

from store import Problem

API = "https://api.github.com"
TIMEOUT = 15
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; ProjectReader/1.0)", "Accept": "application/vnd.github+json"}
REPOSITORY_RE = re.compile(r"^(?:https?://)?(?:www\.)?github\.com/([\w-]+)/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$|^([\w-]+)/([\w.-]+)$")
MOST_LANGUAGES = 6
SMALL = 0.02  # a language with a smaller share of the code is left out


def project(link: str) -> dict:
    """{"name", "about", "topics", "languages", "start", "end", "code", "demo"}; the dates are like "2025-06"."""
    m = REPOSITORY_RE.match(link.strip())
    if not m:
        raise Problem("Paste the address of a repository, such as https://github.com/owner/name")
    owner, name = (part for part in m.groups() if part)
    facts = _ask(f"/repos/{owner}/{name}")
    sizes = _ask(f"/repos/{owner}/{name}/languages")
    total = sum(sizes.values()) or 1
    demo = (facts.get("homepage") or "").strip()
    return {
        "name": facts["name"], "about": (facts.get("description") or "").strip(), "topics": facts.get("topics") or [],
        "languages": [language for language, size in sorted(sizes.items(), key=lambda one: -one[1]) if size / total >= SMALL][:MOST_LANGUAGES],
        "start": facts["created_at"][:7], "end": facts["pushed_at"][:7], "code": facts["html_url"],
        "demo": demo if re.match(r"https?://", demo) else f"https://{demo}" if demo else "",
    }


def _ask(path: str) -> dict:
    try:
        with urllib.request.urlopen(urllib.request.Request(API + path, headers=HEADERS), timeout=TIMEOUT) as answer:
            return json.load(answer)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            raise Problem("GitHub shows no such repository to visitors: it is private, or the address is wrong.", 404) from None
        if err.code in (403, 429):
            wait = max(1, round((int(err.headers.get("X-RateLimit-Reset") or 0) - time.time()) / 60))
            raise Problem(f"GitHub answers only a few questions per hour. Try again in {wait} minutes." if wait < 120 else
                          "GitHub does not answer right now. Try again later.", 429) from None
        raise Problem(f"GitHub has a problem right now (error {err.code}).", 502) from None
    except (OSError, HTTPException, ValueError):
        raise Problem("GitHub cannot be reached. Are you online?", 502) from None
