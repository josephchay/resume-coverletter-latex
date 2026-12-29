"""Writes a resume or cover letter as a Word document.

A .docx file is a zip archive of XML files. This makes the few that Word needs: real headings, lists, links and
footnotes, so that the text can be edited in Word and read by the software that sorts applications.
"""

from __future__ import annotations

import io
import re
import struct
import time
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from latex import plain_text
from page import UNIT_POINTS

TWIPS = 20  # Word measures in twentieths of a point,
EMU = 12700  # and pictures in units of which there are 12700 in a point
PAPER = {"a4paper": (11906, 16838), "letterpaper": (12240, 15840)}
FONTS = {  # the font of the PDF -> one that comes with Word and looks similar
    "lmodern": "Cambria", "times": "Times New Roman", "palatino": "Palatino Linotype", "bookman": "Bookman Old Style",
    "schoolbook": "Century Schoolbook", "sans": "Calibri", "helvetica": "Arial", "avantgarde": "Century Gothic", "fira": "Calibri",
}
NAMESPACES = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
}
XMLNS = " ".join(f'xmlns:{prefix}="{uri}"' for prefix, uri in NAMESPACES.items())
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
RELATION = NAMESPACES["r"] + "/"
CONTENT = "application/vnd.openxmlformats-officedocument.wordprocessingml."
GRAY = "808080"
BULLETS = {"circle": "•–", "dot": "•–", "dash": "–•"}  # for the first level and the one below; circles are not in every font
TITLE_SIZES = {"normal": 1.0, "large": 1.2, "larger": 1.44}
SEPARATORS = {-1: "separator", 0: "continuationSeparator"}  # the line above the footnotes; Word wants both described
TEX_WORDS = {r"\LaTeX": "LaTeX", r"\TeX": "TeX", r"\today": "", r"\quad": " ", r"\circ": "°", r"\times": "×", r"\rightarrow": "→", r"\to": "→"}


def write(doc: dict, picture: Path | None = None) -> bytes:
    """The .docx file for a document. `picture` is the signature under a letter."""
    return (_Letter if doc["kind"] == "letter" else _Resume)(doc, picture).file()


def points(length: str) -> float:
    """"0.4cm" in points."""
    m = re.fullmatch(r"\s*(-?\d*\.?\d+)\s*(mm|cm|in|pt|em|ex)\s*", length or "")
    return float(m.group(1)) * {**UNIT_POINTS, "em": 10.0, "ex": 4.3}[m.group(2)] if m else 0.0


class _Document:
    """What resumes and letters have in common. A subclass fills self.body with paragraphs."""

    font = "lmodern"
    name_size = 2.4  # how much larger the name on top is than the text
    details: dict = {}  # what the details of a letter say, for the places in the text that use them

    def __init__(self, doc: dict, picture: Path | None) -> None:
        self.doc, self.setup, self.picture = doc, doc["setup"], picture
        self.size = float(re.sub(r"\D", "", self.setup.get("size", "10pt")) or 10)
        self.width, self.height = PAPER[self.setup.get("paper", "letterpaper")]
        self.margins = {side: round((points(self.setup.get(side, "")) or 56.7) * TWIPS) for side in ("top", "right", "bottom", "left")}
        self.inside = self.width - self.margins["left"] - self.margins["right"]
        self.body: list[str] = []
        self.footnotes: list[str] = []
        self.relations: list[tuple[str, str, bool]] = []  # (type, target, outside the file)
        self.bookmarks: dict[str, str] = {}
        self.author = self.title = ""

    # ---------------------------------------------------------------- text

    def runs(self, nodes: list | None, look: frozenset = frozenset(), inside: tuple = ()) -> str:
        """Nodes as Word's runs of text. `look` has "b", "i", "sup" or "a", `inside` the details being filled in."""
        out = []
        for node in nodes or []:
            kind = "text" if isinstance(node, str) else node["t"]
            if kind == "text":
                out.append(_run(node, look))
            elif kind == "br":
                out.append("<w:r><w:br/></w:r>")
            elif kind in ("b", "i", "sup"):
                out.append(self.runs(node["c"], look | {kind}, inside))
            elif kind == "a":
                out.append(self._link(node["url"], self.runs(node["c"], look | {"a"}, inside)))
            elif kind == "note":
                self.footnotes.append("")  # keeps its place while its own text is written
                number = len(self.footnotes)
                self.footnotes[number - 1] = _paragraph(
                    '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>' + _run(" ") + _close_up(self.runs(node["c"])), "FootnoteText")
                out.append(f'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{number}"/></w:r>')
            elif kind == "var" and node["name"] not in inside:
                out.append(self.runs(self.details.get(node["name"]), look, (*inside, node["name"])))
            elif kind == "tex":
                out.append(_run(readable(node["tex"]), look))
        return "".join(out)

    def _link(self, url: str, runs: str) -> str:
        if not runs:
            return ""
        if url.startswith("#"):
            return f'<w:hyperlink w:anchor={quoteattr(self._bookmark(url[1:]))} w:history="1">{runs}</w:hyperlink>'
        return f'<w:hyperlink r:id="{self.relate("hyperlink", url, True)}" w:history="1">{runs}</w:hyperlink>'

    def _bookmark(self, name: str) -> str:
        """A name Word accepts for the target of a link."""
        return self.bookmarks.setdefault(name, f"target{len(self.bookmarks) + 1}")

    def relate(self, kind: str, target: str, outside: bool = False) -> str:
        entry = (kind, target, outside)
        if entry not in self.relations:
            self.relations.append(entry)
        return f"rId{self.relations.index(entry) + 1}"

    def add(self, runs: str, style: str = "", more: str = "") -> None:
        self.body.append(_paragraph(_close_up(runs), style, more))

    # ---------------------------------------------------------------- the files

    def file(self) -> bytes:
        styles, numbering = self.relate("styles", "styles.xml"), self.relate("numbering", "numbering.xml")
        assert styles and numbering
        self.relate("settings", "settings.xml")
        footer = self.footer()
        section = f'<w:pgSz w:w="{self.width}" w:h="{self.height}"/><w:pgMar ' + " ".join(
            f'w:{side}="{size}"' for side, size in self.margins.items()) + ' w:header="360" w:footer="500" w:gutter="0"/>'
        if footer:
            section = f'<w:footerReference w:type="default" r:id="{self.relate("footer", "footer1.xml")}"/>' + section
        parts = {
            "word/document.xml": f"<w:document {XMLNS}><w:body>{''.join(self.body)}<w:sectPr>{section}</w:sectPr></w:body></w:document>",
            "word/styles.xml": self._styles(),
            "word/numbering.xml": _numbering(BULLETS[self.setup.get("bullet", "dot")]),
            "word/settings.xml": self._settings(),
            "docProps/core.xml": self._properties(),
        }
        if footer:
            parts["word/footer1.xml"] = f"<w:ftr {XMLNS}>{footer}</w:ftr>"
        if self.footnotes:
            self.relate("footnotes", "footnotes.xml")
            ends = "".join(f'<w:footnote w:type="{kind}" w:id="{number}">{_paragraph(f"<w:r><w:{kind}/></w:r>")}</w:footnote>' for number, kind in SEPARATORS.items())
            notes = "".join(f'<w:footnote w:id="{number}">{note}</w:footnote>' for number, note in enumerate(self.footnotes, 1))
            parts["word/footnotes.xml"] = f"<w:footnotes {XMLNS}>{ends}{notes}</w:footnotes>"
        parts["word/_rels/document.xml.rels"] = _relations(
            (RELATION + kind, target, outside) for kind, target, outside in self.relations)
        parts["_rels/.rels"] = _relations([
            (RELATION + "officeDocument", "word/document.xml", False),
            ("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml", False),
        ])
        parts = {"[Content_Types].xml": _content_types(parts), **parts}
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, text in parts.items():
                archive.writestr(name, HEAD + text)
            if self.picture and ("image", f"media/signature{self.picture.suffix.lower()}", False) in self.relations:
                archive.write(self.picture, f"word/media/signature{self.picture.suffix.lower()}")
        return buffer.getvalue()

    def footer(self) -> str:
        return ""

    def _settings(self) -> str:
        notes = "".join(f'<w:footnote w:id="{number}"/>' for number in SEPARATORS) if self.footnotes else ""
        return (f"<w:settings {XMLNS}>" + (f"<w:footnotePr>{notes}</w:footnotePr>" if notes else "") +
                '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>')

    def _properties(self) -> str:
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        return ('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
                'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
                f"<dc:title>{_text(self.title)}</dc:title><dc:creator>{_text(self.author)}</dc:creator>"
                f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created></cp:coreProperties>')

    def _styles(self) -> str:
        colors = self.setup.get("colors", {})
        link = (colors.get("primaryColor") or colors.get("textcolor") or colors.get("accent") or "#0563c1").lstrip("#").upper()
        font = FONTS.get(self.setup.get("font", self.font), "Cambria")
        line = round(240 * float(self.setup.get("stretch", 1) or 1))
        half = round(self.size * 2)
        above, below = (round((points(self.setup.get(name, "")) or usual) * TWIPS) for name, usual in (("sectionabove", 10), ("sectionbelow", 4)))
        between = round((points(self.setup.get("paragraphgap", "")) or 6) * TWIPS)
        rule = '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr>' if self.setup.get("headrule") != "no" else ""
        heading = (f'<w:color w:val="{link}"/>' if self.setup.get("headcolor") == "accent" else "")

        def style(name: str, title: str, paragraph: str = "", run: str = "", base: str = "Normal", following: str = "") -> str:
            return (f'<w:style w:type="paragraph" w:styleId="{name}"><w:name w:val="{title}"/><w:basedOn w:val="{base}"/>' +
                    (f'<w:next w:val="{following}"/>' if following else "") + "<w:qFormat/>" +
                    (f"<w:pPr>{paragraph}</w:pPr>" if paragraph else "") + (f"<w:rPr>{run}</w:rPr>" if run else "") + "</w:style>")

        def size(factor: float) -> str:
            return f'<w:sz w:val="{round(half * factor)}"/><w:szCs w:val="{round(half * factor)}"/>'

        right = f'<w:tabs><w:tab w:val="right" w:pos="{self.inside}"/></w:tabs>'
        bold, italic = "<w:b/><w:bCs/>", "<w:i/><w:iCs/>"
        return (
            f"<w:styles {XMLNS}><w:docDefaults><w:rPrDefault><w:rPr>"
            f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}" w:cs="{font}"/><w:sz w:val="{half}"/><w:szCs w:val="{half}"/>'
            f'</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="{line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
            '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
            '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>'
            + style("Title", "Title", '<w:spacing w:after="60"/><w:jc w:val="center"/>', bold + size(self.name_size), following="Normal")
            + style("Contact", "Contact", '<w:spacing w:after="40"/><w:jc w:val="center"/>', size(0.95))
            + style("Heading1", "heading 1", f'<w:keepNext/><w:keepLines/>{rule}<w:spacing w:before="{above}" w:after="{below}"/><w:outlineLvl w:val="0"/>',
                    bold + heading + size(TITLE_SIZES[self.setup.get("headsize", "large")]), following="Normal")
            + style("Heading2", "heading 2", '<w:keepNext/><w:keepLines/><w:spacing w:before="80" w:after="40"/><w:outlineLvl w:val="1"/>', bold + italic + size(1.1), following="Normal")
            + style("Heading3", "heading 3", f'<w:keepNext/><w:keepLines/>{right}<w:spacing w:before="100"/><w:outlineLvl w:val="2"/>', bold, following="Normal")
            + style("Subtitle", "Subtitle", "<w:keepNext/>", italic)
            + style("Keywords", "Keywords", "<w:keepNext/>", italic + f'<w:color w:val="595959"/>{size(0.95)}')
            + style("ListBullet", "List Bullet", '<w:numPr><w:numId w:val="1"/></w:numPr><w:spacing w:before="20"/>')
            + style("BodyText", "Body Text", f'<w:spacing w:after="{between}"/><w:jc w:val="both"/>')
            + style("Sender", "Sender", '<w:jc w:val="right"/>', size(0.95))
            + style("Subject", "Subject", '<w:keepNext/><w:spacing w:before="480" w:after="240"/><w:outlineLvl w:val="0"/>', bold + size(1.3), following="BodyText")
            + style("Footer", "footer", f'<w:tabs><w:tab w:val="center" w:pos="{self.inside // 2}"/><w:tab w:val="right" w:pos="{self.inside}"/></w:tabs>', italic + f'<w:color w:val="{GRAY}"/>{size(0.9)}')
            + style("FootnoteText", "footnote text", "", size(0.85))
            + '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>'
            + f'<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="{link}"/></w:rPr></w:style>'
            "</w:styles>"
        )


class _Resume(_Document):
    def __init__(self, doc: dict, picture: Path | None) -> None:
        super().__init__(doc, picture)
        header = doc.get("header") or {}
        self.author = doc.get("fullname") or plain_text(header.get("name")).strip()
        self.title = f"{self.author} – Resume" if self.author else "Resume"
        if header:
            self.add(self.runs(header["name"]), "Title")
            contacts = [contact for contact in header["contacts"] if not contact["hidden"]]
            texts = [self._link(one["url"], self.runs(one["text"], frozenset("a"))) if one["url"] else self.runs(one["text"]) for one in contacts]
            self.add(_run("  |  ").join(text for text in texts if text), "Contact")
        for section in doc["sections"]:
            if not section["hidden"]:
                self._section(section)

    def footer(self) -> str:
        def number(field: str) -> str:
            return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {field} </w:instrText></w:r>'
                    f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>{_run("1")}<w:r><w:fldChar w:fldCharType="end"/></w:r>')

        name = _run(self.author) if self.setup.get("footername") != "no" else ""
        kind = self.setup.get("pagenumber", "number")
        page = "" if kind == "no" else number("PAGE") + (_run(" / ") + number("NUMPAGES") if kind == "of" else "")
        return _paragraph(f"<w:r><w:tab/></w:r>{name}<w:r><w:tab/></w:r>{page}", "Footer") if name or page else ""

    def _section(self, section: dict) -> None:
        note = [{"t": "note", "c": section["note"]}] if plain_text(section["note"]).strip() else []
        self.add(self.runs([*section["title"], *note]), "Heading1")
        for item in section["items"]:
            if item["hidden"]:
                continue
            above = f'<w:spacing w:before="{round(points(item.get("gap", "")) * TWIPS)}"/>' if points(item.get("gap", "")) else ""
            if item["kind"] == "heading":
                self.add(self.runs(item["title"]), "Heading2")
            elif item["kind"] == "entry":
                self._entry(item, above)
            elif item["kind"] == "raw":
                if text := readable(item["tex"]):
                    self.add(_run(text), "BodyText")
            self._bullets(item.get("bullets") or [], 0)
            for para in item.get("paras") or []:
                if not para["hidden"] and plain_text(para["text"]).strip():
                    self.add(self.runs(para["text"]), "BodyText")

    def _entry(self, item: dict, above: str) -> None:
        title, date = self.runs(item["title"]), self.runs(item["date"], frozenset("i"))
        lines = [(title, "Heading3")] + [(self.runs(item[name]), style) for name, style in (("subtitle", "Subtitle"), ("tagline", "Keywords")) if item[name]]
        if not title and len(lines) > 1:
            lines.pop(0)
        for index, (runs, style) in enumerate(lines):
            if index == 0:
                # Dates are written like the subtitle, next to a bold title.
                plain = "" if style != "Heading3" else '<w:b w:val="0"/><w:bCs w:val="0"/>'
                if date:
                    runs += "<w:r><w:tab/></w:r>" + date.replace("<w:rPr>", f"<w:rPr>{plain}", 1 if not plain else -1)
                if anchor := item.get("anchor"):
                    number = len(self.bookmarks) + 100
                    runs = f'<w:bookmarkStart w:id="{number}" w:name={quoteattr(self._bookmark(anchor))}/>{runs}<w:bookmarkEnd w:id="{number}"/>'
                tabs = f'<w:tabs><w:tab w:val="right" w:pos="{self.inside}"/></w:tabs>' if style != "Heading3" else ""
                if runs:
                    self.add(runs, style, tabs + above)
            else:
                self.add(runs, style)

    def _bullets(self, bullets: list, level: int) -> None:
        for bullet in bullets:
            if bullet["hidden"]:
                continue
            if bullet["text"]:
                self.add(self.runs(bullet["text"]), "ListBullet", f'<w:numPr><w:ilvl w:val="{min(level, 8)}"/><w:numId w:val="1"/></w:numPr>' if level else "")
            self._bullets(bullet.get("sub") or [], level + 1)


class _Letter(_Document):
    font = "sans"
    name_size = 1.7

    def __init__(self, doc: dict, picture: Path | None) -> None:
        super().__init__(doc, picture)
        fields = self.doc["fields"]
        today = f"{time.strftime('%B')} {time.localtime().tm_mday}, {time.localtime().tm_year}"
        # A detail that is still to be filled in is shown in brackets, so that nobody overlooks it.
        self.details = {name: [f"[{name.upper()}]"] if value is None else value for name, value in fields.items()}
        self.details.update(jobtitle=self.details.get("senderrole", []), today=[today])
        self.author = plain_text(fields.get("sendername")).strip()
        self.title = plain_text(fields.get("applicationtitle") or fields.get("subject"), {name: plain_text(value) for name, value in self.details.items()}).strip()
        self.add(self.runs(self.details.get("sendername")), "Title", '<w:jc w:val="right"/>')
        for name in ("senderaddress", "sendercity", "senderphone"):
            self._line(name, "Sender")
        if email := plain_text(fields.get("senderemail")).strip():
            self.add(self._link(f"mailto:{email}", _run(email, frozenset("a"))), "Sender")
        self._line("letterdate", "Sender", '<w:spacing w:before="240"/>')
        above = '<w:spacing w:before="600"/>'
        for name in ("recipient", "companyname", "recipientname", "recipientaddress", "recipientcity"):
            above = "" if self._line(name, "", above) else above
        self._line("applicationtitle", "Subject") or self._line("subject", "Subject")
        self._line("salutation", "BodyText")
        for para in doc["paras"]:
            if not para["hidden"] and (runs := self.runs(para["text"])):
                self.add(runs, "BodyText")
        self._line("closing", "", '<w:keepNext/><w:spacing w:before="240" w:after="60"/>')
        self._signature()
        self._line("sendername")

    def _line(self, name: str, style: str = "", more: str = "") -> bool:
        runs = self.runs(self.details.get(name))
        if runs:
            self.add(runs, style, more)
        return bool(runs)

    def _signature(self) -> None:
        size = picture_size(self.picture) if self.picture else None
        width = points(self.doc["signature"]["width"]) or 85
        if not size:
            return self.add("", "", '<w:spacing w:before="480"/>')
        across, down = round(width * EMU), round(width * EMU * size[1] / size[0])
        relation = self.relate("image", f"media/signature{self.picture.suffix.lower()}")
        self.add(
            '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
            f'<wp:extent cx="{across}" cy="{down}"/><wp:docPr id="1" name="Signature" descr="Signature"/>'
            f'<a:graphic><a:graphicData uri="{NAMESPACES["pic"]}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Signature"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{relation}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{across}" cy="{down}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
            "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>", "", "<w:keepNext/>")


# --------------------------------------------------------------------------
# Small pieces
# --------------------------------------------------------------------------


def _text(text: str) -> str:
    """Text for XML, without the control characters XML does not allow."""
    return escape(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", text))


def _run(text: str, look: frozenset = frozenset()) -> str:
    if not text:
        return ""
    properties = "".join(xml for name, xml in (
        ("a", '<w:rStyle w:val="Hyperlink"/>'), ("b", "<w:b/><w:bCs/>"), ("i", "<w:i/><w:iCs/>"), ("sup", '<w:vertAlign w:val="superscript"/>'),
    ) if name in look)
    return f"<w:r>{f'<w:rPr>{properties}</w:rPr>' if properties else ''}<w:t xml:space=\"preserve\">{_text(text)}</w:t></w:r>"


def _close_up(runs: str) -> str:
    """Leave single spaces and none at the start of a line, as LaTeX does. Hidden text leaves two spaces between its neighbours."""
    after_space = True

    def closed(m: re.Match) -> str:
        nonlocal after_space
        if m.group(1) is None:  # a line break or a tab
            after_space = True
            return m.group()
        text = re.sub(r"[ \t\n]+", " ", m.group(2))
        text = text[1:] if after_space and text.startswith(" ") else text
        after_space = text.endswith(" ") if text else after_space
        return m.group(1) + text

    return re.sub(r'(<w:t xml:space="preserve">)([^<]*)|<w:(?:br|tab)/>', closed, runs)


def _paragraph(runs: str, style: str = "", more: str = "") -> str:
    properties = (f'<w:pStyle w:val="{style}"/>' if style else "") + more
    return f"<w:p>{f'<w:pPr>{properties}</w:pPr>' if properties else ''}{runs}</w:p>"


def _numbering(signs: str) -> str:
    style = '<w:pStyle w:val="ListBullet"/>'
    levels = "".join(
        f'<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="bullet"/>{"" if level else style}'
        f'<w:lvlText w:val="{signs[level % 2]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{360 + 280 * level}" w:hanging="220"/></w:pPr></w:lvl>'
        for level in range(9)
    )
    return (f'<w:numbering {XMLNS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>{levels}</w:abstractNum>'
            '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>')


def _relations(entries) -> str:
    mode = ' TargetMode="External"'
    rows = "".join(
        f'<Relationship Id="rId{number}" Type="{kind}" Target={quoteattr(target)}{mode if outside else ""}/>'
        for number, (kind, target, outside) in enumerate(entries, 1)
    )
    return f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rows}</Relationships>'


def _content_types(parts: dict) -> str:
    kinds = {"document": "document.main", "footer1": "footer"}
    rows = "".join(
        f'<Override PartName="/{name}" ContentType="{CONTENT}{kinds.get(Path(name).stem, Path(name).stem)}+xml"/>'
        for name in parts if name.startswith("word/") and name.endswith(".xml")
    )
    return ('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
            '<Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/>'
            f'{rows}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>')


def readable(tex: str) -> str:
    """What some LaTeX says, without its commands."""
    text = re.sub(r"(?<!\\)%.*", "", tex)
    text = re.sub(r"\\(?:begin|end|vspace|hspace|setlength|color|includegraphics)\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})+", " ", text)
    for command, words in TEX_WORDS.items():
        text = re.sub(re.escape(command) + r"(?![A-Za-z])", lambda _: words, text)
    text = re.sub(r"\\(?=[&%$#_{}])", "", re.sub(r"\\[A-Za-z]+\*?(?:\[[^\]]*\])?|\\\\", " ", text))
    return " ".join(re.sub(r"[{}$]", "", text).replace("~", " ").split())


def picture_size(path: Path) -> tuple[int, int] | None:
    """Width and height of a PNG or JPEG file in pixels."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return struct.unpack(">II", data[16:24])
    at = 2
    while data.startswith(b"\xff\xd8") and at + 9 < len(data):
        marker, length = data[at + 1], struct.unpack(">H", data[at + 2 : at + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[at + 5 : at + 9])
            return width, height
        at += 2 + length
    return None
