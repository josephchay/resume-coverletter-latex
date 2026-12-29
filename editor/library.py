"""The .tex files on disk: listing, opening, previewing and saving them."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from applications import Applications
from build import Build, BuildError, Builder, draw_page
from history import TIME_FORMAT, History, rev_of, slot
from latex import Unsupported, plain_text
from letter import Letter
from page import Layout, installed_fonts, read_layout, same_setup
from resume import Resume
from store import Problem, plain_name, read_json, write_json

TRASH_SHOWN = 30
MAIN = "rs.tex"  # the resume that all others come from
LETTERS, RESUMES = "letters", "resumes"  # folders for the letters written in the editor, and for other versions of the resume
FOLDERS = {"templates": ".", "letters": LETTERS, "resumes": RESUMES}  # where each kind of document is, also inside the trash
NAME_RE = re.compile(r"\w[\w .()&,'+-]*(?<![ .])")  # file names that work everywhere
RESERVED_RE = re.compile(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", re.I)  # names Windows keeps for itself
IMAGE_TYPES = {b"\x89PNG\r\n\x1a\n": ".png", b"\xff\xd8\xff": ".jpg"}


@dataclass
class Draft:
    """An edited document as LaTeX, and which of its lines print which item."""

    text: str
    positions: dict[str, tuple[int, int]]
    layout: Layout

    def item_at(self, line: int | None) -> str | None:
        """The most specific item written at a line of the .tex file."""
        if line is None:
            return None
        inside = [(last - first, key) for key, (first, last) in self.positions.items() if first <= line <= last]
        if inside:
            return min(inside)[1]
        before = [(first, key) for key, (first, _) in self.positions.items() if first <= line]
        return max(before)[1] if before else None


class Library:
    def __init__(self, root: Path, builder: Builder) -> None:
        self.root, self.builder = root, builder
        self.own = root / "build" / "editor"
        self.settings = self.own / "settings.json"
        self.history = History(root, self.own)
        self.applications = Applications(root, self.own)
        self._bases: dict[str, tuple[Resume | Letter, str]] = {}  # version -> (parsed file, its line ending)
        self._saving = threading.Lock()
        self.fonts = installed_fonts()

    # ---------------------------------------------------------------- finding and reading

    def path(self, name: str) -> Path:
        """A .tex file of this project. Anything outside the project folder and its letters and resumes is refused."""
        path = Path(name)
        if path.suffix != ".tex" or path.is_absolute() or path.parent.as_posix() not in FOLDERS.values() or ":" in name:
            raise Problem(f"“{name}” is not a .tex file of this project.")
        return self.root / path

    def _new_path(self, name: str, old: Path | None = None) -> Path:
        """The same for a file that does not exist yet. `old` may get the same name with other capitals."""
        stem = name.removesuffix(".tex").rpartition("/")[2]
        if not NAME_RE.fullmatch(stem) or RESERVED_RE.fullmatch(stem):
            raise Problem(f"“{stem}” cannot be used as a file name.")
        path = self.path(name)
        if path.exists() and not (old and path.samefile(old)):
            raise Problem(f"{name} already exists. Choose another name.", 409)
        return path

    def files(self) -> dict:
        """Everything the page needs to know about the project."""
        found = self.list()
        return {
            **found, "images": self.images(), "draws": self.builder.can_draw(), "ignored": self._setting("ignored"),
            "contact": self._contact(found["resumes"][0]["path"]) if found["resumes"] else {}, "trash": self.trash(), "fonts": self.fonts,
        }

    def _setting(self, name: str) -> dict:
        return read_json(self.settings, {}).get(name, {})

    def ignore(self, name: str, ids: list, on: bool) -> dict:
        """Remember which findings of the Check tab the user does not want to see for a document."""
        self.path(name)
        with self._saving:
            settings = read_json(self.settings, {})
            ignored = settings.setdefault("ignored", {})
            ignored[name] = [one for one in ignored.get(name, []) if one not in ids] + (ids if on else [])
            write_json(self.settings, settings)
        return {"ignored": ignored}

    def _contact(self, name: str) -> dict:
        """Phone and email address in the resume, to compare the letters with."""
        try:
            header = self._parse(self.path(name).read_bytes(), name).doc["header"] or {}
        except (OSError, Problem):
            return {}
        found = {}
        for contact in header.get("contacts", []):
            for kind, icon in (("phone", "Phone"), ("email", "Envelope")):
                if icon in contact["icon"] and not contact["hidden"]:
                    found.setdefault(kind, plain_text(contact["text"]).strip())
        return found

    def list(self) -> dict:
        found: dict[str, list] = {"resumes": [], "letters": [], "templates": []}
        for path in [path for folder in FOLDERS.values() for path in (self.root / folder).glob("*.tex")]:
            try:
                text = path.read_text(encoding="utf-8")
                kind = "resumes" if Resume.matches(text) else "letters" if Letter.matches(text) else None
                if kind is None:
                    continue
                item = {"path": path.relative_to(self.root).as_posix(), "modified": path.stat().st_mtime}
                if kind == "letters":
                    fields = Letter(text).doc["fields"]
                    item["company"] = plain_text(fields.get("companyname"))
                    item["role"] = plain_text(fields.get("senderrole") or fields.get("subject"))
                    item["blank"] = any(value is None for value in fields.values())  # has {PLACEHOLDERS} to fill in
                    kind = "letters" if path.parent != self.root else "templates"
                found[kind].append(item)
            except (OSError, ValueError):
                continue
        found["resumes"].sort(key=lambda item: (item["path"] != MAIN, "/" in item["path"], item["path"]))
        found["letters"].sort(key=lambda item: -item["modified"])
        found["templates"].sort(key=lambda item: (not item["blank"], item["path"]))
        return found

    def open(self, name: str) -> dict:
        path = self.path(name)
        if not path.exists():
            raise Problem(f"{name} does not exist any more.", 404)
        raw = path.read_bytes()
        rev = rev_of(raw)
        base = self._parse(raw, name)
        self.history.keep(name, raw, path.stat().st_mtime)
        return {"path": name, "rev": rev, "disk": rev, "kind": base.doc["kind"], "doc": base.doc, "draft": self._unsaved(name)}

    def version(self, name: str) -> dict:
        """What is on disk now, for noticing changes made outside the editor."""
        path = self.path(name)
        return {"disk": rev_of(path.read_bytes()) if path.exists() else None}

    # ---------------------------------------------------------------- earlier versions and unsaved work

    def versions(self, name: str) -> dict:
        path = self.path(name)
        return {"versions": self.history.list(name, path.read_bytes() if path.exists() else None)}

    def earlier(self, name: str, wanted: str) -> dict:
        """An earlier version of a document, in the same form as open() returns it."""
        self.path(name)
        raw = self.history.read(name, wanted)
        if raw is None:
            raise Problem("That version is not there any more.", 404)
        doc = self._parse(raw, "This version").doc
        return {"rev": rev_of(raw), "kind": doc["kind"], "doc": doc}

    def keep_draft(self, key: str, draft: dict | None) -> dict:
        """Remember unsaved work, in case the window is closed or the computer stops. None: there is nothing unsaved."""
        file = self.own / "drafts" / f"{slot(key)}.json"
        if draft:
            write_json(file, {**draft, "key": key, "when": time.time()})
        else:
            file.unlink(missing_ok=True)
        return {}

    def drafts(self) -> dict:
        """Letters that were never saved: each as open() returns it, with its unsaved content in `draft`."""
        found = []
        for file in (self.own / "drafts").glob("*.json"):
            draft = read_json(file, {})
            if draft.get("doc") and not draft.get("path"):
                try:
                    base = self._base(draft["rev"])[0]
                except Problem:
                    continue
                found.append({"path": None, "rev": draft["rev"], "disk": "", "kind": base.doc["kind"], "doc": base.doc, "draft": draft})
        return {"drafts": sorted(found, key=lambda one: one["draft"]["when"])}

    def _unsaved(self, name: str) -> dict | None:
        draft = read_json(self.own / "drafts" / f"{slot(name)}.json", None)
        try:
            self._base(draft["rev"])
        except (TypeError, KeyError, Problem):
            return None
        return draft

    def _parse(self, raw: bytes, name: str) -> Resume | Letter:
        rev = rev_of(raw)
        if rev not in self._bases:
            try:
                text = raw.decode("utf-8").replace("\r\n", "\n")
                kind = next(kind for kind in (Resume, Letter) if kind.matches(text))
                self._bases[rev] = (kind(text), "\r\n" if b"\r\n" in raw else "\n")
            except UnicodeDecodeError:
                raise Problem(f"{name} is not saved as UTF-8 text, so the editor cannot read it.") from None
            except StopIteration:
                raise Problem(f"{name} is not built like this project's resume or cover letters.") from None
            except Unsupported as err:
                raise Problem(f"{name} has LaTeX the editor cannot read: {err}.") from None
        return self._bases[rev][0]

    def _base(self, rev: str) -> tuple[Resume | Letter, str]:
        """The version of a file that the page is editing. Found again on disk after the editor was restarted."""
        if rev not in self._bases:
            if not re.fullmatch(r"[0-9a-f]{12}", rev):
                raise Problem("Unknown version.")
            raw = self.history.find(rev)
            if raw is None:
                raise Problem("The editor no longer has the version you opened. Reload the page.", 410)
            self._parse(raw, "This version")
        return self._bases[rev]

    # ---------------------------------------------------------------- previewing and saving

    def _draft(self, rev: str, doc: dict) -> Draft:
        """Write an edited document as LaTeX, and prove that reading it back gives the same document."""
        base, _ = self._base(rev)
        try:
            text = base.render(doc)
        except ValueError as err:
            raise Problem(str(err), 422) from None
        try:
            again = type(base)(text)
            same = again.outline(again.doc) == base.outline(doc) and same_setup(again.doc["setup"], doc["setup"])
        except Unsupported:
            same = False
        if not same:
            raise Problem(
                "The last change cannot be written as LaTeX without damaging other text, so it was not used. "
                "Undo it, or edit the .tex file for this one.", 422,
            )
        ids = {mine["id"]: theirs["id"] for mine, theirs in zip(again.walk(again.doc), base.walk(doc))}
        positions = {}
        for key, lines in again.positions().items():
            node_id, dot, part = key.partition(".")
            positions[ids.get(node_id, node_id) + dot + part] = lines
        return Draft(text, positions, read_layout(text))

    def _build(self, name: str, draft: Draft, final: bool = False) -> Build:
        try:
            return self.builder.compile(slot(name), draft.text, draft.positions, draft.layout, final)
        except BuildError as err:
            item = draft.item_at(err.line)
            raise Problem(str(err), 422, reason="latex", item=item, details=err.details) from None

    @staticmethod
    def _describe(build: Build, draft: Draft) -> dict:
        size = {"width": draft.layout.width, "height": draft.layout.height}
        return {"build": build.id, "pages": build.pages, "boxes": build.boxes, **size}

    def preview(self, name: str, rev: str, doc: dict, aside: str = "") -> dict:
        """Make the PDF of an edited document. `name` is its path, or any other name for a letter that has none yet.
        `aside` is added for a PDF that is only looked at, such as the one of an earlier version."""
        draft = self._draft(rev, doc)
        return self._describe(self._build((name or "new letter") + aside, draft), draft)

    def finished(self, name: str, rev: str, doc: dict) -> Path:
        """The PDF of a document as it would be saved, page numbers and all, without saving it."""
        return self._build(f"{name} finished", self._draft(rev, doc), final=True).pdf

    def save(self, name: str | None, rev: str, disk: str, doc: dict, tex_only=False, force=False, copy=False) -> dict:
        """Write the .tex file and the PDF next to it. `name` is None for a new letter, which gets a name here."""
        draft = self._draft(rev, doc)
        with self._saving:
            path = self._new_path(name) if name and copy else self.path(name) if name else self._new_letter(doc)
            name = path.relative_to(self.root).as_posix()
            old = path.read_bytes() if path.exists() else None
            if old is not None and not force and rev_of(old) != disk:
                raise Problem(f"{name} was changed outside the editor after you opened it.", 409, reason="changed")
            # LaTeX runs first: a document that does not compile must not replace one that does.
            build = None if tex_only else self._build(name, draft, final=True)
            ending = self._base(rev)[1] if old is None else "\r\n" if b"\r\n" in old else "\n"
            new = draft.text.replace("\n", ending).encode("utf-8")
            if old is not None:
                self.history.keep(name, old, path.stat().st_mtime)
            if new != old:
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(new)
            self.history.keep(name, new)
        result = {"path": name, "disk": rev_of(new), "saved": [path.name]}
        if build:
            result["preview"] = self._describe(build, draft)
            pdf = path.with_suffix(".pdf")
            try:
                shutil.copyfile(build.pdf, pdf)
                result["saved"].append(pdf.name)
            except PermissionError:
                result["warning"] = f"{pdf.name} is open in another program, so it was not updated. Close it there and save again."
        return result

    def _new_letter(self, doc: dict) -> Path:
        stem = plain_name(" ".join(plain_text(doc["fields"].get(key)) for key in ("companyname", "senderrole"))) or "letter"
        path = self.root / LETTERS / f"{stem}.tex"
        count = 1
        while path.exists():
            count += 1
            path = path.with_name(f"{stem}-{count}.tex")
        return path

    # ---------------------------------------------------------------- renaming and deleting

    def _own_file(self, name: str) -> Path:
        """The path of a document that may be renamed or deleted."""
        path = self.path(name)
        if name == MAIN:
            raise Problem(f"{MAIN} is your main resume, so it stays where it is. Make a version of it instead.")
        if not path.exists():
            raise Problem(f"{name} does not exist any more.", 404)
        return path

    def rename(self, name: str, stem: str) -> dict:
        """Give a document another file name in the same folder. Its PDF and its earlier versions go with it."""
        path = self._own_file(name)
        if "/" in stem or "\\" in stem:
            raise Problem("A file name cannot have a slash in it.")
        with self._saving:
            target = self._new_path((Path(name).parent / f"{stem}.tex").as_posix(), path)
            self._move([(file, target.with_suffix(file.suffix)) for file in (path.with_suffix(".pdf"), path)])
            new = target.relative_to(self.root).as_posix()
            if new == name:
                return {"path": name}
            self.history.rename(name, new)
            settings = read_json(self.settings, {})
            if name in settings.get("ignored", {}):
                settings["ignored"][new] = settings["ignored"].pop(name)
                write_json(self.settings, settings)
        self.applications.renamed(name, new)
        return {"path": new}

    def delete(self, name: str) -> dict:
        """Move a document to the editor's own trash folder. Returns a token for restore()."""
        path = self._own_file(name)
        kind = next(kind for kind, place in FOLDERS.items() if self.root / place == path.parent)
        token = f"{time.strftime(TIME_FORMAT)}-{path.stem}"
        folder = self.own / "trash" / token / kind
        folder.mkdir(parents=True, exist_ok=True)
        try:
            self._move([(file, folder / file.name) for file in (path.with_suffix(".pdf"), path)])
        except Problem:
            folder.rmdir()
            folder.parent.rmdir()
            raise
        return {"token": token}

    def restore(self, token: str) -> dict:
        folder = self.own / "trash" / Path(token).name
        moves = [(file, self._place_of(file, folder) / file.name) for file in self._trashed(folder)]
        for _, target in moves:
            if target.exists():
                raise Problem(f"There is a new {target.name}, so the deleted one stays in {folder}.", 409)
        self._move(moves)
        for empty in sorted(folder.glob("**"), reverse=True):
            empty.rmdir()
        return {"path": next((target.relative_to(self.root).as_posix() for _, target in moves if target.suffix == ".tex"), None)}

    def trash(self) -> list[dict]:
        """Documents deleted lately, newest first: [{token, when, kind, name, title}]."""
        found = []
        for folder in sorted((self.own / "trash").glob("*"), reverse=True)[:TRASH_SHOWN]:
            tex = next((file for file in self._trashed(folder) if file.suffix == ".tex"), None)
            stamp = re.match(r"\d{8}-\d{6}", folder.name)
            if tex is None or stamp is None:
                continue
            place = self._place_of(tex, folder)
            try:
                fields = Letter(tex.read_text(encoding="utf-8")).doc["fields"] if place.name == LETTERS else {}
            except (OSError, ValueError):
                fields = {}
            title = ", ".join(filter(None, (plain_text(fields.get(name)) for name in ("companyname", "senderrole"))))
            found.append({
                "token": folder.name, "when": time.mktime(time.strptime(stamp.group(), TIME_FORMAT)), "name": tex.stem, "title": title,
                "kind": next(kind for kind, where in FOLDERS.items() if self.root / where == place),
            })
        return found

    @staticmethod
    def _trashed(folder: Path) -> list[Path]:
        return [file for file in folder.glob("**/*") if file.is_file()]

    def _place_of(self, file: Path, folder: Path) -> Path:
        """Where a file in the trash was. Letters deleted before there were other kinds are not in a folder of their own."""
        return self.root / (LETTERS if file.parent == folder else FOLDERS[file.parent.name])

    @staticmethod
    def _move(moves: list[tuple[Path, Path]]) -> None:
        """Move all of these files, or none when one of them is in use."""
        done = []
        for file, target in moves:
            if not file.exists():
                continue
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                os.rename(file, target)
                done.append((file, target))
            except PermissionError:
                for was, now in done:
                    os.rename(now, was)
                raise Problem(f"{file.name} is open in another program. Close it there and try again.", 409) from None

    # ---------------------------------------------------------------- pictures

    def images(self) -> list[str]:
        return sorted(path.name for path in self.root.iterdir() if path.suffix.lower() in (".png", ".jpg", ".jpeg"))

    def image(self, name: str) -> Path:
        if name not in self.images():
            raise Problem("There is no such picture.", 404)
        return self.root / name

    def add_image(self, name: str, data: bytes) -> dict:
        suffix = next((suffix for start, suffix in IMAGE_TYPES.items() if data.startswith(start)), None)
        if suffix is None:
            raise Problem("Use a PNG or JPEG picture.")
        stem = re.sub(r"\W+", "-", Path(name).stem, flags=re.A).strip("-") or "signature"
        path = self.root / f"{stem}{suffix}"
        count = 1
        while path.exists() and path.read_bytes() != data:
            count += 1
            path = self.root / f"{stem}-{count}{suffix}"
        path.write_bytes(data)
        return {"name": path.name}

    def thumbnail(self, name: str) -> Path:
        """A small picture of the PDF saved next to a .tex file."""
        pdf = self.path(name).with_suffix(".pdf")
        if not pdf.exists() or not self.builder.can_draw():
            raise Problem("There is no PDF yet.", 404)
        target = self.own / "thumbnails" / f"{slot(name)}-{pdf.stat().st_mtime_ns}.svg"
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                draw_page(pdf, 1, target)
            except subprocess.CalledProcessError:
                raise Problem("The PDF cannot be read.", 404) from None
            for old in target.parent.glob(f"{slot(name)}-*.svg"):
                if old != target:
                    old.unlink(missing_ok=True)
        return target
