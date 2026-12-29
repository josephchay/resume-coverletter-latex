"""Files for other people, made from the documents: PDFs with a proper name, several PDFs in one, and Word documents."""

from __future__ import annotations

import itertools
import re
import shutil
import subprocess
import time
from pathlib import Path

import word
from build import NO_WINDOW
from library import Library
from store import Problem

ATTACHMENTS = "attachments"  # folder with the certificates and other PDFs that can be added to an application
KEEP = 24 * 3600  # seconds that a file stays available for downloading
FORBIDDEN_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')  # what file names cannot have on Windows

_count = itertools.count(1)


def export(library: Library, data: dict) -> dict:
    """Make one file.

    data: {"documents": [{"path", "rev", "doc"}, ...]   what goes in, in this order; without "doc" the saved file is used
           "extras": ["certificate.pdf", ...]           PDFs from the attachments folder that are added at the end
           "name": file name without its ending, "format": "pdf" or "docx",
           "application": id}                           put the file in this application's folder instead of offering it for download

    Returns {"name": file name, "url": where the browser finds it}.
    """
    wanted = "docx" if data.get("format") == "docx" else "pdf"
    name = _file_name(data.get("name") or "") or "Document"
    drafts = [(one["path"], *_content(library, one)) for one in data["documents"]]
    extras = [attachment(library, extra) for extra in data.get("extras") or []]
    folder = _workplace(library)
    file = folder / f"document.{wanted}"
    if wanted == "docx":
        (_, _, doc), = drafts
        signature = doc["signature"] if doc["kind"] == "letter" else {}
        picture = library.root / signature["image"] if signature.get("image") and not signature["hidden"] else None
        file.write_bytes(word.write(doc, picture if picture and picture.is_file() else None))
    else:
        parts = [library.finished(path, rev, doc) for path, rev, doc in drafts] + extras
        if len(parts) == 1:
            shutil.copyfile(parts[0], file)
        else:
            _join(parts, file)
    if application := data.get("application"):
        target = library.applications.folder_for(application) / f"{name}.{wanted}"
        try:
            shutil.copyfile(file, target)
        except PermissionError:
            raise Problem(f"{target.name} is open in another program. Close it there and try again.", 409) from None
        return {"name": target.name, "url": f"sent/{application}/{target.name}"}
    file = file.rename(folder / f"{name}.{wanted}")
    return {"name": file.name, "url": f"export/{folder.name}/{file.name}"}


def _file_name(text: str) -> str:
    return " ".join(FORBIDDEN_RE.sub(" ", text).split())[:120].strip(" .")


def _content(library: Library, one: dict) -> tuple[str, dict]:
    if one.get("doc"):
        return one["rev"], one["doc"]
    opened = library.open(one["path"])
    return opened["rev"], opened["doc"]


def _workplace(library: Library) -> Path:
    """A new folder for one export. Old ones are removed."""
    place = library.own / "exports"
    for old in place.glob("*"):
        if time.time() - old.stat().st_mtime > KEEP:
            shutil.rmtree(old, ignore_errors=True)
    folder = place / f"{time.strftime('%H%M%S')}-{next(_count)}"
    folder.mkdir(parents=True)
    return folder


def _join(parts: list[Path], target: Path) -> None:
    """Several PDFs in one. The names given to pdfunite are plain, because it cannot read all others."""
    if shutil.which("pdfunite") is None:
        raise Problem("Joining PDFs needs pdfunite, which comes with MiKTeX. Export them one by one instead.")
    copies = [target.with_name(f"part{number}.pdf") for number in range(len(parts))]
    for part, copy in zip(parts, copies):
        shutil.copyfile(part, copy)
    result = subprocess.run(["pdfunite", *(copy.name for copy in copies), target.name], cwd=target.parent, stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=120, **NO_WINDOW)
    said = result.stderr.decode("utf-8", "replace")
    if result.returncode or not target.exists():
        broken = next((part.name for part, copy in zip(parts, copies) if copy.name in said), "one of the PDFs")
        raise Problem(f"The PDFs cannot be joined: {broken} is damaged or protected.", 422)
    for copy in copies:
        copy.unlink()


def exported(library: Library, rest: str) -> Path:
    """A file made by export(), by the last part of its address."""
    folder, _, name = rest.partition("/")
    return _inside(library.own / "exports" / Path(folder).name, name)


def sent(library: Library, rest: str) -> Path:
    """A file in the folder of an application."""
    application, _, name = rest.partition("/")
    return _inside(library.applications.folder / (library.applications.get(application).get("folder") or "-"), name)


def _inside(folder: Path, name: str) -> Path:
    if not folder.is_dir() or name not in {file.name for file in folder.iterdir() if file.is_file()}:
        raise Problem("That file is gone.", 404)
    return folder / name


# --------------------------------------------------------------------------
# Certificates and other PDFs
# --------------------------------------------------------------------------


def attachments(library: Library) -> list[str]:
    return sorted((file.name for file in (library.root / ATTACHMENTS).glob("*.pdf")), key=str.lower)


def attachment(library: Library, name: str) -> Path:
    return _inside(library.root / ATTACHMENTS, name)


def add_attachment(library: Library, name: str, data: bytes) -> dict:
    if not data.lstrip()[:5].startswith(b"%PDF-"):
        raise Problem("Only PDF files can be added.")
    stem = _file_name(Path(name).stem) or "attachment"
    folder = library.root / ATTACHMENTS
    folder.mkdir(exist_ok=True)
    target = next(
        path for path in itertools.chain([folder / f"{stem}.pdf"], (folder / f"{stem} ({n}).pdf" for n in itertools.count(2)))
        if not path.exists() or path.read_bytes() == data
    )
    target.write_bytes(data)
    return {"name": target.name}
