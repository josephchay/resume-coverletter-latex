#!/usr/bin/env python3
r"""Pre-fill cover-letter details from a website, a text file or pasted text.

Everything runs on your own computer with plain rules: no AI service, no API key,
and nothing is sent anywhere except the page downloads themselves.

Give it company or job-ad web pages (URLs), text files, or pasted text. It reads
them and suggests values for these cover-letter fields:

    senderrole        job title being applied for
    companyname       company name as it belongs in a letter's address block
    recipientaddress  street-level part of the company's address
    recipientcity     postcode, city, state and country on one line
    companyindustry   phrase describing the company's sector

How it decides: it reads the structured data that sites publish for search
engines (schema.org JSON-LD), <address> blocks, <title> and <meta> tags, the
footer's copyright line and the visible text, then applies rules: postcode
patterns, company names with a legal suffix ("Sdn Bhd"), labelled lines such as
"Job Title: ...", and keyword scoring for the sector (see SECTORS below). If a
page shows no address it also reads that site's contact and about pages. The
address rules are tuned for Malaysian-style addresses (5-digit postcodes,
Jalan / Level / Menara ...).

make_cover_letter.py uses this module. It can also run on its own and prints, as
JSON, the candidates for each field (best first, each with the rule that found it):

    python source_analyzer.py                                # asks for sources
    python source_analyzer.py https://example.com job-ad.txt
    python source_analyzer.py https://example.com --best     # only the top value per field
"""

from __future__ import annotations

import argparse
import difflib
import http.client
import json
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
import zlib
from collections import Counter
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

try:  # with readline loaded, input() edits lines properly and accepts long pasted lines
    import readline  # noqa: F401
except ImportError:  # not available on Windows
    pass

# The cover-letter fields this module suggests values for.
FIELD_KEYS = ("senderrole", "companyname", "recipientaddress", "recipientcity", "companyindustry")

# The template prints "... at <company>, <companyindustry> sector." so the suggested
# phrase starts with this lead-in to make that sentence read naturally.
INDUSTRY_LEAD_IN = "a company operating within the"

USER_AGENT = "Mozilla/5.0 (compatible; CoverLetterAutoFill/1.0)"
FETCH_TIMEOUT = 15  # seconds per page
MAX_DOWNLOAD = 2_000_000  # bytes read from one page
MIN_TEXT = 300  # warn when a page has fewer readable characters than this
MAX_CANDIDATES = 5  # alternatives kept per field

MAX_LENGTH = {
    "senderrole": 100,
    "companyname": 100,
    "recipientaddress": 160,
    "recipientcity": 100,
    "companyindustry": 140,
}
PLACEHOLDER_VALUES = {"null", "none", "n/a", "na", "unknown", "not specified", "not provided", "not stated", "-"}

COUNTRIES = {
    "MY": "Malaysia", "SG": "Singapore", "ID": "Indonesia", "TH": "Thailand", "PH": "Philippines",
    "VN": "Vietnam", "US": "United States", "GB": "United Kingdom", "UK": "United Kingdom",
    "AU": "Australia", "IN": "India", "CN": "China", "HK": "Hong Kong", "JP": "Japan", "DE": "Germany",
}

# --------------------------------------------------------------------------
# Rule tables. Edit these to change what the analysis recognizes.
# --------------------------------------------------------------------------

# Sector -> keywords. A sector scores 3 points per keyword hit in the page's headline
# text (title, meta description, headings) and 1 point per hit in the body text.
# The best-scoring sector becomes the industry phrase. "information technology" is a
# catch-all, so its score counts for less than the specific sectors above it.
SECTORS = [
    ("cybersecurity",
     r"cyber ?(?:security|threat|attack|crime)|information security|infosec|firewall|penetration test"
     r"|threat (?:intelligence|detection|hunting)|managed security|(?-i:\bSOC\b)|security operations cent(?:er|re)"
     r"|vulnerabilit|encryption|zero trust"),
    ("financial technology",
     r"fintech|financial technology|e-?wallet|digital bank|open banking"
     r"|payment (?:gateway|solutions?|processing|platform|services?)|\bpayments?\b|remittance|blockchain|crypto"
     r"|neobank|lending platform"),
    ("data analytics and artificial intelligence",
     r"analytics|big data|data (?:science|engineering|platform|warehous|lake)|business intelligence"
     r"|machine learning|artificial intelligence|(?-i:\bAI\b)|deep learning|computer vision|\bnlp\b"),
    ("cloud computing",
     r"\bcloud|\baws\b|\bazure\b|\bgcp\b|\bsaas\b|\bpaas\b|\biaas\b|devops|kubernetes|data cent(?:er|re)|web hosting"),
    ("software development",
     r"software (?:development|engineering|solutions|house|products?|company)|custom software"
     r"|application development|web development|mobile app|app development|enterprise software"
     r"|(?-i:\bERP\b)|(?-i:\bCRM\b)"),
    ("digital transformation and IT consulting",
     r"digital transformation|technology consult|(?-i:\bIT\b) (?:consulting|consultancy|services|solutions|outsourcing)"
     r"|systems? integrat|managed services|digital (?:solutions|experience|strategy)|customer experience"
     r"|(?:tech|technology) solutions"),
    ("banking and financial services",
     r"\bbank|banking|insurance|takaful|asset management|wealth management|brokerage|unit trust|financing"
     r"|capital markets|\bloans?\b"),
    ("e-commerce and retail",
     r"e-?commerce|online (?:store|shop)|marketplace|\bretail|\bmerchants?\b|consumer goods|supermarket|fashion"),
    ("telecommunications", r"telecom|telco|\b5g\b|broadband|mobile network|\bfib(?:re|er)\b|connectivity|satellite"),
    ("healthcare",
     r"hospital|clinic|medical|healthcare|health care|pharma|biotech|\bpatients?\b|diagnostic|dental|wellness"),
    ("education and training",
     r"universit|college|\bschools?\b|education|training|curriculum|tuition|academy|e-?learning"),
    ("logistics and supply chain", r"logistics|freight|shipping|supply chain|warehous|courier|cargo|forwarding"),
    ("manufacturing and engineering",
     r"manufactur|factor(?:y|ies)|industrial|production line|assembly line|fabrication|machinery|robotic"
     r"|factory automation|precision engineering|engineering works"),
    ("construction and property development",
     r"construction|real estate|property (?:development|management|investment)|(?:property|housing) developers?"
     r"|architect|civil engineering|township|contractor"),
    ("energy, oil and gas",
     r"oil (?:&|and) gas|petroleum|petrochemical|\benergy\b|renewable|\bsolar\b|power (?:plant|generation)"
     r"|utilities|offshore"),
    ("digital marketing and advertising",
     r"marketing|advertis|branding|\bseo\b|social media|creative agency|media buying|public relations"),
    ("media and entertainment", r"entertainment|\bfilms?\b|broadcast|publishing|\bgaming\b|\bgames?\b|streaming|\bmusic\b"),
    ("hospitality and tourism",
     r"\bhotels?\b|resort|tourism|\btravel|hospitality|restaurant|food (?:&|and) beverage|catering"),
    ("automotive", r"automotive|\bvehicles?\b|car dealer|\bmotors?\b|auto parts|electric vehicle"),
    ("agriculture and plantation", r"plantation|palm oil|agricultur|farming|\bagro|aquaculture|fisher(?:y|ies)"),
    ("professional services",
     r"consulting|consultancy|advisory|\baudit|accounting|legal services|outsourcing|recruitment|staffing"),
    ("government and public services", r"government|ministry|public sector|municipal|statutory|\bcouncil\b"),
    ("information technology", r"software|(?-i:\bIT\b)|technolog|digital|\bsystems?\b|\bapps?\b|platform|solutions"),
]
GENERIC_SECTOR = "information technology"
SECTOR_PATTERNS = [
    (label, re.compile(pattern, re.I), 0.4 if label == GENERIC_SECTOR else 1.0) for label, pattern in SECTORS
]

COMPANY_SUFFIX = (
    r"(?:Sdn\.?\s*Bhd\.?|SDN\.?\s*BHD\.?|Berhad|BERHAD|Bhd\.?|BHD\.?|Pte\.?\s*Ltd\.?|Pty\.?\s*Ltd\.?"
    r"|Co\.,?\s*Ltd\.?|Ltd\.?|Limited|Inc\.?|LLC|LLP|PLC|GmbH|Corp\.?|Corporation)"
)
_NAME_WORD = r"(?:[A-Z0-9][\w&'’\-]*\.?|of|and|&|de|bin|binti)"  # capitalized words plus small connectors
COMPANY_RE = re.compile(
    r"([A-Z0-9][\w&'’\-]*\.?[ \t]+(?:" + _NAME_WORD + r"[ \t]+){0,5}?" + COMPANY_SUFFIX + r")(?!\w)"
)
COPYRIGHT_RE = re.compile(
    r"(?:©|\(c\)|copyright(?:\s*©)?)\s*(?:19|20)\d\d(?:\s*[-–]\s*(?:19|20)\d\d)?[\s,.:]*([^|\n]{2,80})", re.I
)
LABELLED_COMPANY_RE = re.compile(
    r"^\s*(?:company|employer|organi[sz]ation|hiring company)\s*[:\-–]\s*(.{2,80})$", re.I | re.M
)
LABELLED_ROLE_RE = re.compile(
    r"^\s*(?:job\s*title|position(?:\s*title)?|role|vacancy)\s*[:\-–]\s*(.{3,90})$", re.I | re.M
)
CAPITALIZED_NAME = r"[A-Z][\w&'’.\-]*(?:[ \t]+[A-Z][\w&'’.\-]*){0,4}"
ABOUT_RE = re.compile(r"^\s*About[ \t]+(?!(?i:us|the|our|this)\b)(" + CAPITALIZED_NAME + r")\s*$", re.M)
HIRING_COMPANY_RE = re.compile(
    r"(" + CAPITALIZED_NAME + r")[ \t]+(?:is|are)[ \t]+(?:now[ \t]+)?(?:hiring|looking for|seeking|recruiting)"
)
LEADING_NOISE = {
    "join", "about", "welcome", "at", "contact", "apply", "with", "for", "the", "our", "us", "by", "and",
    "from", "to", "visit", "careers", "jobs", "email", "call", "a", "an", "is", "of", "in", "on", "as", "we",
    "are", "copyright", "©", "hiring", "work", "working", "company", "employer",
}

ROLE_WORDS = (
    r"engineer|developer|programmer|architect|analyst|scientist|designer|consultant|manager|executive|officer"
    r"|specialist|administrator|technician|tester|intern(?:ship)?|lead|director|assistant|coordinator"
)
ROLE_RE = re.compile(ROLE_WORDS, re.I)
JOB_PATH_RE = re.compile(r"job|career|vacanc|position|opening|apply|recruit|hiring", re.I)
HIRING_ROLE_RE = re.compile(
    r"(?:hiring|looking for|seeking|recruiting)[ \t]+(?:an?[ \t]+|our[ \t]+|the[ \t]+)?"
    r"((?:[A-Z][\w/&+.\-]*[ \t]+){0,4}(?i:" + ROLE_WORDS + r")\b(?:[ \t]*\([^)\n]{2,30}\))?)"
)

ADDRESS_LABEL_RE = re.compile(
    r"^(?:(?:(?:visit|find|meet) us(?: at| in)?|located (?:at|in))\s*[:\-–]?\s*"
    r"|(?:our (?:head ?)?(?:office|address|location)|head ?office|address|location|office|hq)\s*[:\-–]\s*)",
    re.I,
)
POSTCODE_RE = re.compile(r"\b\d{5}\b(?=[,\s]+[A-Z][A-Za-z])")  # e.g. "50250 Kuala Lumpur"
STREET_RE = re.compile(
    r"\b(?:jalan|jln|lorong|lebuh(?:raya)?|persiaran|taman|menara|wisma|plaza|bangunan|kompleks|level|tingkat|aras"
    r"|unit|lot|suite|block|blok|floor|street|road|avenue|boulevard|tower|building)\b",
    re.I,
)
PLACES = (
    r"kuala lumpur|selangor|petaling jaya|shah alam|cyberjaya|putrajaya|subang jaya|puchong|klang|kajang|bangi"
    r"|seremban|negeri sembilan|johor bahru|johor|penang|pulau pinang|george town|ipoh|perak|melaka|malacca"
    r"|kota kinabalu|sabah|kuching|sarawak|kedah|alor setar|kelantan|kota bharu|terengganu|kuala terengganu"
    r"|pahang|kuantan|perlis|labuan|malaysia|singapore"
)
PLACE_RE = re.compile(r"(?:" + PLACES + r")(?:\s+darul\s+\w+)?\.?", re.I)
PLACE_ANYWHERE_RE = re.compile(r"\b(?:" + PLACES + r")\b", re.I)
CONTACT_CUT_RE = re.compile(r"\s*(?:[|•·]|\b(?:Tel|Phone|Fax|E-?mail|Call|Mobile|WhatsApp|Office hours)\b)", re.I)
CONTACT_LINK_RE = re.compile(
    r"contact|about|company|who[-\s]?we[-\s]?are|our[-\s]?story|get[-\s]?in[-\s]?touch|office|location", re.I
)

_notes_to_stderr = False


class SourceError(Exception):
    """A source could not be read."""


def say(message: str = "") -> None:
    """Progress messages (sent to stderr in command-line mode so stdout stays clean JSON)."""
    print(message, file=sys.stderr if _notes_to_stderr else sys.stdout)


@dataclass
class Document:
    source: str  # URL, file path or "pasted text"
    text: str = ""
    title: str = ""
    meta: dict = field(default_factory=dict)  # <meta> tags by lower-case name/property
    json_ld: list = field(default_factory=list)  # schema.org structured data
    addresses: list = field(default_factory=list)  # text of <address> elements
    headings: list = field(default_factory=list)  # <h1> texts
    subheadings: list = field(default_factory=list)  # <h2> texts
    links: list = field(default_factory=list)  # (href, link text)


# --------------------------------------------------------------------------
# Reading sources
# --------------------------------------------------------------------------


def normalize_url(text: str) -> str | None:
    """'https://x.com/a' stays, 'x.com/a' becomes 'https://x.com/a', anything else is not a URL."""
    if re.match(r"https?://\S+$", text, re.I):
        return text
    if re.match(r"[\w-]+(\.[\w-]+)+(:\d+)?(/\S*)?$", text):
        return "https://" + text
    return None


def _decode(raw: bytes, content_type: str) -> str:
    charset = None
    found = re.search(r"charset=([\w-]+)", content_type, re.I)
    if found:
        charset = found.group(1)
    else:
        found_bytes = re.search(rb"charset=[\"']?([\w-]+)", raw[:4096], re.I)
        if found_bytes:
            charset = found_bytes.group(1).decode("ascii", "ignore")
    try:
        return raw.decode(charset or "utf-8", errors="replace")
    except LookupError:  # unknown charset name
        return raw.decode("utf-8", errors="replace")


def fetch_html(url: str) -> tuple[str, str]:
    """Download a page (one retry after a timeout or a 502/503/504). Returns (final URL, HTML text)."""
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "Accept-Language": "en;q=0.9",
            "Accept-Encoding": "identity",
        },
    )
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=FETCH_TIMEOUT) as response:
                content_type = response.headers.get("Content-Type", "")
                raw = response.read(MAX_DOWNLOAD)
                final_url = response.geturl()
            break
        except urllib.error.HTTPError as err:
            if attempt == 1 and err.code in (502, 503, 504):
                continue
            blocked = (
                " (the site may block automated access - try pasting the text instead)"
                if err.code in (401, 403, 429, 999)
                else ""
            )
            raise SourceError(f"HTTP {err.code} {err.reason}{blocked}") from None
        except (urllib.error.URLError, OSError, ValueError, http.client.HTTPException) as err:
            reason = getattr(err, "reason", err)
            if attempt == 1 and isinstance(reason, (TimeoutError, socket.timeout)):
                continue
            hint = (
                " (on macOS, run 'Install Certificates.command' from your Python folder)"
                if "CERTIFICATE_VERIFY" in str(reason)
                else ""
            )
            raise SourceError(f"could not connect ({reason}){hint}") from None
    if raw[:2] == b"\x1f\x8b":  # a server that gzips even though we asked for plain text
        try:
            raw = zlib.decompressobj(31).decompress(raw)
        except zlib.error:
            pass
    kind = content_type.split(";")[0].strip().lower()
    if kind and not (kind.startswith("text/") or "html" in kind or "xml" in kind):
        raise SourceError(f"not a web page ({kind})")
    return final_url, _decode(raw, content_type)


class _PageParser(HTMLParser):
    """Collects visible text, <title>, <meta> tags, JSON-LD, <address> blocks, headings and links."""

    SKIP = {"script", "style", "noscript", "svg", "template", "iframe"}
    BREAKS = {
        "p", "div", "br", "li", "ul", "ol", "tr", "table", "section", "article", "header", "footer",
        "main", "aside", "form", "dt", "dd", "address", "h1", "h2", "h3", "h4", "h5", "h6",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.meta: dict[str, str] = {}
        self.json_ld_raw: list[str] = []
        self.addresses: list[str] = []
        self.headings: list[str] = []
        self.subheadings: list[str] = []
        self.links: list[tuple[str, str]] = []
        self.parts: list[str] = []
        self._skip = 0
        self._in_title = False
        self._ld: list[str] | None = None
        self._address: list[str] | None = None
        self._heading: tuple[str, list[str]] | None = None
        self._link: tuple[str, list[str]] | None = None

    def _break(self) -> None:
        self.parts.append("\n")
        if self._address is not None:
            self._address.append("\n")

    def handle_starttag(self, tag, attrs):
        attrs = {key.lower(): (value or "") for key, value in attrs}
        if tag == "meta":
            key = (attrs.get("property") or attrs.get("name") or attrs.get("itemprop") or "").lower()
            if key and attrs.get("content"):
                self.meta.setdefault(key, attrs["content"].strip())
        elif tag == "title" and not self._skip and not self.title:
            self._in_title = True
        elif tag == "script" and "ld+json" in attrs.get("type", "").lower():
            self._ld = []
        if tag in self.SKIP:
            self._skip += 1
            return
        if tag in self.BREAKS:
            self._break()
        if tag == "address":
            self._address = []
        elif tag in ("h1", "h2"):
            self._heading = (tag, [])
        elif tag == "a" and attrs.get("href"):
            self._link = (attrs["href"], [])

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        if tag == "script" and self._ld is not None:
            self.json_ld_raw.append("".join(self._ld))
            self._ld = None
        if tag in self.SKIP:
            self._skip = max(0, self._skip - 1)
            return
        if tag in self.BREAKS:
            self._break()
        if tag == "address" and self._address is not None:
            lines = (" ".join(line.split()) for line in "".join(self._address).splitlines())
            self.addresses.append(", ".join(line for line in lines if line))
            self._address = None
        elif tag in ("h1", "h2") and self._heading is not None:
            kind, buffer = self._heading
            (self.headings if kind == "h1" else self.subheadings).append(" ".join("".join(buffer).split()))
            self._heading = None
        elif tag == "a" and self._link is not None:
            href, buffer = self._link
            self.links.append((href, " ".join("".join(buffer).split())))
            self._link = None

    def handle_data(self, data):
        if self._in_title:
            self.title += data
            return
        if self._ld is not None:
            self._ld.append(data)
            return
        if self._skip:
            return
        self.parts.append(data)
        if self._address is not None:
            self._address.append(data)
        if self._heading is not None:
            self._heading[1].append(data)
        if self._link is not None:
            self._link[1].append(data)


def _flatten_json_ld(blocks: list[str]) -> list[dict]:
    nodes: list[dict] = []

    def walk(item) -> None:
        if isinstance(item, list):
            for sub in item:
                walk(sub)
        elif isinstance(item, dict):
            nodes.append(item)
            walk(item.get("@graph"))

    for raw in blocks:
        try:
            walk(json.loads(raw))
        except ValueError:
            continue
    return nodes


def parse_html(html: str, source: str) -> Document:
    parser = _PageParser()
    try:
        parser.feed(html)
        parser.close()
    except Exception:  # broken markup: keep whatever was parsed so far
        pass
    lines = (" ".join(line.split()) for line in "".join(parser.parts).splitlines())
    return Document(
        source=source,
        text="\n".join(line for line in lines if line),
        title=" ".join(parser.title.split()),
        meta=parser.meta,
        json_ld=_flatten_json_ld(parser.json_ld_raw),
        addresses=[block for block in parser.addresses if block],
        headings=[heading for heading in parser.headings if heading],
        subheadings=[heading for heading in parser.subheadings if heading],
        links=parser.links,
    )


def load_url(url: str) -> Document:
    final_url, html = fetch_html(url)
    return parse_html(html, final_url)


def load_file(path: Path) -> Document:
    raw = path.read_bytes()[:MAX_DOWNLOAD]
    if b"\x00" in raw[:4096]:
        raise SourceError("that file is not plain text - save it as .txt or paste the text")
    text = raw.decode("utf-8", errors="replace")
    if path.suffix.lower() in {".html", ".htm"}:
        return parse_html(text, str(path))
    return Document(source=str(path), text=text.strip())


def read_pasted_text() -> Document:
    say("  Paste the text, then type END on a line by itself:")
    lines: list[str] = []
    try:
        while True:
            line = input()
            if line.strip() == "END":
                break
            lines.append(line)
    except EOFError:
        pass
    text = "\n".join(lines).strip()
    if not text:
        raise SourceError("no text was entered")
    return Document(source="pasted text", text=text)


def _is_file(text: str) -> bool:
    try:
        return Path(text).expanduser().is_file()
    except (OSError, ValueError):
        return False


def _host(url: str) -> str:
    host = urllib.parse.urlparse(url).netloc.lower()
    return host[4:] if host.startswith("www.") else host


def report(doc: Document, warn: bool = True) -> None:
    detail = f" - {doc.title}" if doc.title else ""
    say(f"  Read {len(doc.text):,} characters{detail[:90]}")
    if warn and doc.source.startswith("http") and len(doc.text) < MIN_TEXT:
        say("  Very little readable text - the page may load its content with JavaScript. "
            "Try another page, or paste the text.")


def follow_contact_pages(doc: Document, limit: int = 2) -> list[Document]:
    """Read up to `limit` contact/about pages of the same site (addresses usually live there)."""
    host = _host(doc.source)
    seen = {doc.source.split("#")[0]}
    candidates: list[tuple[int, str]] = []
    for href, label in doc.links:
        url = urllib.parse.urljoin(doc.source, href).split("#")[0]
        parts = urllib.parse.urlparse(url)
        if parts.scheme not in ("http", "https") or _host(url) != host or url in seen:
            continue
        haystack = f"{label} {parts.path}"
        if CONTACT_LINK_RE.search(haystack):
            seen.add(url)
            candidates.append((0 if re.search(r"contact|touch|office|location", haystack, re.I) else 1, url))
    if candidates:
        say("  No address found on that page - checking its contact/about pages ...")
    pages: list[Document] = []
    for _, url in sorted(candidates)[:limit]:
        say(f"  Fetching {url} ...")
        try:
            page = load_url(url)
        except SourceError as err:
            say(f"  Skipped: {err}")
            continue
        report(page, warn=False)
        pages.append(page)
    return pages


def load_source(answer: str) -> list[Document]:
    """Read one source: 'text' (paste), a text-file path or a URL. A URL may add its contact/about pages."""
    answer = answer.strip().strip("'\"")
    if answer.lower() in {"text", "t", "paste"}:
        return [read_pasted_text()]
    if _is_file(answer):
        doc = load_file(Path(answer).expanduser())
        report(doc)
        return [doc]
    url = normalize_url(answer)
    if url is None:
        raise SourceError("that is not a URL or an existing file - type 'text' to paste text instead")
    say(f"  Fetching {url} ...")
    doc = load_url(url)
    report(doc)
    documents = [doc]
    if not find_addresses(doc):
        documents += follow_contact_pages(doc)
    return documents


def load_sources(answers: list[str]) -> list[Document]:
    documents: list[Document] = []
    for answer in answers:
        try:
            documents += load_source(answer)
        except SourceError as err:
            say(f"Skipped {answer}: {err}")
    return documents


def collect_documents() -> list[Document]:
    """Ask for sources one at a time until Enter is pressed on an empty line."""
    say("Auto-fill (optional) - add company or job-ad sources to pre-fill the questions below.")
    say("  A website URL, a text file path, or 'text' to paste text. Press Enter when done.")
    documents: list[Document] = []
    count = 0
    while True:
        answer = input(f"Source {count + 1}: ").strip()
        if not answer:
            return documents
        try:
            documents += load_source(answer)
            count += 1
        except SourceError as err:
            say(f"  Skipped: {err}")


# --------------------------------------------------------------------------
# Rules
# --------------------------------------------------------------------------


def _types(node: dict) -> list[str]:
    value = node.get("@type", [])
    if isinstance(value, str):
        return [value]
    return [str(v) for v in value] if isinstance(value, list) else []


def _text(value) -> str:
    """Coerce a JSON-LD value (string, {'name': ...} or list) to a clean string."""
    if isinstance(value, str):
        return " ".join(value.split())
    if isinstance(value, dict):
        return _text(value.get("name") or "")
    if isinstance(value, list):
        for item in value:
            if _text(item):
                return _text(item)
    return ""


def _is_organization(node: dict) -> bool:
    return any(re.search(r"Organi[sz]ation|Corporation|Business|Company|Agency|Store|Service", t) for t in _types(node))


def _domain_label(source: str) -> str:
    parts = (urllib.parse.urlparse(source).hostname or "").split(".")
    if len(parts) >= 3 and parts[-2] in {"com", "co", "org", "net", "gov", "edu", "ac"} and len(parts[-1]) == 2:
        label = parts[-3]
    elif len(parts) >= 2:
        label = parts[-2]
    else:
        label = ""
    return re.sub(r"[^a-z0-9]", "", label.lower())


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _similarity(name: str, label: str) -> float:
    letters = _norm(re.sub(COMPANY_SUFFIX + r"\W*$", "", name))
    if not letters or not label:
        return 0.0
    return difflib.SequenceMatcher(None, letters, label).ratio()


def _strip_noise(name: str) -> str:
    """Drop leading filler such as 'Join', 'Copyright' or a year from a captured company name."""
    words = name.split()
    while words and (
        words[0].lower().strip(".,:;") in LEADING_NOISE
        or re.fullmatch(r"(?:19|20)\d\d(?:[-–](?:19|20)?\d\d)?[.,:;]?", words[0])
    ):
        words.pop(0)
    return " ".join(words)


def _tidy_company(name: str) -> str:
    name = " ".join(name.split()).strip(" ,;:|–—-©")
    while True:  # drop trailing registration numbers such as "(123456-X)"
        trimmed = re.sub(r"\s*\([^()]*\d[^()]*\)[\s.,;]*$", "", name)
        if trimmed == name:
            break
        name = trimmed
    name = re.sub(r"\bSdn\.?\s*Bhd\.?$", "Sdn Bhd", name, flags=re.I)
    name = re.sub(r"\bBhd\.$", "Bhd", name)
    if name.endswith(".") and not re.search(r"\b(?:Ltd|Inc|Corp|Co)\.$", name):
        name = name[:-1]
    return name


def _copyright_name(raw: str) -> str:
    """'Acme Robotics Sdn Bhd (123-X). All rights reserved.' -> 'Acme Robotics Sdn Bhd'."""
    name = re.split(r"\ball\s+rights\b", raw, flags=re.I)[0]
    suffix = re.search(r"^(.*?\b" + COMPANY_SUFFIX + r")(?!\w)", name)
    name = suffix.group(1) if suffix else re.split(r"\.\s|\s{2,}|\s[-–—|]\s", name)[0]
    return _tidy_company(_strip_noise(name))


def _lower_first(text: str) -> str:
    """'Financial technology' -> 'financial technology' (acronyms such as 'AI platform' are left alone)."""
    return text[0].lower() + text[1:] if text[:1].isupper() and not text[1:2].isupper() else text


def find_role(doc: Document) -> list[tuple[str, str]]:
    """Job titles: job-posting data, a 'Job Title:' line, a job page's heading or title, a hiring sentence."""
    found: list[tuple[str, str]] = []
    for node in doc.json_ld:
        if "JobPosting" in _types(node) and _text(node.get("title")):
            found.append((_text(node.get("title")), "job posting data"))
    match = LABELLED_ROLE_RE.search(doc.text)
    if match:
        found.append((match.group(1), "'Job Title:' line"))
    is_web = doc.source.startswith("http")
    on_job_page = is_web and JOB_PATH_RE.search(urllib.parse.urlparse(doc.source).path) is not None
    if on_job_page:
        for heading in doc.headings[:2]:
            if ROLE_RE.search(heading) and len(heading) <= 90:
                found.append((heading, "job page heading"))
        first = re.split(r"\s+[|•·–—-]\s+", doc.title)[0].strip()
        if ROLE_RE.search(first) and len(first) <= 90:
            found.append((first, "job page title"))
    if on_job_page or not is_web:  # company home pages say "we are hiring" about other roles
        match = HIRING_ROLE_RE.search(doc.text)
        if match:
            found.append((match.group(1), "'we are hiring' sentence"))
    return found


def find_company_name(doc: Document) -> list[tuple[str, str]]:
    """Company names: structured data, a 'Company:' line, the copyright notice, legal-suffix names, headings, titles."""
    found: list[tuple[str, str]] = []

    def add(name: str, origin: str) -> None:
        if name:
            found.append((name, origin))

    for node in doc.json_ld:  # a job posting names the hiring company
        if "JobPosting" in _types(node):
            add(_text(node.get("hiringOrganization")), "job posting data")
    for node in doc.json_ld:
        if _is_organization(node):
            add(_text(node.get("legalName")), "structured data")
            add(_text(node.get("name")), "structured data")
    match = LABELLED_COMPANY_RE.search(doc.text)
    if match:
        add(_tidy_company(match.group(1)), "'Company:' line")
    match = COPYRIGHT_RE.search(doc.text)  # "© 2026 Acme Robotics Sdn Bhd. All rights reserved."
    if match:
        name = _copyright_name(match.group(1))
        if 2 <= len(name) <= 60:
            add(name, "copyright notice")
    names = [_tidy_company(_strip_noise(text)) for text in COMPANY_RE.findall(doc.text)]
    names = [n for n in names if len(n) <= 70 and re.sub(COMPANY_SUFFIX + r"\W*$", "", n).strip()]
    label = _domain_label(doc.source)
    if names:  # names written with a legal suffix; those resembling the site's domain come first
        counts = Counter(names)
        ranked = sorted(counts, key=lambda n: (_similarity(n, label) < 0.5, -counts[n], names.index(n)))
        for name in ranked[:3]:
            add(name, f"name with legal suffix, {counts[name]}x")
    if not doc.source.startswith("http"):  # pasted text / files: "About Zeta Networks", "Zeta Networks is hiring"
        for pattern, origin in ((ABOUT_RE, "'About' heading"), (HIRING_COMPANY_RE, "'is hiring' sentence")):
            match = pattern.search(doc.text)
            if match:
                add(_tidy_company(match.group(1)), origin)
    site_name = doc.meta.get("og:site_name") or doc.meta.get("application-name")
    if site_name:
        add(_tidy_company(site_name), "site name tag")
    segments = [s.strip() for s in re.split(r"\s+[|•·–—-]\s+|\s*[|•·]\s*", doc.title) if s.strip()]
    best = max(segments, key=lambda s: _similarity(s, label), default="")
    if best and _similarity(best, label) >= 0.55:
        add(_tidy_company(best), "page title")
    return found


def find_industry(doc: Document) -> list[tuple[str, str]]:
    """Sector phrases: structured data first, then the best keyword-scoring sectors (see SECTORS)."""
    found: list[tuple[str, str]] = []
    for node in doc.json_ld:
        industry = _text(node.get("industry"))
        if industry:
            found.append((f"{INDUSTRY_LEAD_IN} {_lower_first(industry)}", "structured data"))
    descriptions = [_text(node.get("description")) for node in doc.json_ld]
    headline = " . ".join(
        part
        for part in (
            doc.title,
            doc.meta.get("description", ""),
            doc.meta.get("og:title", ""),
            doc.meta.get("og:description", ""),
            doc.meta.get("keywords", ""),
            *descriptions,
            *doc.headings[:3],
            *doc.subheadings[:8],
        )
        if part
    )
    if not headline:  # pasted text / plain files: the opening lines act as the headline
        headline = doc.text[:400]
    body = doc.text[:6000]
    scored = []
    for label, pattern, weight in SECTOR_PATTERNS:
        in_headline = min(len(pattern.findall(headline)), 4)
        in_body = min(len(pattern.findall(body)), 8)
        scored.append((weight * (3 * in_headline + in_body), in_headline + in_body, label))
    scored.sort(key=lambda item: -item[0])  # stable: ties keep the SECTORS order
    best = scored[0][0]
    for score, hits, label in scored[:3]:
        if score >= 3 and score >= 0.4 * best:
            found.append((f"{INDUSTRY_LEAD_IN} {label}", f"{hits} keyword hits"))
    return found


def _cut_contact(text: str) -> str:
    """Drop phone numbers, e-mail and anything after a bullet/pipe."""
    return CONTACT_CUT_RE.split(text, maxsplit=1)[0].strip()


def split_address(text: str) -> tuple[str, str]:
    """'Unit 5, Jalan X, 50250 Kuala Lumpur, Malaysia' -> ('Unit 5, Jalan X', '50250 Kuala Lumpur, Malaysia').

    Without a postcode, trailing place names (city, state, country) form the second part.
    """
    text = " ".join(text.split()).strip(" ,;|")
    match = POSTCODE_RE.search(text)
    if match:
        street = re.sub(r"^[A-Za-z ]{3,20}:\s*", "", text[: match.start()]).strip(" ,;|-–")
        return ADDRESS_LABEL_RE.sub("", street), text[match.start():].strip(" ,;.|")
    segments = [s.strip() for s in text.split(",") if s.strip()]
    tail: list[str] = []
    while len(segments) > 1 and PLACE_RE.fullmatch(segments[-1]):
        tail.insert(0, segments.pop())
    return ADDRESS_LABEL_RE.sub("", ", ".join(segments)), ", ".join(tail).rstrip(".")


def _is_address_fragment(line: str) -> bool:
    """Could this line be part of a street address? Rejects sentences, headings, company names and labelled lines."""
    if not 3 <= len(line) <= 70 or line.endswith(".") or "@" in line or "©" in line:
        return False
    if COMPANY_RE.search(line):
        return False
    if not (STREET_RE.search(line) or "," in line or re.search(r"\d", line)):
        return False  # "Contact us", "Head Office": a heading, not an address line
    return not re.match(r"[A-Za-z ]{2,20}:\s", line) or bool(ADDRESS_LABEL_RE.match(line))


def find_address_in_text(text: str) -> tuple[str, str] | None:
    """An address whose postcode line is followed by a city: street lines above it are included."""
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if not POSTCODE_RE.search(line):
            continue
        street, city = split_address(_cut_contact(line))
        if len(street) < 8:  # the street part sits on the lines just above
            above: list[str] = []
            for previous in reversed(lines[max(0, index - 2):index]):
                if not _is_address_fragment(previous):
                    break
                above.insert(0, ADDRESS_LABEL_RE.sub("", previous))
            street = ", ".join(above + ([street] if street else []))
        if city:
            return street, city
    return None


def find_loose_address(text: str) -> tuple[str, str] | None:
    """An address on one line without a postcode: 'Level 8, Menara XYZ, Jalan ABC, Kuala Lumpur, Malaysia'."""
    for line in text.splitlines():
        line = ADDRESS_LABEL_RE.sub("", _cut_contact(line)).strip()
        if len(line) > 200 or line.count(",") < 2:
            continue
        words = re.findall(r"[A-Za-z]+", line)
        if not words or sum(word[0].isupper() for word in words) / len(words) < 0.6:
            continue  # mostly lower-case words: a sentence, not an address
        if STREET_RE.search(line) and PLACE_ANYWHERE_RE.search(line):
            street, city = split_address(line)
            if street:
                return street, city
    return None


def _json_ld_addresses(node: dict):
    yield node.get("address")
    for key in ("jobLocation", "hiringOrganization", "location"):
        value = node.get(key)
        if isinstance(value, list):
            value = value[0] if value else None
        if isinstance(value, dict):
            yield value.get("address")


def _postal_address(value) -> tuple[str, str] | None:
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, str):
        street, city = split_address(_cut_contact(value))
        return (street, city) if street or city else None
    if not isinstance(value, dict):
        return None
    street = _text(value.get("streetAddress"))
    locality = _text(value.get("addressLocality"))
    region = _text(value.get("addressRegion"))
    postcode = _text(value.get("postalCode"))
    country = _text(value.get("addressCountry"))
    country = COUNTRIES.get(country.upper(), country)
    if street and not (postcode or locality) and POSTCODE_RE.search(street):
        return split_address(street)
    first = f"{postcode} {locality}".strip()
    parts = [first] + [p for p in (region, country) if p and p.lower() != locality.lower()]
    city = ", ".join(p for p in parts if p)
    return (street, city) if street or city else None


def _with_country(city: str) -> str:
    """Add ', Malaysia' to a Malaysian city line that names no country (the template's usual style)."""
    lowered = city.lower()
    if not city or "malaysia" in lowered or "singapore" in lowered:
        return city
    return f"{city}, Malaysia" if PLACE_ANYWHERE_RE.search(city) else city


def find_addresses(doc: Document) -> list[tuple[str, str, str]]:
    """(street part, postcode/city/country part, rule): structured data, <address> blocks, then the page text."""
    found: list[tuple[str, str, str]] = []
    for node in doc.json_ld:
        for raw in _json_ld_addresses(node):
            pair = _postal_address(raw)
            if pair:
                found.append((pair[0], pair[1], "structured data"))
    for block in doc.addresses:
        cut = _cut_contact(block)
        if "@" not in cut and 8 <= len(cut) <= 200:
            pair = split_address(cut)
            if any(pair):
                found.append((pair[0], pair[1], "address block"))
    for pair, origin in (
        (find_address_in_text(doc.text), "postcode line"),
        (find_loose_address(doc.text), "street/place pattern"),
    ):
        if pair:
            found.append((pair[0], pair[1], origin))
    found.sort(key=lambda item: not (item[0] and item[1]))  # complete street + city pairs first (stable)
    return found


def clean_value(key: str, value) -> str:
    """Normalize one suggested value; returns '' when it is unusable."""
    if not isinstance(value, str):
        return ""
    value = " ".join(value.split()).strip(" \"'`")
    if value.lower() in PLACEHOLDER_VALUES or len(value) > MAX_LENGTH[key]:
        return ""
    if key == "companyindustry":
        value = re.sub(r"\s+(?:sector|industry)\.?$", "", value, flags=re.I).rstrip(" .,")
        value = _lower_first(value)
    return value


# --------------------------------------------------------------------------
# Public entry points
# --------------------------------------------------------------------------


def _source_label(doc: Document) -> str:
    if doc.source.startswith("http"):
        return _host(doc.source)
    return doc.source if doc.source == "pasted text" else Path(doc.source).name


def _prefer_legal_names(candidates: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Put 'Acme Robotics Sdn Bhd' ahead of the shorter 'Acme Robotics' when both were found."""
    ordered: list[tuple[str, str]] = []
    for value, origin in candidates:
        if re.search(COMPANY_SUFFIX + r"\W*$", value):
            core = _norm(re.sub(COMPANY_SUFFIX + r"\W*$", "", value))
            for index, (earlier, _) in enumerate(ordered):
                if core and _norm(earlier) == core:
                    ordered.insert(index, (value, origin))
                    break
            else:
                ordered.append((value, origin))
        else:
            ordered.append((value, origin))
    return ordered


def analyze(documents: list[Document]) -> dict[str, list[tuple[str, str]]]:
    """Candidates for each field in FIELD_KEYS, best first: [(value, where it was found), ...]."""
    say("Analyzing the sources ...")
    found: dict[str, list[tuple[str, str]]] = {key: [] for key in FIELD_KEYS}

    def add(key: str, value: str, origin: str, where: str) -> None:
        value = clean_value(key, value)
        known = {existing.lower() for existing, _ in found[key]}
        if value and value.lower() not in known and len(found[key]) < MAX_CANDIDATES:
            found[key].append((value, f"{origin}, {where}"))

    for doc in documents:  # earlier sources rank ahead of later ones
        where = _source_label(doc)
        for value, origin in find_role(doc):
            add("senderrole", value, origin, where)
        for value, origin in find_company_name(doc):
            add("companyname", value, origin, where)
        for value, origin in find_industry(doc):
            add("companyindustry", value, origin, where)
        for street, city, origin in find_addresses(doc):
            add("recipientaddress", street, origin, where)
            add("recipientcity", _with_country(city), origin, where)
    found["companyname"] = _prefer_legal_names(found["companyname"])
    return {key: candidates for key, candidates in found.items() if candidates}


def auto_fill(sources: list[str] | None = None) -> dict[str, list[tuple[str, str]]]:
    """Read the given sources (or ask for them), analyze them, return {field: [(value, where found), ...]}."""
    documents = load_sources(sources) if sources else collect_documents()
    if not documents:
        return {}
    say()
    result = analyze(documents)
    if not result:
        say("Nothing usable was found in those sources.")
    return result


def main(argv: list[str] | None = None) -> int:
    global _notes_to_stderr
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("sources", nargs="*", help="URLs or text-file paths; leave out to be asked")
    parser.add_argument("--best", action="store_true", help="print only the top value for each field")
    args = parser.parse_args(argv)
    _notes_to_stderr = True
    try:
        documents = load_sources(args.sources) if args.sources else collect_documents()
    except (EOFError, KeyboardInterrupt):
        print("\nCancelled.", file=sys.stderr)
        return 1
    if not documents:
        print("No sources were read.", file=sys.stderr)
        return 1
    result = analyze(documents)
    if args.best:
        output = {key: candidates[0][0] for key, candidates in result.items()}
    else:
        output = {key: [{"value": v, "from": o} for v, o in candidates] for key, candidates in result.items()}
    print(json.dumps(output, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
