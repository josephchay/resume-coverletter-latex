"""Checks that the editor never damages a document, and that its tools work. Run them with:  py editor/test_editor.py

They read the .tex files of this project, but only ever write to temporary folders. Nothing is asked of the internet: a
small web server on this computer stands in for it.
"""

from __future__ import annotations

import copy
import io
import json
import random
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from xml.etree import ElementTree

import autofill
import export
import github
import links
import page
import word
from build import BuildError, Builder
from latex import ESCAPES, parse_field, plain_text, render_field
from letter import Letter
from library import Library
from page import read_layout
from resume import Resume
from store import Problem

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
LISTS = ("sections", "items", "bullets", "sub", "paras")
FIELDS = ("title", "date", "subtitle", "tagline", "text")
WORDS = [
    "Alpha", "R&D", "100%", "C#", "a_b", "$5", "{x}", "~", "^2", "back\\slash", '"quoted"', "it's", "5–6", "—", "→", "é",
    "<b>", "a|b", "[1]", "*star", "--", "%", "…", "word,", "end.", "``x''",
]


def documents() -> dict[str, Resume | Letter]:
    found = {}
    for path in sorted(ROOT.glob("*.tex")):
        text = path.read_text(encoding="utf-8")
        for kind in (Resume, Letter):
            if kind.matches(text):
                found[path.name] = kind(text)
    return found


# --------------------------------------------------------------------------
# Random edits, like the ones the browser sends
# --------------------------------------------------------------------------


def some_text(rnd: random.Random, letter: bool, inside: bool = False) -> list:
    nodes = []
    for _ in range(rnd.randint(1, 4)):
        words = " ".join(rnd.choices(WORDS, k=rnd.randint(1, 6)))
        kind = rnd.choice(["text"] * 5 + ([] if inside else ["b", "i", "sup", "a", "note", "off", "var" if letter else "tex"]))
        if kind == "text":
            nodes.append(rnd.choice(["", " "]) + words + rnd.choice(["", " "]))
        elif kind == "var":
            nodes.append({"t": "var", "name": rnd.choice(["companyname", "jobtitle"])})
        elif kind == "tex":
            nodes.append({"t": "tex", "tex": rnd.choice([r"\LaTeX", r"$\circ$", r"\textsc{x}"])})
        elif kind == "a":
            url = rnd.choice(["https://x.y/a%20b?c=1&d=2#e", "mailto:a@b.c", "#project:name", "https://a.b/~u/(z)"])
            nodes.append({"t": "a", "url": url, "c": some_text(rnd, letter, True)})
        else:
            nodes.append({"t": kind, "c": some_text(rnd, letter, True)})
    return nodes


def lists_in(node: dict) -> list[list[dict]]:
    """Every list of things in a document that can be moved, hidden, added or deleted."""
    found = [node[key] for key in LISTS if node.get(key)]
    return found + [inner for items in found for item in items for inner in lists_in(item)]


def change_something(rnd: random.Random, doc: dict) -> None:
    letter = doc["kind"] == "letter"
    items = rnd.choice(lists_in(doc))
    node = rnd.choice(items)
    action = rnd.choice(["hide", "move", "delete", "copy", "text", "text"] + ["detail", "picture"] * letter)
    if action == "hide":
        node["hidden"] = not node["hidden"]
    elif action == "move":
        items.insert(rnd.randrange(len(items)), items.pop(items.index(node)))
    elif action == "delete" and len(items) > 1:
        items.remove(node)
    elif action == "copy":
        items.insert(items.index(node), as_new(rnd, copy.deepcopy(node)))
    elif action == "text" and "items" not in node and (fields := [key for key in FIELDS if key in node]):
        node[rnd.choice(fields)] = rnd.choice([[], some_text(rnd, letter), some_text(rnd, letter)])
    elif action == "picture" and doc["signature"]["hidden"] is not None:
        doc["signature"]["hidden"] = not doc["signature"]["hidden"]
    elif action == "detail":
        doc["fields"][rnd.choice(list(doc["fields"]))] = rnd.choice([[], some_text(rnd, letter)])


def as_new(rnd: random.Random, node: dict) -> dict:
    node["id"] = f"x{rnd.random()}"
    node.pop("anchor", None)
    for items in lists_in(node):
        for item in items:
            as_new(rnd, item)
    return node


def printed_bullets(doc: dict) -> list[dict]:
    return [
        bullet for section in doc["sections"] for item in section["items"] for bullet in item.get("bullets", [])
        if not (section["hidden"] or item["hidden"] or bullet["hidden"])
    ]


# --------------------------------------------------------------------------


class Documents(unittest.TestCase):
    def test_opening_and_saving_changes_nothing(self) -> None:
        for name, file in documents().items():
            with self.subTest(name):
                self.assertEqual(file.render(copy.deepcopy(file.doc)), file.src)

    def test_edits_come_back_the_same(self) -> None:
        for name, file in documents().items():
            for seed in range(25):
                with self.subTest(name, seed=seed):
                    rnd, doc = random.Random(seed), copy.deepcopy(file.doc)
                    for _ in range(rnd.randint(1, 5)):
                        change_something(rnd, doc)
                    tex = file.render(doc)
                    again = type(file)(tex)
                    self.assertEqual(again.outline(again.doc), file.outline(doc))
                    self.assertEqual(again.render(again.doc), tex)

    def test_design_settings_come_back_the_same(self) -> None:
        choices = {
            **{name: list(options) for name, (_, options) in page.CHOICES.items()}, "font": list(page.FONTS),
            "paper": ["a4paper", "letterpaper"], "size": ["11pt", "12pt"], "stretch": ["1.05"],
        }
        for name, file in documents().items():
            for setting, before in file.doc["setup"].items():
                for value in [{color: "#12ab9f" for color in before}] if setting == "colors" else choices.get(setting, ["7mm", "0.25cm"]):
                    with self.subTest(name, setting=setting, value=value):
                        doc = copy.deepcopy(file.doc)
                        doc["setup"][setting] = value
                        again = type(file)(file.render(doc))
                        self.assertTrue(page.same_setup(again.doc["setup"], doc["setup"]), again.doc["setup"])
                        self.assertEqual(again.outline(again.doc), file.outline(file.doc))
                        back = copy.deepcopy(again.doc)
                        back["setup"][setting] = before
                        self.assertEqual(again.render(back), file.src)

    def test_values_that_are_no_settings_are_refused(self) -> None:
        for name, file in documents().items():
            for setting, value in {"top": "20", "size": "9pt", "font": "}", "paper": "a5paper", "bullet": r"\input{x}", "stretch": "x"}.items():
                if setting in file.doc["setup"]:
                    doc = copy.deepcopy(file.doc)
                    doc["setup"][setting] = value
                    with self.subTest(name, setting=setting), self.assertRaises(ValueError):
                        file.render(doc)

    def test_a_word_document_has_every_printed_word(self) -> None:
        for name, file in documents().items():
            with self.subTest(name):
                archive = zipfile.ZipFile(io.BytesIO(word.write(file.doc)))
                parts = {part: ElementTree.fromstring(archive.read(part)) for part in archive.namelist() if part.endswith((".xml", ".rels"))}
                targets = [link.get("Target") for link in parts["word/_rels/document.xml.rels"] if link.get("TargetMode") != "External"]
                self.assertEqual([target for target in targets if f"word/{target}" not in archive.namelist()], [])
                paragraphs = [
                    "".join(node.text or "" for node in paragraph.iter() if node.tag.endswith("}t"))
                    for paragraph in parts["word/document.xml"].iter() if paragraph.tag.endswith("}p")
                ]
                self.assertEqual([text for text in paragraphs if re.search(r"^ |  ", text)], [])
                shown = printed_bullets(file.doc) if file.doc["kind"] == "resume" else [para for para in file.doc["paras"] if not para["hidden"]]
                pieces = [" ".join(piece.split()) for node in shown for piece in node["text"] if isinstance(piece, str)]
                self.assertGreater(len(pieces), 0)
                self.assertEqual([piece for piece in pieces if piece not in "\n".join(paragraphs)], [])

    def test_special_characters_are_text(self) -> None:
        for char in ESCAPES:
            with self.subTest(char):
                tex = render_field([f"a{char}b"])
                nodes = parse_field(tex)
                self.assertEqual([type(node) for node in nodes], [str])
                self.assertEqual(render_field(nodes), tex)


class InFolder(unittest.TestCase):
    """Tests that work on copies of the documents, in a temporary folder."""

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        for name, file in documents().items():
            (self.root / name).write_bytes(file.src.replace("\n", "\r\n").encode("utf-8"))
        for picture in ROOT.glob("*.png"):
            shutil.copy(picture, self.root)
        self.name = next(name for name, file in documents().items() if isinstance(file, Resume))
        self.path = self.root / self.name
        self.before = self.path.read_bytes()
        self.library = Library(self.root, Builder(self.root))

    def new_letter(self, company: str = "River Zoo", role: str = "Otter Keeper") -> str:
        """Save a letter to a company, made from the first template that asks for one."""
        name = next(name for name, file in documents().items() if "companyname" in file.doc.get("fields", {}))
        opened = copy.deepcopy(self.library.open(name))
        opened["doc"]["fields"].update(companyname=[company], senderrole=[role], companyindustry=["a zoo"], recipientaddress=[], recipientcity=[])
        return self.library.save(None, opened["rev"], "", opened["doc"], tex_only=True)["path"]


class Files(InFolder):

    def save(self, opened: dict, **options) -> dict:
        return self.library.save(self.name, opened["rev"], opened["disk"], opened["doc"], tex_only=True, **options)

    def test_saving_writes_only_the_edit_and_keeps_the_old_version(self) -> None:
        opened = copy.deepcopy(self.library.open(self.name))
        opened["doc"]["header"]["name"] = ["Someone & Co"]
        self.save(opened)
        old, new = self.before.split(b"\r\n"), self.path.read_bytes().split(b"\r\n")
        self.assertEqual(len(old), len(new))
        self.assertEqual([line.count(rb"Someone \& Co") for a, line in zip(old, new) if a != line], [1])
        self.assertIn(self.before, [path.read_bytes() for path in self.root.glob("build/editor/backups/*/*.tex")])

    def test_changes_made_outside_the_editor_are_not_overwritten(self) -> None:
        opened = copy.deepcopy(self.library.open(self.name))
        opened["doc"]["header"]["name"] = ["Someone"]
        outside = self.before + b"% edited by hand\r\n"
        self.path.write_bytes(outside)
        with self.assertRaises(Problem) as caught:
            self.save(opened)
        self.assertEqual(caught.exception.extra["reason"], "changed")
        self.assertEqual(self.path.read_bytes(), outside)
        self.save(opened, force=True)
        self.assertIn(outside, [path.read_bytes() for path in self.root.glob("build/editor/backups/*/*.tex")])

    def test_a_version_can_be_made_renamed_deleted_and_brought_back(self) -> None:
        opened = self.library.open(self.name)
        self.library.save("resumes/For the zoo.tex", opened["rev"], "", opened["doc"], tex_only=True, copy=True)
        self.assertEqual(self.path.read_bytes(), self.before)
        path = self.library.rename("resumes/For the zoo.tex", "For the lake")["path"]
        self.assertEqual([one["path"] for one in self.library.list()["resumes"]], [self.name, path])
        saved = (self.root / path).read_bytes()
        token = self.library.delete(path)["token"]
        self.assertFalse((self.root / path).exists())
        self.assertEqual([one["name"] for one in self.library.trash()], ["For the lake"])
        self.library.restore(token)
        self.assertEqual((self.root / path).read_bytes(), saved)

    def test_unsaved_work_and_earlier_versions_are_kept(self) -> None:
        opened = copy.deepcopy(self.library.open(self.name))
        opened["doc"]["header"]["name"] = ["Someone"]
        self.library.keep_draft(self.name, {"path": self.name, "rev": opened["rev"], "doc": opened["doc"]})
        after_a_restart = Library(self.root, Builder(self.root))
        self.assertEqual(after_a_restart.open(self.name)["draft"]["doc"], opened["doc"])
        self.save(opened)
        versions = self.library.versions(self.name)["versions"]
        self.assertEqual(len(versions), 2)
        self.assertNotEqual(self.library.earlier(self.name, versions[-1]["id"])["doc"]["header"]["name"], ["Someone"])

    def test_files_outside_the_project_are_refused(self) -> None:
        for name in ("../rs.tex", "letters/../../rs.tex", "supplements/x.tex", "C:/rs.tex", "C:rs.tex", "/rs.tex", "rs.pdf", ""):
            with self.subTest(name), self.assertRaises(Problem):
                self.library.path(name)


class Applications(InFolder):
    def setUp(self) -> None:
        super().setUp()
        self.applications = self.library.applications

    def test_the_status_is_logged_and_a_deleted_one_comes_back(self) -> None:
        job = self.applications.change(None, {"company": "River Zoo", "deadline": "2027-01-31"})
        self.applications.change(job["id"], {"status": "applied"})
        job = self.applications.change(job["id"], {"status": "interview", "next": "Call"})
        self.assertEqual([status for _, status in job["log"]], ["preparing", "applied", "interview"])
        self.assertRegex(job["applied"], r"^\d{4}-\d\d-\d\d$")
        self.applications.remove(job["id"])
        self.assertEqual(self.applications.list(), {"applications": []})
        self.applications.put_back(job)
        self.assertEqual(self.applications.list(), {"applications": [job]})

    def test_it_follows_a_letter_with_a_new_name(self) -> None:
        letter = self.new_letter()
        job = self.applications.change(None, {"company": "River Zoo", "letter": letter})
        new = self.library.rename(letter, "zoo")["path"]
        self.assertEqual(self.applications.get(job["id"])["letter"], new)

    def test_wrong_values_and_a_damaged_list_are_refused(self) -> None:
        job = self.applications.change(None, {"company": "River Zoo"})
        for changes in ({"status": "maybe"}, {"deadline": "31.1.2027"}, {"deadline": "2027-02-31"}, {"folder": "../.."}, {"id": "1"}, {"notes": 5}):
            with self.subTest(changes), self.assertRaises(Problem):
                self.applications.change(job["id"], changes)
        self.applications.file.write_text("{ damaged", encoding="utf-8")
        with self.assertRaises(Problem):
            self.applications.change(None, {"company": "Lake Zoo"})
        self.assertEqual(self.applications.file.read_text(encoding="utf-8"), "{ damaged")

    def test_only_pdfs_can_be_attached_and_the_same_one_is_kept_once(self) -> None:
        with self.assertRaises(Problem):
            export.add_attachment(self.library, "certificate.pdf", b"not a PDF")
        names = [export.add_attachment(self.library, "a/b: Certificate.pdf", data)["name"] for data in (b"%PDF-1", b"%PDF-1", b"%PDF-2")]
        self.assertEqual(names, ["b Certificate.pdf", "b Certificate.pdf", "b Certificate (2).pdf"])
        for name in ("../rs.tex", "..", "", "b Certificate"):
            with self.subTest(name), self.assertRaises(Problem):
                export.attachment(self.library, name)


class Web(unittest.TestCase):
    """What the editor asks other computers, answered by a small server on this one."""

    PAGES = {
        "/repos/otter/feeder": {"name": "feeder", "description": "Feeds otters", "topics": ["zoo"], "homepage": "otter.example", "html_url": "https://x.y/feeder",
                                "created_at": "2025-06-01T00:00:00Z", "pushed_at": "2026-02-01T00:00:00Z"},
        "/repos/otter/feeder/languages": {"HTML": 100, "Python": 9000, "Batchfile": 1},
        "/works": {}, "/new": {},
    }

    @classmethod
    def setUpClass(cls) -> None:
        class Answer(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                code = 301 if self.path == "/moved" else 403 if "busy" in self.path else 200 if self.path in cls.PAGES else 404
                body = json.dumps(cls.PAGES.get(self.path, {})).encode()
                self.send_response(code)
                if code == 301:
                    self.send_header("Location", "/new")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args) -> None:
                pass

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Answer)
        cls.address = f"http://127.0.0.1:{cls.server.server_port}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.api, github.API = github.API, cls.address

    @classmethod
    def tearDownClass(cls) -> None:
        github.API = cls.api
        cls.server.shutdown()
        cls.server.server_close()

    def test_a_repository_becomes_facts_for_an_entry(self) -> None:
        for link in ("https://github.com/otter/feeder", "github.com/otter/feeder.git", "https://www.github.com/otter/feeder/tree/main#top", "otter/feeder"):
            with self.subTest(link):
                facts = github.project(link)
                self.assertEqual((facts["name"], facts["start"], facts["end"]), ("feeder", "2025-06", "2026-02"))
                self.assertEqual((facts["languages"], facts["demo"]), (["Python"], "https://otter.example"))

    def test_problems_with_a_repository_are_explained(self) -> None:
        for link, words in {"otter/nothing": "private", "otter/busy": "questions per hour|later", "https://gitlab.com/otter/feeder": "address of a repository"}.items():
            with self.subTest(link), self.assertRaisesRegex(Problem, words):
                github.project(link)

    def test_links_are_sorted_into_working_moved_and_broken(self) -> None:
        found = links.check([f"{self.address}/{page}" for page in ("works", "moved", "nothing", "busy")])
        self.assertEqual([one["state"] for one in found.values()], ["ok", "moved", "broken", "unsure"])
        self.assertEqual(found[f"{self.address}/moved"]["to"], f"{self.address}/new")

    def test_an_ad_is_read(self) -> None:
        answer = autofill.suggest("River Zoo Sdn Bhd is hiring\nJob Title: Otter Keeper\nYou know Python.\nClosing date: 31 January 2027\n")
        self.assertEqual(answer["deadline"], "2027-01-31")
        self.assertEqual(answer["found"]["senderrole"][0][0], "Otter Keeper")


@unittest.skipUnless(shutil.which("node"), "needs Node.js")
class Browser(unittest.TestCase):
    """What happens in the browser without a page: finding, checking, comparing, matching. See test_browser.mjs."""

    def test_the_tools_that_work_on_the_text(self) -> None:
        data = json.dumps({name: file.doc for name, file in documents().items()})
        result = subprocess.run(["node", str(HERE / "test_browser.mjs")], input=data.encode("utf-8"), capture_output=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout.decode("utf-8", "replace") + result.stderr.decode("utf-8", "replace"))


@unittest.skipUnless(shutil.which("pdflatex"), "needs pdflatex")
class Exports(InFolder):
    @unittest.skipUnless(shutil.which("pdfunite") and shutil.which("pdfinfo"), "needs pdfunite and pdfinfo")
    def test_a_letter_and_an_attachment_become_one_pdf_for_an_application(self) -> None:
        letter = self.new_letter()
        job = self.library.applications.change(None, {"company": "River Zoo", "role": "Otter Keeper", "letter": letter})
        attached = export.add_attachment(self.library, "Zeugnis für Otter.pdf", next(ROOT.glob("*.pdf")).read_bytes())["name"]
        made = export.export(self.library, {"documents": [{"path": letter}], "extras": [attached], "name": "Someone: Application", "application": job["id"]})
        self.assertEqual(made["name"], "Someone Application.pdf")
        whole = export.sent(self.library, made["url"].partition("/")[2])

        def pages(file: Path) -> int:
            shown = subprocess.run(["pdfinfo", shutil.copy(file, self.root / "count.pdf")], capture_output=True, check=True).stdout
            return int(re.search(rb"Pages:\s+(\d+)", shown).group(1))

        self.assertEqual(pages(whole), pages(export.attachment(self.library, attached)) + pages(self.library.finished(letter, *self.parts(letter))))
        self.assertEqual([file["name"] for file in self.library.applications.list()["applications"][0]["files"]], [made["name"]])

    def parts(self, name: str) -> tuple[str, dict]:
        opened = self.library.open(name)
        return opened["rev"], opened["doc"]


@unittest.skipUnless(shutil.which("pdflatex"), "needs pdflatex")
class Pdf(unittest.TestCase):
    """Makes real PDFs from the resume, in a temporary folder."""

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.file = next(file for file in documents().values() if isinstance(file, Resume))
        self.doc = copy.deepcopy(self.file.doc)
        self.bullet = printed_bullets(self.doc)[0]

    def compile(self):
        tex = self.file.render(self.doc)
        again = Resume(tex)
        return again, Builder(self.root).compile("test", tex, again.positions(), read_layout(tex))

    def test_every_special_character_prints_and_every_bullet_can_be_clicked(self) -> None:
        self.bullet["text"] = [" ".join(ESCAPES)]
        file, build = self.compile()
        printed = {bullet["id"] for bullet in printed_bullets(file.doc)}
        self.assertGreater(len(printed), 0)
        self.assertEqual(printed - {box["id"] for box in build.boxes}, set())

    def test_another_design_still_makes_a_pdf(self) -> None:
        fonts = [font for font in page.installed_fonts() if font != self.doc["setup"].get("font")]
        others = {name: list(options)[-1] for name, (_, options) in page.CHOICES.items() if name in self.doc["setup"]}
        self.doc["setup"].update(others, **({"font": fonts[-1]} if fonts else {}))
        self.assertGreater(self.compile()[1].pages, 0)

    def test_an_error_names_its_cause_and_line(self) -> None:
        self.bullet["text"] = ["A ", {"t": "tex", "tex": r"\nosuchcommand"}]
        with self.assertRaises(BuildError) as caught:
            self.compile()
        self.assertIn(r"\nosuchcommand", str(caught.exception))
        line = self.file.render(self.doc).split("\n")[caught.exception.line - 1]
        self.assertIn(r"\nosuchcommand", line)


if __name__ == "__main__":
    unittest.main()
