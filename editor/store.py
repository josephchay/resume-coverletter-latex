"""Small JSON files for what the editor remembers, and the error that is shown to the user."""

from __future__ import annotations

import json
import os
import re
import threading
import unicodedata
from pathlib import Path


class Problem(Exception):
    """Something to tell the user. `status` is the HTTP status it is sent with, `extra` more facts for the page."""

    def __init__(self, message: str, status: int = 400, **extra) -> None:
        super().__init__(message)
        self.status, self.extra = status, extra


def plain_name(text: str) -> str:
    """A file name in small letters: "River Zoo, Otter Keeper" becomes river-zoo-otter-keeper."""
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", text)[:60].strip("-")


def read_json(path: Path, otherwise):
    """What is in the file, or `otherwise` when there is none or it cannot be read."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return otherwise


def write_json(path: Path, data) -> None:
    """Write the file in one go, so that it is never left half written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{threading.get_ident()}.tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(temporary, path)
