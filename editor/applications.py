"""The job applications the user keeps track of. They are in applications/applications.json, one object for each:

    id        a short name for it
    company, role, status, link, ad, deadline, applied, next, nextdate, contact, notes
    street, city, industry   what a letter to the company needs to know
    letter, resume   the documents that belong to it, as paths in the project
    folder    the folder inside applications/ with the files made for sending
    log       [[time, status], ...], the oldest first

Dates are written as 2027-01-31. Everything the user did not fill in is "".
"""

from __future__ import annotations

import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from store import Problem, plain_name, write_json

STATUSES = ("preparing", "applied", "interview", "offer", "accepted", "rejected", "withdrawn")
TEXTS = ("company", "role", "link", "ad", "contact", "notes", "next", "letter", "resume", "street", "city", "industry")
DATES = ("deadline", "applied", "nextdate")
KEPT = ("id", "created", "log", "folder")  # what the user does not type in
MAX_TEXT = 40_000
KEEP_DAYS = 30  # one copy of the list is kept for each of the last days it was changed on


class Applications:
    def __init__(self, root: Path, own: Path) -> None:
        self.folder, self.copies = root / "applications", own / "backups" / "applications"
        self.file = self.folder / "applications.json"
        self._changing = threading.Lock()

    def _read(self) -> list[dict]:
        try:
            return json.loads(self.file.read_text(encoding="utf-8"))["applications"]
        except FileNotFoundError:
            return []
        except (OSError, ValueError, KeyError, TypeError):
            # Never go on with an empty list here: the next change would overwrite everything.
            raise Problem(f"{self.file} cannot be read. Repair it, or put back a copy from {self.copies}.", 500) from None

    def _write(self, applications: list[dict]) -> None:
        if self.file.exists():
            copy = self.copies / time.strftime("%Y%m%d.json")
            if not copy.exists():
                self.copies.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(self.file, copy)
                for old in sorted(self.copies.glob("*.json"))[:-KEEP_DAYS]:
                    old.unlink()
        write_json(self.file, {"applications": applications})

    def list(self) -> dict:
        """All applications, the newest first, each with the `files` in its folder."""
        return {"applications": [self._with_files(one) for one in sorted(self._read(), key=lambda one: -one["created"])]}

    def _with_files(self, application: dict) -> dict:
        folder = self.folder / application["folder"] if application.get("folder") else None
        files = sorted(folder.glob("*.*"), key=lambda file: file.name) if folder and folder.is_dir() else []
        return {**application, "files": [{"name": file.name, "when": file.stat().st_mtime} for file in files]}

    def get(self, wanted: str) -> dict:
        for application in self._read():
            if application["id"] == wanted:
                return application
        raise Problem("This application is not in the list any more.", 404)

    def change(self, wanted: str | None, changes: dict) -> dict:
        """Change some facts about an application, or add one when `wanted` is None. Returns all of it."""
        for name, value in changes.items():
            if name in DATES:
                valid = value == "" or _is_date(value)
            else:
                valid = value in STATUSES if name == "status" else name in TEXTS and isinstance(value, str) and len(value) <= MAX_TEXT
            if not valid:
                raise Problem(f"“{str(value)[:60]}” cannot be used as {name}.", 422)
        with self._changing:
            applications = self._read()
            application = next((one for one in applications if one["id"] == wanted), None)
            if application is None:
                if wanted is not None:
                    raise Problem("This application is not in the list any more.", 404)
                application = {name: "" for name in (*TEXTS, *DATES, "folder")}
                application.update(id=uuid.uuid4().hex[:8], created=time.time(), status="", log=[])
                changes = {"status": "preparing", **changes}
                applications.append(application)
            if changes.get("status", application["status"]) != application["status"]:
                application["log"].append([time.time(), changes["status"]])
                if changes["status"] == "applied" and not application["applied"]:
                    changes = {"applied": time.strftime("%Y-%m-%d"), **changes}
            application.update(changes)
            self._write(applications)
        return self._with_files(application)

    def remove(self, wanted: str) -> dict:
        """Take an application off the list. The files made for sending stay in their folder."""
        with self._changing:
            applications = self._read()
            self._write([one for one in applications if one["id"] != wanted])
        return {}

    def put_back(self, application: dict) -> dict:
        """Undo remove(): add an application again as it was."""
        texts = {name: application.get(name) for name in (*TEXTS, *DATES, *KEPT, "status")}
        if not (isinstance(texts["log"], list) and isinstance(texts["created"], (int, float)) and re.fullmatch(r"[0-9a-f]{8}", str(texts["id"]))):
            raise Problem("That is not an application.", 422)
        with self._changing:
            applications = [one for one in self._read() if one["id"] != texts["id"]]
            self._write([*applications, texts])
        return self._with_files(texts)

    def renamed(self, name: str, new: str) -> None:
        """A document got another file name."""
        with self._changing:
            applications = self._read()
            mine = [(one, key) for one in applications for key in ("letter", "resume") if one[key] == name]
            for application, key in mine:
                application[key] = new
            if mine:
                self._write(applications)

    def folder_for(self, wanted: str) -> Path:
        """The folder for the files that are sent with an application. Made when it is needed first."""
        with self._changing:
            applications = self._read()
            application = next((one for one in applications if one["id"] == wanted), None)
            if application is None:
                raise Problem("This application is not in the list any more.", 404)
            if not application.get("folder"):
                name = plain_name(f"{application['company']} {application['role']}") or "application"
                taken = {one.get("folder") for one in applications} | {path.name for path in self.folder.glob("*")}
                application["folder"] = next(one for one in (name, *(f"{name}-{n}" for n in range(2, 1000))) if one not in taken)
                self._write(applications)
        folder = self.folder / application["folder"]
        folder.mkdir(parents=True, exist_ok=True)
        return folder


def _is_date(value) -> bool:
    try:
        return isinstance(value, str) and time.strftime("%Y-%m-%d", time.strptime(value, "%Y-%m-%d")) == value
    except ValueError:
        return False
