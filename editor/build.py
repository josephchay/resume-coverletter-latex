"""Runs pdflatex, turns the pages into pictures and finds where each piece of text ended up on them."""

from __future__ import annotations

import gzip
import itertools
import os
import re
import shutil
import subprocess
import sys
import threading
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

from page import Layout

TIMEOUT = 180  # seconds; the first run can be slow while MiKTeX installs packages
MAX_PASSES = 4
LAST_PAGE = r"\pageref*{LastPage}"
KEEP_BUILDS = 3  # finished previews kept per document, so pages that are still loading stay available
NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
SP_PER_POINT = 65536 * 72.27 / 72  # SyncTeX measures in TeX "scaled points", PDF in points


class BuildError(Exception):
    """pdflatex could not make a PDF. `line` is the line of the .tex file it stopped at, if known."""

    def __init__(self, message: str, line: int | None = None, details: str = "") -> None:
        super().__init__(message)
        self.line, self.details = line, details


class Superseded(Exception):
    """A newer version of the same document is waiting, so this one is not worth building."""


@dataclass
class Build:
    id: str
    pdf: Path
    pages: int
    boxes: list = field(default_factory=list)


class Builder:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.dir = root / "build" / "editor"
        self.builds: dict[str, Build] = {}
        self._history: dict[str, list[str]] = defaultdict(list)
        self._locks: dict[str, threading.Lock] = defaultdict(threading.Lock)
        self._latest: dict[str, int] = {}
        self._count = itertools.count(1)
        self._run_id = f"{os.getpid():x}"
        self._drawing = threading.BoundedSemaphore(4)
        self._page_locks: dict[str, threading.Lock] = defaultdict(threading.Lock)

    # ---------------------------------------------------------------- PDF

    def compile(self, slot: str, tex: str, positions: dict | None = None, layout: Layout | None = None, final=False) -> Build:
        """Compile `tex`. `slot` names the document: builds of one document wait for each other.

        A preview is a single pass. A final build repeats until page numbers and bookmarks have settled.
        """
        ticket = next(self._count)
        if not final:
            self._latest[slot] = ticket
        with self._locks[slot]:
            if not final and self._latest[slot] != ticket:
                raise Superseded
            folder = self.dir / slot
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "doc.tex").write_text(tex, encoding="utf-8", newline="\n")
            for _ in range(MAX_PASSES if final else 2 if LAST_PAGE in tex else 1):
                before = self._aux(folder)
                log = self._pdflatex(folder)
                if self._aux(folder) == before or (not final and _last_page(before[0]) == _page_count(log)):
                    break
            build = Build(f"{slot}-{self._run_id}-{ticket}", folder / f"{ticket}.pdf", _page_count(log))
            os.replace(folder / "doc.pdf", build.pdf)
            if positions and layout:
                build.boxes = find_boxes(folder / "doc.synctex.gz", positions, layout)
            self._remember(slot, build)
            return build

    def _pdflatex(self, folder: Path) -> str:
        if shutil.which("pdflatex") is None:
            raise BuildError("pdflatex was not found. Install MiKTeX (miktex.org/download), then restart the editor.")
        # Runs in the project folder, so images such as signature-cropped.png are found as they are by hand.
        place = folder.relative_to(self.root).as_posix()
        command = ["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "-synctex=1"]
        try:
            result = subprocess.run(
                [*command, f"-output-directory={place}", f"{place}/doc.tex"],
                cwd=self.root, stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT, **NO_WINDOW,
            )
        except subprocess.TimeoutExpired:
            self._forget_aux(folder)
            raise BuildError(
                "pdflatex did not finish. If MiKTeX is asking to install a package, answer that window and try again."
            ) from None
        log_file = folder / "doc.log"
        log = log_file.read_text(encoding="utf-8", errors="replace") if log_file.exists() else ""
        if result.returncode != 0 or not (folder / "doc.pdf").exists():
            self._forget_aux(folder)  # a stopped run can leave half-written files that break the next one
            raise explain(log or result.stdout.decode("utf-8", "replace"))
        return log

    @staticmethod
    def _aux(folder: Path) -> list[bytes]:
        return [path.read_bytes() if path.exists() else b"" for path in (folder / "doc.aux", folder / "doc.out")]

    @staticmethod
    def _forget_aux(folder: Path) -> None:
        for name in ("doc.aux", "doc.out"):
            (folder / name).unlink(missing_ok=True)

    def _remember(self, slot: str, build: Build) -> None:
        self.builds[build.id] = build
        history = self._history[slot]
        history.append(build.id)
        while len(history) > KEEP_BUILDS:
            old = self.builds.pop(history.pop(0))
            for path in old.pdf.parent.glob(f"{old.pdf.stem}*"):
                if path.name.split(".")[0].split("-")[0] == old.pdf.stem:
                    try:
                        path.unlink()
                    except OSError:  # still being read; clean() gets it next time
                        pass

    def clean(self) -> None:
        """Remove previews left behind by earlier runs."""
        for path in self.dir.glob("*/*"):
            if re.fullmatch(r"\d+(-\d+)?\.(pdf|svg)", path.name):
                try:
                    path.unlink()
                except OSError:
                    pass

    # ---------------------------------------------------------------- pages

    @staticmethod
    def can_draw() -> bool:
        """pdftocairo comes with MiKTeX. Without it the browser shows the PDF itself."""
        return shutil.which("pdftocairo") is not None

    def page(self, build_id: str, number: int) -> Path:
        """One page as an SVG file, which stays sharp at every zoom level."""
        build = self.builds[build_id]
        if not 1 <= number <= build.pages:
            raise KeyError(number)
        target = build.pdf.with_name(f"{build.pdf.stem}-{number}.svg")
        with self._page_locks[str(target)]:
            if not target.exists():
                with self._drawing:
                    draw_page(build.pdf, number, target)
        return target


def draw_page(pdf: Path, number: int, target: Path) -> None:
    command = ["pdftocairo", "-svg", "-f", str(number), "-l", str(number), str(pdf), str(target)]
    subprocess.run(command, check=True, stdin=subprocess.DEVNULL, capture_output=True, timeout=60, **NO_WINDOW)


# --------------------------------------------------------------------------
# Reading what pdflatex left behind
# --------------------------------------------------------------------------


def _last_page(aux: bytes) -> int | None:
    """The number of pages that was known before the last pass, for footers such as "1 / 8"."""
    m = re.search(rb"\\newlabel\{LastPage\}\{\{[^{}]*\}\{(\d+)\}", aux)
    return int(m.group(1)) if m else None


def _page_count(log: str) -> int:
    m = re.search(r"\((\d+)pages?,", re.sub(r"\s", "", log))  # the log wraps long lines anywhere
    return int(m.group(1)) if m else 1


def explain(log: str) -> BuildError:
    """Turn the first error in a pdflatex log into something readable."""
    lines = log.splitlines()
    at = next((i for i, line in enumerate(lines) if line.startswith("!")), None)
    if at is None:
        return BuildError("pdflatex stopped without saying why.", details="\n".join(lines[-15:]))
    chunk = lines[at : at + 14]
    text = " ".join(line.strip() for line in chunk[:4])
    where = re.search(r"^l\.(\d+) ?(.*)$", "\n".join(chunk), re.M)
    line = int(where.group(1)) if where else None
    if m := re.search(r"File [`']([^']+)\.(sty|cls)' not found", text):
        message = f"The LaTeX package “{m.group(1)}” is not installed. Install it in MiKTeX Console, then try again."
    elif m := re.search(r"File [`']([^']+)' not found", text):
        message = f"The file “{m.group(1)}” is not in the project folder."
    elif m := re.search(r"Unicode character (\S+)", text):
        message = f"This template's fonts have no “{m.group(1)}”. Remove or replace that character."
    elif re.search(r"File ended while scanning|Runaway argument|Extra \}|Missing [{}] inserted|Too many \}", text):
        message = "The curly braces { } in some raw LaTeX do not match up."
    elif "Undefined control sequence" in text and where:
        # TeX breaks the line right after the command, first where it was used, then where that was used, and so on.
        command = re.findall(r"\\[A-Za-z@]+", chunk[1]) or re.findall(r"\\[A-Za-z@]+", where.group(2))
        message = f"LaTeX does not know the command {command[-1] if command else 'on this line'}."
    else:
        message = "LaTeX stopped: " + re.sub(r"^(LaTeX|Package \w+) Error: ", "", lines[at].lstrip("! ")).strip()
    return BuildError(message, line, "\n".join(chunk).strip())


RECORD_RE = re.compile(r"([\[(hvxkgr$])(\d+),(\d+):(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?")
SAME_AREA = 20  # points; rows of one item that are further apart (a title and its footnote) get separate boxes


def find_boxes(synctex: Path, positions: dict[str, tuple[int, int]], layout: Layout) -> list[dict]:
    """Where each id in `positions` (id -> first and last line in the .tex file) is printed.

    Returns [{id, page, x, y, w, h}] with coordinates as fractions of the page, larger boxes first.
    """
    try:
        records = gzip.decompress(synctex.read_bytes()).decode("utf-8", "replace").split("\n")
    except OSError:
        return []
    rows = _read_rows(records, layout)
    boxes = []
    for key, (first, last) in positions.items():
        areas: list[list] = []  # [page, left, top, right, bottom]
        for page, line, inner, left, top, right, bottom in rows:
            if not first <= line <= last:
                continue
            if len({first <= number <= last for number in inner}) == 2:  # a line shared with others, e.g. of contacts
                continue
            area = areas[-1] if areas else None
            if area and area[0] == page and top - area[4] < SAME_AREA and area[2] - bottom < SAME_AREA:
                area[1:] = min(area[1], left), min(area[2], top), max(area[3], right), max(area[4], bottom)
            else:
                areas.append([page, left, top, right, bottom])
        for page, left, top, right, bottom in areas:
            boxes.append({"id": key, "page": page, "x": left / layout.width, "y": top / layout.height,
                          "w": (right - left) / layout.width, "h": (bottom - top) / layout.height})
    return sorted(boxes, key=lambda box: -box["w"] * box["h"])


def _read_rows(records: list[str], layout: Layout) -> list[tuple]:
    """Every printed row as (page, source line, lines of the rows inside it, left, top, right, bottom), in points.

    What TeX adds when a paragraph ends carries the line of whatever ended it, often the next bullet. The lowest
    line number inside a row is therefore the one its text came from.
    """
    main = next((m.group(1) for r in records if (m := re.match(r"Input:(\d+):.*doc\.tex$", r))), "1")
    rows = []
    page, stack = 0, []  # open boxes: [kind, left, top, right, bottom, lowest line, holds columns, lines inside]
    for record in records:
        if record[:1] == "{":
            page, stack = int(record[1:]), []
        elif record[:1] in ("]", ")") and stack:
            kind, *area, line, columns, inner = stack.pop()
            if kind == "(" and line and not columns and (area := _visible(area, stack, layout)):
                rows.append((page, line, inner, *area))
                inner = inner | {line}
            if kind == "[" and inner:  # a column: it has rows of its own, unlike the small box that draws an underscore
                for box in stack:
                    box[6] = True
            if stack:
                stack[-1][7] |= inner
        elif m := RECORD_RE.match(record):
            kind, line = m.group(1), int(m.group(3))
            if stack:
                if m.group(2) == main:
                    stack[-1][5] = min(stack[-1][5] or line, line)
            if kind in "[(":
                x, y, width, height, depth = (int(m.group(i) or 0) / SP_PER_POINT for i in range(4, 9))
                stack.append([kind, x, y - height, x + width, y + depth, 0, False, set()])
    return rows


def _visible(area: list[float], around: list, layout: Layout) -> list[float] | None:
    """The part of a row inside its surrounding boxes (a scaled image reports its original size) and the margins."""
    for kind, *outer, _, _, _ in reversed(around):
        if kind == "(" and outer[2] - outer[0] > 0.1 and outer[3] - outer[1] > 0.1:
            area = [max(area[0], outer[0]), max(area[1], outer[1]), min(area[2], outer[2]), min(area[3], outer[3])]
    if not layout.top - 2 <= (area[1] + area[3]) / 2 <= layout.bottom + 2:  # page header or footer
        return None
    area[0], area[2] = max(area[0], layout.left - 4), min(area[2], layout.right + 4)
    return area if area[2] - area[0] > 1 and area[3] - area[1] > 1 else None
