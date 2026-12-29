"""Visits web addresses to see whether they still work. Only runs when the user asks for it."""

from __future__ import annotations

import socket
import ssl
import threading
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from urllib.parse import urlsplit

TIMEOUT = 10  # seconds per address
WORKERS = 8
PER_SITE = 4  # visits to one site at the same time
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; LinkCheck/1.0)", "Accept": "text/html,*/*;q=0.5", "Accept-Language": "en;q=0.9"}
GONE = (404, 410)
PERMANENT = (301, 308)

_sites: dict[str, threading.Semaphore] = defaultdict(lambda: threading.Semaphore(PER_SITE))


def check(urls: list[str]) -> dict[str, dict]:
    """{url: {"state": "ok" | "moved" | "broken" | "unsure", "why": a sentence, "to": the new address if it moved}}"""
    urls = list(dict.fromkeys(url for url in urls if urlsplit(url).scheme in ("http", "https")))
    with ThreadPoolExecutor(WORKERS) as pool:
        return dict(zip(urls, pool.map(_visit, urls)))


class _Redirects(urllib.request.HTTPRedirectHandler):
    """Follows redirects and remembers whether all of them were meant to last."""

    def __init__(self) -> None:
        self.lasting = True

    def redirect_request(self, request, page, code, *rest):
        self.lasting = self.lasting and code in PERMANENT
        return super().redirect_request(request, page, code, *rest)


def _visit(url: str) -> dict:
    site = urlsplit(url).netloc.lower()
    redirects = _Redirects()
    try:
        with _sites[site], urllib.request.build_opener(redirects).open(urllib.request.Request(url, headers=HEADERS), timeout=TIMEOUT) as page:
            final = page.geturl()
    except urllib.error.HTTPError as err:
        return _refused(site, err.code)
    except (OSError, HTTPException, ValueError) as err:
        reason = getattr(err, "reason", err)
        if isinstance(reason, socket.gaierror):
            return {"state": "broken", "why": f"There is no website at {site}."}
        if isinstance(reason, ssl.SSLError):
            return {"state": "unsure", "why": "The security certificate of this site is not accepted."}
        return {"state": "unsure", "why": "The site did not answer."}
    if redirects.lasting and _plain(final) != _plain(url):
        return {"state": "moved", "why": f"This page has moved to {final}", "to": final}
    return {"state": "ok", "why": ""}


def _refused(site: str, code: int) -> dict:
    if code in GONE:
        if site.removeprefix("www.") == "github.com":
            return {"state": "broken", "why": "GitHub has no such page for visitors: it is private, renamed or deleted."}
        return {"state": "broken", "why": "The page does not exist any more."}
    if code >= 500:
        return {"state": "unsure", "why": f"The site has a problem right now (error {code})."}
    return {"state": "unsure", "why": f"The site does not let programs look at this page ({code}). Open it to see for yourself."}


def _plain(url: str) -> str:
    """An address without differences that do not matter to a reader."""
    parts = urlsplit(url)
    return parts.netloc.lower().removeprefix("www.") + parts.path.rstrip("/") + ("?" + parts.query if parts.query else "")
