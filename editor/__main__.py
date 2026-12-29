"""Resume and cover letter editor. Start it with:  py editor

It is a small web server for this computer only (127.0.0.1) that opens the editor in your browser.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
import traceback
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import export
import github
import links
import spelling
from build import Builder, Superseded
from library import Library
from store import Problem

APP = "resume-cover-letter-editor"
HOST = "127.0.0.1"
PORT = 8765
STATIC = Path(__file__).resolve().parent / "static"
TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
MAX_BODY = 20_000_000


def _autofill(_library: Library, data: dict) -> dict:
    from autofill import suggest  # loaded on first use: only letters need it

    return suggest(data["source"])


def _words(_library: Library, data: dict) -> dict:
    spelling.change_words(data["add"], data["remove"])
    return {}


def _reveal(library: Library, data: dict) -> dict:
    """Show a document in its folder. "" means the project folder, "applications/x/" the folder of an application."""
    name = data["path"]
    if name.endswith("/") or not name:
        folder = (library.root / name).resolve()
        if not folder.is_dir() or library.root not in (folder, *folder.parents):
            raise Problem("There is no such folder yet.", 404)
        _show_in_folder(folder)
    else:
        _show_in_folder(library.path(name))
    return {}


# What the page can ask for: name -> what answers it. GET requests only look, POST requests may change something.
LOOK = {
    "ping": lambda library, _: {"app": APP, "root": str(library.root)},
    "files": lambda library, _: {**library.files(), "attachments": export.attachments(library)},
    "version": lambda library, query: library.version(query.get("path", "")),
    "open": lambda library, query: library.open(query.get("path", "")),
    "versions": lambda library, query: library.versions(query.get("path", "")),
    "earlier": lambda library, query: library.earlier(query.get("path", ""), query.get("id", "")),
    "drafts": lambda library, _: library.drafts(),
    "applications": lambda library, _: library.applications.list(),
}
UPLOAD = {  # the same for files, which are not sent as JSON
    "image": lambda library, name, data: library.add_image(name, data),
    "attachment": export.add_attachment,
}
DO = {
    "preview": lambda library, data: library.preview(data["path"], data["rev"], data["doc"], data.get("aside", "")),
    "draft": lambda library, data: library.keep_draft(data["key"], data["draft"]),
    "save": lambda library, data: library.save(
        data.get("path"), data["rev"], data.get("disk", ""), data["doc"], **{key: bool(data.get(key)) for key in ("tex_only", "force", "copy")}
    ),
    "autofill": _autofill,
    "delete": lambda library, data: library.delete(data["path"]),
    "restore": lambda library, data: library.restore(data["token"]),
    "rename": lambda library, data: library.rename(data["path"], data["name"]),
    "application": lambda library, data: library.applications.change(data["id"], data["changes"]),
    "application-remove": lambda library, data: library.applications.remove(data["id"]),
    "application-restore": lambda library, data: library.applications.put_back(data["application"]),
    "export": export.export,
    "github": lambda _, data: github.project(data["link"]),
    "reveal": _reveal,
    "spelling": lambda _library, data: spelling.check(data["words"]),
    "words": _words,
    "links": lambda _library, data: links.check(data["urls"]),
    "ignore": lambda library, data: library.ignore(data["path"], data["ids"], data["on"]),
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    library: Library
    origins: set[str]

    # ---------------------------------------------------------------- requests

    def do_GET(self) -> None:
        self._answer({
            "": self._page, "static": self._static, "page": self._pdf_page, "pdf": self._pdf, "image": self._image,
            "thumbnail": self._thumbnail, "export": self._export, "sent": self._sent, "api": self._get_api,
        })

    def do_POST(self) -> None:
        self._answer({"api": self._post_api})

    def _answer(self, routes: dict) -> None:
        url = urllib.parse.urlsplit(self.path)
        self.query = {key: values[-1] for key, values in urllib.parse.parse_qs(url.query).items()}
        first, _, rest = urllib.parse.unquote(url.path).lstrip("/").partition("/")
        try:
            body = self._body()
            # Only this computer's own editor page may talk to the server, not some other website in the browser.
            if self.headers.get("Host") not in self.origins or (
                self.command == "POST" and self.headers.get("Origin", "").removeprefix("http://") not in self.origins
            ):
                raise Problem("Open the editor at its own address.", 403)
            if first not in routes:
                raise Problem("There is nothing here.", 404)
            routes[first](rest, body) if self.command == "POST" else routes[first](rest)
        except Problem as err:
            self._json({"error": str(err), **err.extra}, err.status)
        except Superseded:
            self._json({"superseded": True}, 409)
        except (ConnectionError, TimeoutError):  # the browser left before the answer was ready
            self.close_connection = True
        except Exception as err:  # noqa: BLE001 - keep the editor running and show what happened
            traceback.print_exc()
            self._json({"error": f"The editor ran into a problem: {type(err).__name__}: {err}"}, 500)

    def _body(self) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            self.close_connection = True
            raise Problem("That is too large.", 413)
        return self.rfile.read(length)

    # ---------------------------------------------------------------- answers

    def _page(self, _rest: str) -> None:
        self._file(STATIC / "index.html")

    def _static(self, name: str) -> None:
        if name not in {path.name for path in STATIC.iterdir()}:
            raise Problem("There is nothing here.", 404)
        self._file(STATIC / name)

    def _pdf_page(self, rest: str) -> None:
        build, _, number = rest.partition("/")
        try:
            image = self.library.builder.page(build, int(number))
        except (KeyError, ValueError):
            raise Problem("That preview is gone.", 404) from None
        self._file(image, keep=True)

    def _pdf(self, rest: str) -> None:
        build = self.library.builder.builds.get(rest.partition("/")[0])
        if build is None:
            raise Problem("That preview is gone. Open the PDF again from the editor.", 404)
        self._file(build.pdf)

    def _image(self, name: str) -> None:
        self._file(self.library.image(name))

    def _thumbnail(self, name: str) -> None:
        self._file(self.library.thumbnail(name))

    def _export(self, rest: str) -> None:
        file = export.exported(self.library, rest)
        self._file(file, save_as=file.name)

    def _sent(self, rest: str) -> None:
        self._file(export.sent(self.library, rest))

    def _get_api(self, name: str) -> None:
        if name not in LOOK:
            raise Problem("There is nothing here.", 404)
        self._json(LOOK[name](self.library, self.query))

    def _post_api(self, name: str, body: bytes) -> None:
        if name in UPLOAD:
            return self._json(UPLOAD[name](self.library, self.query.get("name", ""), body))
        if name not in DO:
            raise Problem("There is nothing here.", 404)
        return self._json(DO[name](self.library, json.loads(body or b"{}")))

    def _json(self, data: dict, status: int = 200) -> None:
        self._send(json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)

    def _file(self, path: Path, keep: bool = False, save_as: str = "") -> None:
        self._send(path.read_bytes(), TYPES.get(path.suffix.lower(), "application/octet-stream"), keep=keep, save_as=save_as)

    def _send(self, body: bytes, kind: str, status: int = 200, keep: bool = False, save_as: str = "") -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        if save_as:
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{urllib.parse.quote(save_as)}")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "private, max-age=86400, immutable" if keep else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args) -> None:
        pass


def _show_in_folder(path: Path) -> None:
    """Open a folder, or the folder a file is in, with its PDF selected."""
    folder = path.is_dir()
    file = path.with_suffix(".pdf") if path.with_suffix(".pdf").exists() else path
    if sys.platform == "win32":
        subprocess.Popen(f'explorer "{path}"' if folder else f'explorer /select,"{file}"')
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)] if folder else ["open", "-R", str(file)])
    else:
        subprocess.Popen(["xdg-open", str(path if folder else file.parent)])


def _already_running(port: int, root: Path) -> bool:
    try:
        with urllib.request.urlopen(f"http://{HOST}:{port}/api/ping", timeout=2) as answer:
            return json.load(answer) == {"app": APP, "root": str(root)}
    except (OSError, ValueError):
        return False


def _start(port: int) -> ThreadingHTTPServer | None:
    class Server(ThreadingHTTPServer):
        allow_reuse_address = sys.platform != "win32"  # on Windows this would let two programs share the port
        daemon_threads = True

    try:
        return Server((HOST, port), Handler)
    except OSError:
        return None


def main() -> int:
    parser = argparse.ArgumentParser(prog="py editor", description="Edit the resume and cover letters in your browser.")
    parser.add_argument("--folder", type=Path, default=Path(__file__).resolve().parent.parent,
                        help="folder with the .tex files (default: this project)")
    parser.add_argument("--port", type=int, default=PORT, help=f"port to use (default: {PORT})")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    root = args.folder.resolve()
    if not root.is_dir():
        parser.error(f"{root} is not a folder")

    server = None
    for port in range(args.port, args.port + 20):
        if server := _start(port):
            break
        if _already_running(port, root):
            print(f"The editor is already running at http://{HOST}:{port}")
            if not args.no_browser:
                webbrowser.open(f"http://{HOST}:{port}")
            return 0
    if server is None:
        print(f"Ports {args.port} to {args.port + 19} are all in use. Choose another one with --port.", file=sys.stderr)
        return 1

    builder = Builder(root)
    builder.clean()
    Handler.library = Library(root, builder)
    Handler.origins = {f"{HOST}:{server.server_port}", f"localhost:{server.server_port}"}
    address = f"http://{HOST}:{server.server_port}"
    print(f"Editor running at {address}\nKeep this window open while you edit. Press Ctrl+C or close it to stop.", flush=True)
    if not args.no_browser:
        threading.Timer(0.3, webbrowser.open, [address]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Stopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
