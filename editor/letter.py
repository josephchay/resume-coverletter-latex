r"""Cover letters <-> the data the letter editor works with.

Letter(src).doc is a plain dict the browser can edit:

    fields     {"companyname": text, ...}   the \newcommand values; None for a {PLACEHOLDER} that is still to be filled in
    paras      [{id, hidden, text}]         the body, in \bodytext{...} blocks (cl2, cl3) or plain paragraphs (cl)
    signature  {"image": file name, "width": "3cm", "hidden": whether the picture is left out}; "hidden" is None in a
               file that has no lines for the picture
    setup      the design (see page.py)

Letter(src).render(doc) writes the file again and copies everything that was not edited from src unchanged.
"""

from __future__ import annotations

import re

from latex import (
    COMMAND_CHARS, LINKS, MARKS, Block, Unsupported, comment, comparable, indent, is_comment, match_brace, parse_field,
    render_field, render_inline, rewrap, set_depth, settle, split_blocks, uncomment,
)
from page import Edit, apply_edits, read_setup, setup_edits

LINK = "href"
FIELDS = (
    "sendername", "senderrole", "senderaddress", "sendercity", "senderphone", "senderemail",
    "companyname", "companyindustry", "recipientname", "recipientaddress", "recipientcity",
    "applicationtitle", "salutation", "closing", "letterdate",
)
BODY_COMMANDS = ("recipient", "subject")  # cl.tex sets these in the letter itself
NAMES = frozenset(FIELDS) | {"jobtitle", "today"}  # may appear inside sentences
RECIPIENT_LINES = ("companyname", "recipientname", "recipientaddress", "recipientcity")

PLACEHOLDER_RE = re.compile(r"\{[A-Z]+\}")
RECIPIENT_LINE_RE = re.compile(r"\s*(% ?)?\\(" + "|".join(RECIPIENT_LINES) + r")(?:\\\\)?\s*")
# How a paragraph of cl.tex can start, as opposed to a layout command, a group or a "% =====" banner
PROSE_RE = re.compile(
    r"\s*(?:[^\\{}%=\s]|\{[\[*]\}|\\[&%$#_{]|\\(?:" + "|".join([*NAMES, *MARKS, *COMMAND_CHARS, *LINKS, "url"]) + r")(?![A-Za-z]))"
)

# The lines that print the signature picture. They are commented out in a letter without one.
PICTURE_RE = re.compile(r"^[ \t]*(?:%[ \t]?)*\\includegraphics(?:\[[^\]]*\])?[%\s]*\{\\signatureimage\}[^\n]*", re.M)


def _classify(lines: list[str], i: int) -> tuple[str, int] | None:
    line = lines[i].strip()
    if line == r"\paragraphgap":
        return "gap", i + 1
    if line.startswith(r"\bodytext{"):
        text = "\n".join(lines[i:])
        try:
            return "para", i + text.count("\n", 0, match_brace(text, text.index("{"))) + 1
        except Unsupported:
            return None
    return None


class Letter:
    def __init__(self, src: str) -> None:
        self.src = src
        self.info: dict[str, dict] = {}  # paragraph id -> how it was written in the file
        self.spans: dict[str, tuple[int, int]] = {}  # field -> where its value is
        self.doc = self._parse()

    @staticmethod
    def matches(src: str) -> bool:
        return r"\newcommand{\sendername}" in src and r"\section{" not in src

    # ---------------------------------------------------------------- reading

    def _parse(self) -> dict:
        begin = re.search(r"^[ \t]*\\begin\{document\}[^\n]*\n", self.src, re.M)
        if not begin:
            raise Unsupported("this file has no document body")
        self.body_start = begin.end()
        fields: dict[str, list | None] = {}
        for name in (*FIELDS, "signatureimage", "signaturewidth", *BODY_COMMANDS):
            opener = f"\\{name}" if name in BODY_COMMANDS else f"\\newcommand{{\\{name}}}"
            start_at = begin.end() if name in BODY_COMMANDS else 0
            if m := re.compile(r"^[ \t]*" + re.escape(opener) + r"\s*\{", re.M).search(self.src, start_at):
                inner_start, inner_end = m.end(), match_brace(self.src, m.end() - 1)
                inner = self.src[inner_start:inner_end]
                start = inner_start + len(inner) - len(inner.lstrip())
                self.spans[name] = (start, start + len(inner.strip()))
                tex = inner.strip()
                fields[name] = None if PLACEHOLDER_RE.fullmatch(tex) else parse_field(tex, NAMES, LINK)
        signature = {
            key: self.src[slice(*self.spans[name])] if name in self.spans else ""
            for key, name in (("image", "signatureimage"), ("width", "signaturewidth"))
        }
        self.picture = self._find_picture() if signature["image"] else None
        signature["hidden"] = self.picture[2] > 0 if self.picture else None
        fields.pop("signatureimage", None)
        fields.pop("signaturewidth", None)
        self.macros = r"\bodytext{" in self.src[self.body_start :]
        paras = self._parse_blocks() if self.macros else self._parse_prose()
        return {
            "kind": "letter",
            "fields": fields,
            "signature": signature,
            "setup": read_setup(self.src)[0],
            "paras": paras,
        }

    def _find_picture(self) -> tuple[int, int, int] | None:
        """Where the signature picture is printed, and how many times those lines are commented out."""
        m = PICTURE_RE.search(self.src, self.body_start)
        if not m:
            return None
        lines, depth = m.group().split("\n"), 0
        while all(is_comment(line) for line in lines):
            lines, depth = uncomment("\n".join(lines)).split("\n"), depth + 1
        return None if any(is_comment(line) for line in lines) else (*m.span(), depth)

    def _add(self, tex: str, raw: str, depth: int, lead: str, line: int) -> dict:
        node = {"id": f"p{len(self.info) + 1}", "hidden": depth > 0, "text": parse_field(tex, NAMES, LINK)}
        lines = (line, line + raw.count("\n") - 1)
        self.info[node["id"]] = {"node": node, "raw": raw, "depth": depth, "lead": lead, "text": tex, "lines": lines}
        return node

    def _parse_blocks(self) -> list[dict]:
        r"""Paragraphs written as \paragraphgap \bodytext{...}."""
        body = self.src[self.body_start :]
        lines = body.split("\n")
        first_line = self.src.count("\n", 0, self.body_start) + 1

        def text_of(blocks: list[Block]) -> str:
            return "".join(line + "\n" for block in blocks for line in lines[block.start : block.end])

        paras: list[dict] = []
        before: list[Block] = []
        start = end = None
        for block in split_blocks(lines, _classify):
            if block.kind == "para":
                raw = text_of([block])
                tex = set_depth(raw, block.depth, 0)
                inner = tex[tex.index("{") + 1 : tex.rindex("}")]
                paras.append(self._add(inner, raw, block.depth, text_of(before), first_line + block.start))
                start = before[0].start if start is None and before else block.start if start is None else start
                end = block.end
                before = []
            elif block.kind in ("gap", "blank"):
                before.append(block)
            elif paras:
                break
            else:
                before = []
        self.region = tuple(self.body_start + sum(len(line) + 1 for line in lines[:at]) for at in (start, end))
        return paras

    def _parse_prose(self) -> list[dict]:
        """Paragraphs written as plain text between blank lines."""
        body = self.src[self.body_start :]
        groups = []  # (start, end, text) of everything between blank lines
        for m in re.finditer(r"(?:[ \t]*\S[^\n]*(?:\n|$))+", body):
            shown = m.group()
            while is_comment(shown):
                shown = uncomment(shown)
            groups.append((m.start(), m.end(), bool(PROSE_RE.match(shown))))
        visible = [i for i, group in enumerate(groups) if group[2] and not is_comment(body[group[0] :])]
        if not visible:
            self.region = (self.body_start, self.body_start)
            return []
        first = last = visible[0]
        while first > 0 and groups[first - 1][2]:
            first -= 1
        while last + 1 < len(groups) and groups[last + 1][2]:
            last += 1
        paras = []
        previous_end = groups[first][0]
        for start, end, _ in groups[first : last + 1]:
            raw, depth = body[start:end], 0
            tex = raw
            while all(is_comment(line) for line in tex.split("\n") if line.strip()):
                tex, depth = uncomment(tex), depth + 1
            line = self.src.count("\n", 0, self.body_start + start) + 1
            paras.append(self._add(tex, raw, depth, body[previous_end:start], line))
            previous_end = end
        self.region = (self.body_start + groups[first][0], self.body_start + previous_end)
        return paras

    # ---------------------------------------------------------------- writing

    def render(self, doc: dict) -> str:
        """The .tex file for an edited doc."""
        edits = setup_edits(self.src, doc["setup"])
        for name, value in doc["fields"].items():
            if name in self.spans and value != self.doc["fields"][name]:
                edits.append(self._edit(name, f"{{{name.upper()}}}" if value is None else render_field(value, LINK)))
        for key, name in (("image", "signatureimage"), ("width", "signaturewidth")):
            value = doc["signature"][key].strip()
            if name in self.spans and value and value != self.doc["signature"][key]:
                if not re.fullmatch(r"[\w .()-]+" if key == "image" else r"\d+(\.\d+)?(mm|cm|in|pt)", value):
                    raise ValueError(f"“{value}” cannot be used as the signature's {key}.")
                edits.append((*self.spans[name], value))
        if self.picture and bool(doc["signature"]["hidden"]) != self.doc["signature"]["hidden"]:
            start, end, depth = self.picture
            edits.append((start, end, set_depth(self.src[start:end], depth, int(not depth))))
        if doc["paras"] != self.doc["paras"]:
            edits.append((*self.region, self._write_paras(list(self.walk(doc)))))
        return apply_edits(self.src, edits + self._recipient_edit(doc["fields"]))

    def _edit(self, name: str, tex: str) -> Edit:
        start, end = self.spans[name]
        own_line = self.src[: start].rstrip(" \t").endswith("\n")
        tex = tex.replace("\n", "\n    ") if own_line else tex
        return start, end, tex.rstrip() if own_line else tex

    def _recipient_edit(self, fields: dict) -> list[Edit]:
        r"""Leave out the lines of \recipientdetails that have nothing to show, instead of printing blank lines."""
        m = re.search(r"^[ \t]*\\newcommand\{\\recipientdetails\}\{\n((?:.*\n)*?)\}", self.src, re.M)
        lines = m.group(1).split("\n")[:-1] if m else []
        parts = [RECIPIENT_LINE_RE.fullmatch(line) for line in lines]
        if not lines or not all(parts):
            return []
        rows = []
        for part in parts:
            name, hidden = part.group(2), bool(part.group(1))
            if name in fields and fields[name] != self.doc["fields"][name]:
                hidden = fields[name] == []
            rows.append((name, hidden))
        if [hidden for _, hidden in rows] == [bool(part.group(1)) for part in parts]:
            return []
        shown = [name for name, hidden in rows if not hidden]
        text = "".join(
            f"    {'% ' if hidden else ''}\\{name}" + ("\n" if shown and name == shown[-1] else "\\\\\n")
            for name, hidden in rows
        )
        return [(*m.span(1), text)]

    def _write_paras(self, paras: list) -> str:
        out = []
        for i, para in enumerate(paras):
            info = self.info.get(para["id"])
            now = int(para["hidden"])
            if info and para["text"] == info["node"]["text"]:
                tex = set_depth(info["raw"], info["depth"], now)
            else:
                text = rewrap(render_field(para["text"], LINK).rstrip("\n"), info["text"] if info else "", 90)
                tex = f"\\bodytext{{\n{indent(text, '    ')}\n}}\n" if self.macros else text + "\n"
                tex = set_depth(tex, 0, now)
            if self.macros:
                gap = "\\paragraphgap\n"
                lead = info["lead"] if info and now == info["depth"] else f"\n{comment(gap) if now else gap}\n"
            else:
                lead = "\n" if i else ""
            out.append(lead + tex)
        return "".join(out)

    # ---------------------------------------------------------------- positions

    def walk(self, doc: dict):
        """Everything that is written to the file as a block of its own, top to bottom."""
        return (settle(para) for para in doc["paras"] if render_field(para["text"], LINK).strip())

    def outline(self, doc: dict) -> list:
        """The content of a doc in a form that can be compared, whatever its line breaks and ids."""
        fields = {
            name: value if value is None else comparable(render_inline(value, LINK)) for name, value in doc["fields"].items()
        }
        paras = [(para["hidden"], comparable(render_inline(para["text"], LINK))) for para in self.walk(doc)]
        return [fields, doc["signature"], paras]

    def positions(self) -> dict[str, tuple[int, int]]:
        """Which lines print what: paragraph ids, and 'field:name' for details used outside paragraphs."""
        found = {key: info["lines"] for key, info in self.info.items()}
        inside = {line for first, last in found.values() for line in range(first, last + 1)}
        shown_as = {"recipientdetails": "companyname", "letterSubject": "subject"}
        uses = re.compile(r"\\(" + "|".join((*FIELDS, *BODY_COMMANDS, *shown_as, "signatureimage")) + r")\b")
        first_line = self.src.count("\n", 0, self.body_start) + 1
        lines = self.src[self.body_start :].split("\n")
        printed_until = 0  # text handed to a command, as in \contacttext{...}, counts as being on its last line
        for number, line in enumerate(lines, start=first_line):
            if re.fullmatch(r"\s*\\[A-Za-z]+\{\s*", line):
                rest = "\n".join(lines[number - first_line :])
                printed_until = number + rest.count("\n", 0, match_brace(rest, rest.index("{")))
            if number not in inside and not is_comment(line) and (m := uses.search(line)):
                name = m.group(1)
                number = max(number, printed_until)
                if name == "recipientdetails" and "companyname" not in self.spans:
                    name = "recipient"
                found.setdefault("field:" + shown_as.get(name, name), (number, number))
        return found
