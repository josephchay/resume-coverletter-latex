"""Earlier versions of a document: the copies the editor keeps, and the commits in git. Git is only read, never changed."""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

from build import NO_WINDOW

KEEP_COPIES = 100  # copies kept per document
TIME_FORMAT = "%Y%m%d-%H%M%S"
GIT_TIMEOUT = 10  # seconds


def rev_of(raw: bytes) -> str:
    """A short name for exactly this content of a file."""
    return hashlib.sha256(raw).hexdigest()[:12]


def slot(name: str) -> str:
    """A plain folder name for a document. The checksum keeps 'a b' and 'a-b' apart."""
    plain = re.sub(r"[^A-Za-z0-9]+", "-", name.removesuffix(".tex")).strip("-")[:60]
    return f"{plain}-{hashlib.sha256(name.encode()).hexdigest()[:4]}"


class History:
    def __init__(self, root: Path, own: Path) -> None:
        self.root, self.copies, self.others = root, own / "backups", own / "bases"

    def keep(self, name: str, raw: bytes, when: float | None = None) -> None:
        """Keep a copy of a document, unless there is one with the same content. `when` is when it was written."""
        folder = self.copies / slot(name)
        if any(folder.glob(f"*-{rev_of(raw)}.tex")):
            return
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{time.strftime(TIME_FORMAT, time.localtime(when))}-{rev_of(raw)}.tex").write_bytes(raw)
        for old in sorted(folder.glob("*.tex"))[:-KEEP_COPIES]:
            old.unlink()

    def rename(self, name: str, new: str) -> None:
        """A document got another name: its copies belong to that one from now on."""
        old, target = self.copies / slot(name), self.copies / slot(new)
        if old.exists():
            target.mkdir(parents=True, exist_ok=True)
            for copy in old.glob("*.tex"):
                os.replace(copy, target / copy.name)
            old.rmdir()

    def find(self, rev: str) -> bytes | None:
        """The content with this version, whichever document it belongs to."""
        for folder, pattern in ((self.copies, f"*/*-{rev}.tex"), (self.others, f"{rev}.tex")):
            if found := next(folder.glob(pattern), None):
                return found.read_bytes()
        return None

    def list(self, name: str, now: bytes | None) -> list[dict]:
        """All earlier versions, newest first: [{id, when, note, current}]. `note` is the message of a git commit."""
        found = {}
        for blob, when, note in self._commits(name):
            found.setdefault(blob, {"id": blob, "when": when, "note": note})
        for copy in (self.copies / slot(name)).glob("*.tex"):
            stamp, _, rev = copy.stem.rpartition("-")
            blobs = _blobs(copy.read_bytes())
            if not any(blob in found for blob in blobs):
                found[blobs[0]] = {"id": rev, "when": time.mktime(time.strptime(stamp, TIME_FORMAT)), "note": None}
        for blob in _blobs(now) if now is not None else ():
            if blob in found:
                found[blob]["current"] = True
        return sorted(found.values(), key=lambda item: -item["when"])

    def read(self, name: str, wanted: str) -> bytes | None:
        """The content of a version from list()."""
        if re.fullmatch(r"[0-9a-f]{12}", wanted):
            return self.find(wanted)
        if not any(blob == wanted for blob, _, _ in self._commits(name)):
            return None
        raw = self._git("cat-file", "blob", wanted)
        if raw:
            self.others.mkdir(parents=True, exist_ok=True)
            (self.others / f"{rev_of(raw)}.tex").write_bytes(raw)  # so that find() has it when it is edited
        return raw

    def _commits(self, name: str) -> list[tuple[str, int, str]]:
        """[(content, time, message)] of every commit that changed a file, newest first, also under earlier names."""
        log = self._git("log", "--follow", "--raw", "--no-abbrev", "--format=%x01%ct%x09%s", "--", name) or b""
        commits = []
        for entry in log.decode("utf-8", "replace").split("\x01")[1:]:
            head, _, rest = entry.partition("\n")
            when, _, note = head.partition("\t")
            if m := re.search(r"^:\d+ \d+ [0-9a-f]{40} ([0-9a-f]{40}) [AMRC]", rest, re.M):
                commits.append((m.group(1), int(when), note))
        return commits

    def _git(self, *args: str) -> bytes | None:
        if shutil.which("git") is None:
            return None
        env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0"}  # leave the repository alone even for its own housekeeping
        try:
            result = subprocess.run(["git", *args], cwd=self.root, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                    timeout=GIT_TIMEOUT, **NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            return None
        return result.stdout if result.returncode == 0 else None


def _blobs(raw: bytes) -> list[str]:
    """What git calls this content, as it is and with the line endings git may have changed."""
    unix = raw.replace(b"\r\n", b"\n")
    return [hashlib.sha1(b"blob %d\0" % len(text) + text).hexdigest() for text in (unix, raw)]
