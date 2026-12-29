r"""rs.tex <-> the data the resume editor works with.

Resume(src).doc is a plain dict the browser can edit:

    header    name and contact details
    fullname  the name in the footer and the PDF properties
    setup     the design (see page.py)
    sections  [{id, hidden, title, note, items}]

An item is one of

    entry     {title, date, subtitle, tagline, bullets}   \begin{projectentry} ...
    list      {bullets}                                   bullets without a title
    text      {paras}                                     paragraphs
    heading   {title}                                     \subsection*{...}
    raw       {tex}                                       anything else, edited as LaTeX

"hidden" means commented out in the file. Resume(src).render(doc) writes the file again: everything that was not
edited is copied from src character for character, so opening and saving a file changes nothing.
"""

from __future__ import annotations

import re

from latex import (
    COMMENT_LINE_RE, Block, Scanner, Unsupported, code_part, comment, comparable, indent, is_comment, is_empty, match_brace,
    parse_field, plain_text, render_field, render_inline, rewrap, set_depth, settle, skip_space, split_blocks, squash,
    uncomment,
)
from page import Edit, apply_edits, read_setup, setup_edits

PAD = "    "  # one indentation step; entries sit one step inside \begin{document}
BODY_GAP = "0.10cm"  # space between an entry's title and its text
PARAGRAPH_GAP = "0.3cm"
NESTED_LIST = r"\begin{itemize}[leftmargin=1.2em,topsep=0pt,itemsep=0pt,parsep=0pt]"
ENTRY_ENVS = ("firstprojectentry", "projectentry")
CHILDREN = ("items", "bullets", "sub", "paras")
TEXTS = ("title", "note", "date", "subtitle", "tagline", "text", "tex", "icon", "url")

SECTION_RE = re.compile(r"\s*\\section\*?\{")
HEADING_RE = re.compile(r"\s*\\subsection\*?\{")
NOTE_RE = re.compile(r"\s*\\footnotetext\{")
VSPACE_RE = re.compile(r"\s*\\vspace\*?\{([^{}]*)\}\s*$")
BEGIN_RE = re.compile(r"\s*\\begin\{")
ITEM_RE = re.compile(r"\s*\\item(?![A-Za-z])")
LIST_BEGIN_RE = re.compile(r"\\begin\{(highlights|itemize|enumerate)\}")

NAME_RE = re.compile(r"\\textbf(\{)\\fontsize\{[^}]*\}\{[^}]*\}\\selectfont\s+")
CONTACT_BLOCK_RE = re.compile(
    r"(?:^[ \t]*(?:% ?)?(?:\\kern 0\.25cm%|\\AND%|\\mbox\{.*\}%)[ \t]*\n)+", re.M
)
CONTACT_RES = [  # with a link, and without one (phone)
    re.compile(
        r"\\mbox\{\\hrefWithoutArrow\{(?P<url>.*?)\}\{\\color\{black\}\{\\footnotesize(?P<icon>\\fa\w+\*?(?:\[\w+\])?)\}"
        r"\\hspace\*\{0\.13cm\}(?P<text>.*)\}\}%"
    ),
    re.compile(
        r"\\mbox\{\{\\color\{black\}\\footnotesize(?P<icon>\\fa\w+\*?(?:\[\w+\])?)\}\\hspace\*\{0\.13cm\}(?P<text>.*)\}%"
    ),
]


def _classify(lines: list[str], i: int) -> tuple[str, int] | None:
    """Recognize the constructs a resume is made of (see latex.split_blocks)."""
    line = lines[i]
    if BEGIN_RE.match(line):
        depth = 0
        for end in range(i, len(lines)):
            code = code_part(lines[end])
            depth += code.count(r"\begin{") - code.count(r"\end{")
            if depth <= 0:
                return "env", end + 1
        return None
    if VSPACE_RE.match(line):
        return "vspace", i + 1
    for kind, pattern in (("section", SECTION_RE), ("heading", HEADING_RE), ("note", NOTE_RE)):
        if pattern.match(line):
            text = "\n".join(lines[i:])
            try:
                return kind, i + text.count("\n", 0, match_brace(text, text.index("{"))) + 1
            except Unsupported:
                return None
    return None


class Resume:
    def __init__(self, src: str) -> None:
        self.src = src
        self.info: dict[str, dict] = {}  # node id -> how the node was written in the file
        self._count = 0
        self.doc = self._parse()

    @staticmethod
    def matches(src: str) -> bool:
        return r"\begin{twocolentry}" in src and r"\section{" in src

    def _new(self, node: dict, **info) -> dict:
        """Give a parsed node an id and remember how it was written."""
        self._count += 1
        node = {"id": f"n{self._count}", **node}
        self.info[node["id"]] = {"node": node, **info}
        return node

    # ---------------------------------------------------------------- reading

    def _parse(self) -> dict:
        begin = re.search(r"^[ \t]*\\begin\{document\}[^\n]*\n", self.src, re.M)
        end = re.search(r"^[ \t]*\\end\{document\}", self.src, re.M)
        if not begin or not end:
            raise Unsupported("this file has no document body")
        first_line = self.src.count("\n", 0, begin.end()) + 1
        lines = self.src[begin.end() : end.start()].split("\n")[:-1]
        blocks = split_blocks(lines, _classify)

        def text_of(some: list[Block]) -> str:
            return "".join(line + "\n" for block in some for line in lines[block.start : block.end])

        sections: list[dict] = []
        before: list[Block] = []  # blank lines, remarks and spacing in front of the next thing
        front: list[Block] = []
        for index, block in enumerate(blocks):
            if block.kind == "section" and (not block.depth or _opens_hidden_section(blocks, index)):
                sections.append(self._section(text_of([block]), block, text_of(before)))
                self._place(sections[-1], block, first_line)
            elif block.kind in ("blank", "comment", "vspace", "section"):
                before.append(block)
                continue
            elif not sections:
                front += before + [block]
            elif block.kind == "note" and self._attach_note(sections[-1], text_of(before + [block]), block):
                self.info[sections[-1]["id"]]["note_lines"] = (first_line + block.start, first_line + block.end - 1)
            else:
                hidden = block.depth > sections[-1]["hidden"]
                item = self._item(text_of([block]), block.depth, hidden)
                self.info[item["id"]].update(self._read_lead(text_of(before)))
                item["gap"] = self.info[item["id"]]["gap"]
                self._place(item, block, first_line)
                sections[-1]["items"].append(item)
            before = []
        self.tail = text_of(before) + self.src[end.start() :]
        self.front_end = begin.end() + len(text_of(front))
        for section in sections:
            for item, active in zip(section["items"], _active_gaps(section)):
                self.info[item["id"]]["active"] = active

        setup, _ = read_setup(self.src[: begin.start()])
        name = re.search(r"\\fancyfoot\[C\]\{.*?\\small ([^{}]*)\}", self.src)
        return {
            "kind": "resume",
            "header": self._parse_header(),
            "fullname": name.group(1) if name else "",
            "setup": setup,
            "sections": sections,
        }

    def _place(self, node: dict, block: Block, first_line: int) -> None:
        self.info[node["id"]]["lines"] = (first_line + block.start, first_line + block.end - 1)

    def _section(self, raw: str, block: Block, lead: str) -> dict:
        tex = set_depth(raw, block.depth, 0)
        start = tex.index("{")
        title = tex[start + 1 : match_brace(tex, start)]
        marked = title.endswith(r"\protect\footnotemark")
        nodes = parse_field(title[: -len(r"\protect\footnotemark")] if marked else title)
        node = {"hidden": block.depth > 0, "title": nodes, "note": [], "items": []}
        return self._new(node, raw=raw, depth=block.depth, lead=lead, marked=marked)

    def _attach_note(self, section: dict, raw: str, block: Block) -> bool:
        info = self.info[section["id"]]
        if section["items"] or section["note"] or not info["marked"] or block.depth != info["depth"]:
            return False
        tex = set_depth(raw, block.depth, 0)
        section["note"] = parse_field(tex[tex.index("{") + 1 : tex.rindex("}")])
        info["raw"] += raw
        return True

    def _read_lead(self, lead: str) -> dict:
        """The space above an item is a \\vspace line between it and the item before."""
        gap = ""
        for line in lead.split("\n"):
            if m := VSPACE_RE.match(line.replace("%", "")):
                gap = m.group(1)
        return {"lead": lead, "gap": gap}

    def _item(self, raw: str, depth: int, hidden: bool) -> dict:
        tex = set_depth(raw, depth, 0)
        count, info = self._count, dict(self.info)
        for parse in (self._parse_heading, self._parse_entry, self._parse_list, self._parse_text):
            try:
                node, how = parse(tex)
            except Unsupported:
                self._count, self.info = count, dict(info)
                continue
            node = self._new({"kind": node.pop("kind"), "hidden": hidden, "gap": "", **node}, **how)
            self.info[node["id"]].update(raw=raw, depth=depth)
            # Writing the item again must reproduce it; if it does not, something in it was not understood.
            if squash(self._write_item(node)) == squash(tex):
                return node
            self._count, self.info = count, dict(info)
        return self._new({"kind": "raw", "hidden": hidden, "gap": "", "tex": _dedent(tex)}, raw=raw, depth=depth)

    def _parse_heading(self, tex: str) -> tuple[dict, dict]:
        if not HEADING_RE.match(tex):
            raise Unsupported("not a heading")
        start = tex.index("{")
        end = match_brace(tex, start)
        if tex[end + 1 :].strip():
            raise Unsupported("text after a heading")
        title = tex[start + 1 : end]
        return {"kind": "heading", "title": parse_field(title)}, {"title": title}

    def _parse_entry(self, tex: str) -> tuple[dict, dict]:
        scan = Scanner(tex)
        env = next((env for env in ENTRY_ENVS if scan.take(f"\\begin{{{env}}}")), None)
        if env is None:
            raise Unsupported("not an entry")
        scan.need(r"\begin{twocolentry}")
        lines = tex.split("\n")
        nested = _margin(lines[1]) > _margin(lines[0]) if len(lines) > 1 else False
        date = scan.group()
        title, subtitle = _split_heading(scan.until(r"\end{twocolentry}"))
        tagline, bullets, how = self._parse_body(scan.until(f"\\end{{{env}}}"))
        scan.finish()
        anchor = ""
        inner = title
        if m := re.match(r"\\hypertarget\{([^{}]*)\}\{", title):
            if match_brace(title, m.end() - 1) != len(title) - 1:
                raise Unsupported("text after \\hypertarget")
            anchor, inner = m.group(1), title[m.end() : -1]
        node = {
            "kind": "entry",
            "title": _parse_wrapped(inner, "textbf"),
            "date": _parse_wrapped(date, "textit"),
            "subtitle": _parse_wrapped(subtitle, "textit"),
            "tagline": tagline,
            "bullets": bullets,
        }
        if anchor:
            node["anchor"] = anchor
        return node, {"env": env, "nested": nested, "date": date, "title": title, "subtitle": subtitle, **how}

    def _parse_body(self, tex: str) -> tuple[list, list, dict]:
        """The part under an entry's title: an italic line and bullets, both optional."""
        lines = [line for line in tex.split("\n") if line.strip()]
        if not lines:
            return [], [], {}
        if all(map(is_comment, lines)):
            tagline, bullets, how = self._parse_body(uncomment(tex))
            for bullet in bullets:
                bullet["hidden"] = True
            return [{"t": "off", "c": tagline}] if tagline else [], bullets, how
        scan = Scanner(tex)
        gap = scan.group() if scan.take(r"\vspace") else ""
        scan.need(r"\begin{onecolentry}")
        before, bullets, _ = self._parse_bullets(scan.until(r"\end{onecolentry}"))
        scan.finish()
        return _parse_wrapped(before, "textit"), bullets, {"body_gap": gap, "tagline": before.strip()}

    def _parse_bullets(self, tex: str) -> tuple[str, list, str]:
        """Split at the first list: (text before it, its bullets, its \\begin line). Nothing may follow the list."""
        lines = tex.split("\n")
        for i, line in enumerate(lines):
            bare = uncomment(line)
            hidden = bare != line and is_comment(line)
            m = LIST_BEGIN_RE.match(bare.strip())
            if not m:
                continue
            end = i + 1
            depth = 1
            while depth and end < len(lines):
                code = code_part(uncomment(lines[end]) if hidden else lines[end])
                depth += code.count(r"\begin{") - code.count(r"\end{")
                end += 1
            if depth or "".join(lines[end:]).strip():
                raise Unsupported("text after a list")
            inner = "\n".join(lines[i + 1 : end - 1])
            bullets = self._split_bullets(uncomment(inner) if hidden else inner)
            for bullet in bullets:
                bullet["hidden"] = bullet["hidden"] or hidden
            return "\n".join(lines[:i]), bullets, bare.strip()
        return tex, [], ""

    def _split_bullets(self, tex: str) -> list[dict]:
        chunks: list[tuple[int, list[str]]] = []  # (how often commented out, lines)
        nesting = 0
        for line in tex.split("\n"):
            bare, depth = line, 0
            while is_comment(bare):
                bare, depth = uncomment(bare), depth + 1
            if nesting == 0 and ITEM_RE.match(bare):
                chunks.append((depth, [line]))
            elif chunks:
                chunks[-1][1].append(line)
            elif line.strip():
                raise Unsupported("text before the first bullet")
            code = code_part(bare)
            nesting += code.count(r"\begin{") - code.count(r"\end{")
        bullets = []
        for depth, lines in chunks:
            raw = "\n".join(lines) + "\n"
            text = ITEM_RE.sub("", set_depth(raw, depth, 0), count=1)
            if text.lstrip().startswith("["):
                raise Unsupported("bullet with its own marker")
            before, sub, opening = self._parse_bullets(text)
            node = {"hidden": depth > 0, "text": parse_field(before), "sub": sub}
            bullets.append(self._new(node, raw=raw, depth=depth, opening=opening))
        return bullets

    def _parse_list(self, tex: str) -> tuple[dict, dict]:
        wrap, inner = _unwrap(tex)
        before, bullets, _ = self._parse_bullets(inner)
        if before.strip() or not bullets:
            raise Unsupported("not a list")
        return {"kind": "list", "bullets": bullets}, {"wrap": wrap}

    def _parse_text(self, tex: str) -> tuple[dict, dict]:
        wrap, inner = _unwrap(tex)
        if r"\begin{" in inner:
            raise Unsupported("not plain text")
        paras = []
        for raw in re.split(r"\n[ \t]*\n", inner.strip("\n")):
            text, depth = raw, 0
            while all(is_comment(line) for line in text.split("\n") if line.strip()) and text.strip():
                text, depth = uncomment(text), depth + 1
            gap = ""
            m = re.search(r"\\vspace\{([^{}]*)\}\s*$", text)
            if m and code_part(text[text.rfind("\n", 0, m.start()) + 1 :]).rstrip().endswith("}"):
                text, gap = text[: m.start()], m.group(1)
            node = {"hidden": depth > 0, "text": parse_field(text), "gap": gap}
            paras.append(self._new(node, raw=raw + "\n", depth=depth, text=text))
        return {"kind": "text", "paras": paras}, {"wrap": wrap}

    def _parse_header(self) -> dict | None:
        front = self.src[: self.front_end]
        name = NAME_RE.search(front)
        block = CONTACT_BLOCK_RE.search(front)
        if not name or not block:
            return None
        self.name_span = (name.end(), match_brace(front, name.start(1)))
        self.contact_span = block.span()
        contacts = []
        first_line = front.count("\n", 0, block.start()) + 1
        for offset, line in enumerate(block.group().split("\n")):
            m = next((m for pattern in CONTACT_RES if (m := pattern.search(line))), None)
            if m:
                node = {
                    "hidden": is_comment(line),
                    "icon": m["icon"],
                    "url": re.sub(r"\\([%#&_~])", r"\1", m.groupdict().get("url") or ""),
                    "text": parse_field(m["text"]),
                }
                contacts.append(self._new(node, lines=(first_line + offset,) * 2))
        if squash(_write_contacts(contacts)) != squash(block.group()):
            return None
        line = front.count("\n", 0, name.end()) + 1
        self.info["name"] = {"lines": (line, line)}
        return {"name": parse_field(front[slice(*self.name_span)]), "contacts": contacts}

    # ---------------------------------------------------------------- writing

    def render(self, doc: dict) -> str:
        """The .tex file for an edited doc."""
        out = [apply_edits(self.src[: self.front_end], self._front_edits(doc))]
        out += [self._write_section(section) for section in doc["sections"] if not self._skip(section)]
        return "".join(out) + self.tail

    def _skip(self, node: dict) -> bool:
        """Nothing is written for something without content, unless the file already had it that way."""
        info = self.info.get(node["id"])
        return _is_blank(node) and not (info and _content(node) == _content(info["node"]))

    def _front_edits(self, doc: dict) -> list[Edit]:
        edits = setup_edits(self.src[: self.front_end], doc["setup"])
        old = self.doc["fullname"]
        new = " ".join(doc["fullname"].split())
        if old and new and new != old:
            tex = render_field([new])
            for pattern in (r"pdftitle=\{([^}]*)\}", r"pdfauthor=\{([^}]*)\}", r"\\fancyfoot\[C\]\{.*?\\small ([^{}]*)\}"):
                if (m := re.search(pattern, self.src)) and old in m.group(1):
                    edits.append((*m.span(1), m.group(1).replace(old, tex)))
        header, was = doc["header"], self.doc["header"]
        if header and was:
            if header["name"] != was["name"]:
                edits.append((*self.name_span, render_field(header["name"])))
            if header["contacts"] != was["contacts"]:
                edits.append((*self.contact_span, _write_contacts(header["contacts"])))
        return edits

    def _write_section(self, section: dict) -> str:
        info = self.info.get(section["id"])
        depth = int(section["hidden"])
        if info and all(section[key] == info["node"][key] for key in ("title", "note")):
            head = set_depth(info["raw"], info["depth"], depth)
        else:
            mark = r"\protect\footnotemark" if section["note"] else ""
            head = f"{PAD}\\section{{{render_field(section['title'])}{mark}}}\n"
            if section["note"]:
                head += f"{PAD}\\footnotetext{{{render_field(section['note'])}}}\n"
            head = set_depth(head, 0, depth)
        out = [info["lead"] if info else f"\n{PAD}% {plain_text(section['title']).upper()}\n", head]
        for item, active in zip(section["items"], _active_gaps(section)):
            if self._skip(item):
                continue
            now = depth + item["hidden"]
            how = self.info.get(item["id"])
            out.append(self._write_lead(item, how, active))
            same = how and _content(item) == _content(how["node"])
            out.append(set_depth(how["raw"], how["depth"], now) if same else set_depth(self._write_item(item), 0, now))
        return "".join(out)

    def _write_lead(self, item: dict, info: dict | None, active: bool) -> str:
        gap = item.get("gap") or ""
        if info and gap == info["gap"] and active == info["active"]:
            return info["lead"]
        lines = (info["lead"] if info else "\n").split("\n")
        at = next((i for i, line in enumerate(lines) if VSPACE_RE.match(line.replace("%", ""))), None)
        if gap:
            line = f"{PAD}{'' if active else '% '}\\vspace{{{gap}}}"
            if at is None:
                lines = ["", line] + lines
            else:
                lines[at] = line
        elif at is not None:
            del lines[at : at + 2 if len(lines) > at + 1 and not lines[at + 1].strip() else at + 1]
        return "\n".join(lines)

    def _write_item(self, item: dict) -> str:
        info = self.info.get(item["id"]) or {}
        kind = item["kind"]
        if kind == "raw":
            return indent(item["tex"].strip("\n"), PAD) + "\n"
        if kind == "heading":
            same = info and item["title"] == info["node"]["title"]
            return f"{PAD}\\subsection*{{{info['title'] if same else render_field(item['title'])}}}\n"
        if kind == "entry":
            return self._write_entry(item, info)
        wrap = info.get("wrap", ("onecolentry",))
        pad = PAD * (len(wrap) + 1)
        inner = self._write_list(item["bullets"], pad, r"\begin{highlights}") if kind == "list" else (
            self._write_paras(item["paras"], pad))
        for level in range(len(wrap), 0, -1):
            inner = f"{PAD * level}\\begin{{{wrap[level - 1]}}}\n{inner}{PAD * level}\\end{{{wrap[level - 1]}}}\n"
        return inner

    def _write_entry(self, item: dict, info: dict) -> str:
        env = info.get("env", "projectentry")
        pad = PAD * 2 if info.get("nested") else PAD
        inner = pad + PAD

        def field(name: str, command: str) -> str:
            """One field: copied from the file when it was not edited, written fresh otherwise."""
            if info and item[name] == info["node"][name]:
                return info[name].strip()
            tex = _write_wrapped(item[name], command)
            return rewrap(tex, info[name]) if "\n" in info.get(name, "").strip() else tex

        if info and item["date"] == info["node"]["date"]:
            date = info["date"]
        else:
            date = _write_wrapped(item["date"], "textit") or r"\textit{}"
            if "\n" in date or "\n" in info.get("date", "\n"):
                date = f"\n{indent(date, inner)}\n{pad}"
        out = [f"{PAD}\\begin{{{env}}}\n{pad}\\begin{{twocolentry}}{{{date}}}\n"]
        title = field("title", "textbf")
        if item.get("anchor") and title and not title.startswith(r"\hypertarget"):
            title = f"\\hypertarget{{{item['anchor']}}}{{\n{indent(title, PAD)}\n}}"
        heading = [_first_line(text, inner) for text in (title, field("subtitle", "textit")) if text]
        out += ["\n".join(heading), f"{pad}\\end{{twocolentry}}\n"]

        bullets = [settle(bullet) for bullet in item["bullets"] if not self._skip(bullet)]
        tagline = item["tagline"]
        if bullets or tagline:
            hidden = is_empty(tagline) and all(bullet["hidden"] for bullet in bullets)
            if hidden:  # nothing left to show, so comment out the whole block instead of leaving it empty
                tagline = [part for node in tagline if isinstance(node, dict) for part in node["c"]]
            if info and item["tagline"] == info["node"]["tagline"]:
                line = info.get("tagline", "")
            else:
                line = _write_wrapped(tagline, "textit")
            gap = info.get("body_gap", BODY_GAP)
            body = f"{pad}\\vspace{{{gap}}}\n" if gap else ""
            body += f"{pad}\\begin{{onecolentry}}\n" + (_first_line(line, inner) if line else "")
            if bullets:
                body += self._write_list(bullets, inner, r"\begin{highlights}", hidden)
            body += f"{pad}\\end{{onecolentry}}\n"
            out.append(comment(body) if hidden else body)
        return "".join(out) + f"{PAD}\\end{{{env}}}\n"

    def _write_list(self, bullets: list, pad: str, opening: str, shown: bool = False) -> str:
        """A whole list. `shown` writes hidden bullets as visible, for a caller that comments out the lot."""
        bullets = [settle(bullet) for bullet in bullets if not self._skip(bullet)]
        if not bullets:
            return ""
        hide_all = not shown and all(bullet["hidden"] for bullet in bullets)
        out = []
        for bullet in bullets:
            info = self.info.get(bullet["id"])
            now = 0 if shown or hide_all else int(bullet["hidden"])
            if info and _content(bullet) == _content(info["node"]):
                out.append(set_depth(info["raw"], info["depth"], now))
                continue
            text = indent(render_field(bullet["text"]).rstrip("\n"), pad + PAD).lstrip()
            tex = f"{pad}{PAD}\\item {text}\n"
            sub_opening = (info or {}).get("opening") or NESTED_LIST
            tex += self._write_list(bullet.get("sub") or [], pad + PAD, sub_opening)
            out.append(set_depth(tex, 0, now))
        name = LIST_BEGIN_RE.match(opening).group(1)
        tex = f"{pad}{opening}\n{''.join(out)}{pad}\\end{{{name}}}\n"
        return comment(tex) if hide_all else tex

    def _write_paras(self, paras: list, pad: str) -> str:
        paras = [settle(para) for para in paras if not self._skip(para)]
        out = []
        for i, para in enumerate(paras):
            info = self.info.get(para["id"])
            more = any(not later["hidden"] for later in paras[i + 1 :])
            gap = para.get("gap") or (PARAGRAPH_GAP if more and not para["hidden"] else "")
            was = info["node"] if info else None
            if was and para["text"] == was["text"] and gap == was["gap"]:
                out.append(set_depth(info["raw"], info["depth"], int(para["hidden"])))
                continue
            tex = rewrap(render_field(para["text"]).rstrip("\n"), info["text"] if info else "")
            tex = indent(tex + (f"\n\\vspace{{{gap}}}" if gap else ""), pad) + "\n"
            out.append(set_depth(tex, 0, int(para["hidden"])))
        return "\n".join(out)

    # ---------------------------------------------------------------- positions

    def walk(self, doc: dict):
        """Everything that is written to the file, top to bottom."""
        yield from (contact for contact in (doc["header"] or {}).get("contacts", []) if render_field(contact["text"]))
        pending = list(doc["sections"])
        while pending:
            node = pending.pop(0)
            if not self._skip(node):
                yield settle(node) if "text" in node else node
                pending = [child for key in CHILDREN for child in node.get(key) or []] + pending

    def outline(self, doc: dict) -> list:
        """The content of a doc in a form that can be compared, whatever its line breaks and ids."""
        def flat(value) -> str:
            return comparable(render_inline(value) if isinstance(value, list) else value)

        return [flat((doc["header"] or {}).get("name", []))] + [
            (node.get("kind"), node.get("hidden"), {key: flat(node[key]) for key in TEXTS if node.get(key)})
            for node in self.walk(doc)
        ]

    def positions(self) -> dict[str, tuple[int, int]]:
        """Which lines print what: node ids, plus 'id.title', 'id.date' and so on inside an entry."""
        found = {}
        for node_id, info in self.info.items():
            if "lines" in info and not info.get("depth"):
                found[node_id] = info["lines"]
        for section in self.doc["sections"]:
            if section["id"] in found and "note_lines" in self.info[section["id"]]:
                found[f"{section['id']}.note"] = self.info[section["id"]]["note_lines"]
            for item in section["items"]:
                if item["id"] in found:
                    self._locate(item, found)
        return found

    def _locate(self, item: dict, found: dict) -> None:
        info = self.info[item["id"]]
        raw, first = info["raw"], found[item["id"]][0]
        at = 0

        def place(key: str, piece: str, from_line: int | None = None) -> None:
            nonlocal at
            start = raw.find(piece, at) if piece.strip() else -1
            if start >= 0:
                line = first + raw.count("\n", 0, start)
                found[key] = (from_line or line, line + piece.rstrip("\n").count("\n"))
                at = start

        if item["kind"] == "entry":
            place(f"{item['id']}.title", info["title"], first)  # its row starts with the opening of the entry
            place(f"{item['id']}.subtitle", info["subtitle"], None if info["title"].strip() else first)
            place(f"{item['id']}.date", r"\end{twocolentry}")  # the date is printed when its column ends
            opening = first + raw.count("\n", 0, max(raw.find(r"\begin{onecolentry}", at), 0))
            place(f"{item['id']}.tagline", info.get("tagline", ""), opening)
        pending = list(item.get("bullets") or item.get("paras") or [])
        while pending:
            node = pending.pop(0)
            if not node["hidden"]:
                place(node["id"], self.info[node["id"]]["raw"])
                pending = list(node.get("sub") or []) + pending


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------


def _opens_hidden_section(blocks: list[Block], index: int) -> bool:
    """A commented-out \\section starts a hidden section only when what follows it is commented out too."""
    items = []
    for block in blocks[index + 1 :]:
        if block.kind == "section":
            break
        if block.kind not in ("blank", "comment", "vspace"):
            items.append(block)
    if not items:  # right next to another \\section it is an alternative title for that one
        return all(block.kind != "section" for block in blocks[max(index - 1, 0) : index] + blocks[index + 1 : index + 2])
    return all(block.depth > 0 for block in items)


def _active_gaps(section: dict) -> list[bool]:
    """For each item: is there something visible above it that its space should separate it from?"""
    active, seen = [], False
    for item in section["items"]:
        visible = not section["hidden"] and not item["hidden"]
        active.append(visible and seen)
        if visible:
            seen = item["kind"] != "heading"
    return active


def _content(node: dict) -> dict:
    """A node without the parts that are written around it rather than inside it."""
    return {key: value for key, value in node.items() if key not in ("hidden", "gap", "id")}


def _is_blank(node: dict) -> bool:
    """Has no content: something just added in the editor, or cleared."""
    if "items" in node:
        return not node["title"] and all(map(_is_blank, node["items"]))
    if node.get("kind") == "raw":
        return not node["tex"].strip()
    fields = [node.get(key) for key in ("title", "date", "subtitle", "tagline", "text")]
    children = (node.get("bullets") or []) + (node.get("sub") or []) + (node.get("paras") or [])
    return not any(fields) and all(map(_is_blank, children))


def _margin(line: str) -> int:
    return len(line) - len(line.lstrip())


def _dedent(tex: str) -> str:
    lines = tex.strip("\n").split("\n")
    margin = min((_margin(line) for line in lines if line.strip()), default=0)
    return "\n".join(line[margin:] for line in lines)


def _first_line(tex: str, pad: str) -> str:
    """Put text that already has its own inner indentation at `pad`."""
    lines = tex.split("\n")
    if len(lines) > 1 and not any(line.startswith(" ") for line in lines[1:] if line.strip()):
        return indent(tex, pad) + "\n"
    return pad + tex + "\n"


def _unwrap(tex: str) -> tuple[tuple[str, ...], str]:
    """Strip [first]projectentry / onecolentry around a list or some text: (environments, content)."""
    scan = Scanner(tex)
    outer = next(((env,) for env in ENTRY_ENVS if scan.take(f"\\begin{{{env}}}")), ())
    scan.need(r"\begin{onecolentry}")
    inner = scan.until(r"\end{onecolentry}")
    for env in outer:
        scan.need(f"\\end{{{env}}}")
    scan.finish()
    return (*outer, "onecolentry"), re.sub(r"\n[ \t]*$", "\n", inner.lstrip("\n"))


def _comment_run(tex: str, i: int) -> tuple[str, int, int]:
    """The comment lines around tex[i] (a %): (their content, start, end)."""
    start = end = tex.rfind("\n", 0, i) + 1
    while end < len(tex) and (m := COMMENT_LINE_RE.match(tex, end)):
        end = m.end()
    return uncomment(tex[start:end]), start, end


def _split_heading(tex: str) -> tuple[str, str]:
    r"""An entry's heading is \textbf{title}, then \textit{subtitle} on its own line. Either can be missing."""
    i = skip_space(tex, 0)
    while i < len(tex):
        if tex[i] == "%":
            inner, start, end = _comment_run(tex, i)
            if inner.lstrip().startswith(r"\textit{"):
                return tex[:start].strip(), tex[start:].strip()
            i = end
        elif tex.startswith(r"\textit{", i):
            return tex[:i].strip(), tex[i:].strip()
        elif tex.startswith((r"\textbf{", r"\footnote{"), i):
            i = match_brace(tex, tex.index("{", i)) + 1
        elif tex.startswith(r"\hypertarget{", i):
            i = match_brace(tex, match_brace(tex, tex.index("{", i)) + 1) + 1
        else:
            raise Unsupported("unexpected heading")
        i = skip_space(tex, i)
    return tex.strip(), ""


def _parse_wrapped(tex: str, command: str) -> list:
    r"""Text inside \command{...}, with commented-out alternatives and footnotes next to it."""
    nodes: list = []
    i = skip_space(tex, 0)
    while i < len(tex):
        if tex[i] == "%":
            inner, _, i = _comment_run(tex, i)
            nodes += ([" "] if nodes else []) + [{"t": "off", "c": _parse_wrapped(inner, command)}]
        else:
            name = next((name for name in (command, "footnote") if tex.startswith(f"\\{name}{{", i)), None)
            if name is None:
                raise Unsupported(f"text outside \\{command}")
            start = i + len(name) + 1
            i = match_brace(tex, start) + 1
            content = parse_field(tex[start + 1 : i - 1])
            if name == "footnote":
                nodes.append({"t": "note", "c": content})
            else:
                nodes += [" "] if nodes and content else []
                nodes += content
        i = skip_space(tex, i)
    return nodes


def _write_wrapped(nodes: list, command: str) -> str:
    """The reverse of _parse_wrapped()."""
    out: list[str] = []
    run: list = []

    def flush() -> None:
        notes = []
        while run and isinstance(run[-1], dict) and run[-1]["t"] == "note":
            notes.insert(0, run.pop())
        text = render_field(run)
        if text.strip() or notes:
            after = render_inline(notes)
            out.append(f"\\{command}{{{text}}}{after}" if text.strip() else f"\\{command}{{{after}}}")
        run.clear()

    for node in nodes:
        if isinstance(node, dict) and node["t"] == "off":
            flush()
            hidden = _write_wrapped(node["c"], command)
            if hidden:
                out.append(comment(hidden))
        else:
            run.append(node)
    flush()
    return "\n".join(out)


def _write_contacts(contacts: list) -> str:
    kern = f"{PAD * 2}\\kern 0.25cm%\n"
    out, first = kern, True
    for contact in contacts:
        text = render_field(contact["text"])
        if not text:
            continue
        if contact["url"].strip():
            link = render_field([{"t": "a", "url": contact["url"], "c": ["x"]}])[:-3]  # \hrefWithoutArrow{...}
            line = f"\\mbox{{{link}{{\\color{{black}}{{\\footnotesize{contact['icon']}}}\\hspace*{{0.13cm}}{text}}}}}%"
        else:
            line = f"\\mbox{{{{\\color{{black}}\\footnotesize{contact['icon']}}}\\hspace*{{0.13cm}}{text}}}%"
        if contact["hidden"]:
            out += f"{PAD * 2}% {line}\n"
        else:
            out += ("" if first else f"{PAD * 2}\\AND%\n{kern}") + f"{PAD * 2}{line}\n{kern}"
            first = False
    return out
