r"""LaTeX <-> editable text, shared by the resume and the cover letters.

The browser edits text as a list of nodes. A node is a plain string or one of:

    {"t": "b" | "i" | "sup", "c": [...]}     bold, italic, superscript
    {"t": "a", "url": "...", "c": [...]}     link ("#name" jumps to a \hypertarget in the same PDF)
    {"t": "note", "c": [...]}                footnote
    {"t": "off", "c": [...]}                 commented-out text
    {"t": "var", "name": "companyname"}      a \newcommand value used inside a sentence
    {"t": "br"}                              line break
    {"t": "tex", "tex": "..."}               any other LaTeX, kept exactly as written

parse_inline() turns LaTeX into nodes and render_inline() turns nodes back into LaTeX.
"""

from __future__ import annotations

import re
import urllib.parse
from dataclasses import dataclass
from difflib import SequenceMatcher

# Characters that LaTeX treats specially, or that need a command to print correctly.
ESCAPES = {
    "\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}",
    "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
    "<": r"\textless{}", ">": r"\textgreater{}", "|": r"\textbar{}",
    "\u00a0": "~", "–": "--", "—": "---", "‘": "`", "’": "'", "“": "``", "”": "''",
    "…": r"\ldots{}", "•": r"\textbullet{}", "·": r"\textperiodcentered{}", "°": r"\textdegree{}",
    "€": r"\texteuro{}", "£": r"\textsterling{}", "©": r"\textcopyright{}", "®": r"\textregistered{}",
    "™": r"\texttrademark{}", "×": r"$\times$", "÷": r"$\div$", "±": r"$\pm$", "−": "$-$",
    "≤": r"$\leq$", "≥": r"$\geq$", "≠": r"$\neq$", "≈": r"$\approx$", "→": r"$\rightarrow$", "←": r"$\leftarrow$",
    "\u2010": "-", "\u2011": "-", "\u2009": " ", "\u202f": " ",
    "\u200b": "", "\u200d": "", "\u2060": "", "\ufeff": "", "\u00ad": "",
}
# The same table read backwards: \ldots -> …, $\times$ -> ×
COMMAND_CHARS = {m.group(1): ch for ch, tex in ESCAPES.items() if (m := re.fullmatch(r"\\([A-Za-z]+)\{\}", tex))}
COMMAND_CHARS["dots"] = "…"
MATH_CHARS = {tex: ch for ch, tex in ESCAPES.items() if tex.startswith("$")}

MARKS = {"textbf": "b", "textit": "i", "emph": "i", "textsuperscript": "sup", "footnote": "note"}
LINKS = ("href", "hrefWithoutArrow", "hyperlink")
MARK_COMMANDS = {"b": "textbf", "i": "textit", "sup": "textsuperscript", "note": "footnote"}

SPACE_RE = re.compile(r"[ \t\n]*")
WORD_RE = re.compile(r"\\([A-Za-z]+\*?)")
PLAIN_RE = re.compile(r"[^\\{}$%&#^_~`'\- \t\n]+")
COMMENT_RE = re.compile(r"([ \t]*)% ?(.*)")
COMMENT_LINE_RE = re.compile(r"[ \t]*%[^\n]*(?:\n|$)")
LINE_JOIN_RE = re.compile(r"\n?[ \t]*")


class Unsupported(ValueError):
    """LaTeX the editor cannot show as fields. Callers fall back to keeping it as raw LaTeX."""


# --------------------------------------------------------------------------
# Comments: the .tex files use commented-out blocks as "hidden" content
# --------------------------------------------------------------------------


def is_comment(line: str) -> bool:
    return line.lstrip().startswith("%")


def comment(text: str) -> str:
    """Comment out every line the way a code editor does: '% ' at the shallowest indentation."""
    lines = text.split("\n")
    indent = min((len(line) - len(line.lstrip()) for line in lines if line.strip()), default=0)
    return "\n".join(line[:indent] + "% " + line[indent:] if line.strip() else line for line in lines)


def uncomment(text: str) -> str:
    """Remove one level of commenting (the reverse of comment())."""
    return "\n".join(m.group(1) + m.group(2) if (m := COMMENT_RE.match(line)) else line for line in text.split("\n"))


def code_part(line: str) -> str:
    """The line without its trailing comment."""
    m = re.match(r"(?:[^\\%]|\\.)*", line)
    return m.group() if m else line


def squash(tex: str) -> str:
    """LaTeX with insignificant whitespace removed, to check that nothing else was lost.

    A line that ends in a comment keeps its line break: joining it to the next line would hide that line too.
    """
    out = []
    for line in tex.split("\n"):
        text = "".join(line.split())
        out.append(text + "\n" if "%" in line and code_part(line) != line else text)
    return "".join(out)


# --------------------------------------------------------------------------
# Scanning
# --------------------------------------------------------------------------


def match_brace(s: str, i: int, raw: bool = False) -> int:
    """Index of the '}' closing the '{' at s[i]. raw=True does not treat % as a comment (URLs)."""
    depth = 0
    while i < len(s):
        ch = s[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "%" and not raw:
            newline = s.find("\n", i)
            if newline < 0:
                break
            i = newline
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise Unsupported("unbalanced braces")


def skip_space(s: str, i: int) -> int:
    return SPACE_RE.match(s, i).end()


class Scanner:
    """Reads a block of LaTeX piece by piece; raises Unsupported as soon as something unexpected turns up."""

    def __init__(self, tex: str) -> None:
        self.tex, self.at = tex, 0

    def take(self, literal: str) -> bool:
        start = skip_space(self.tex, self.at)
        if not self.tex.startswith(literal, start):
            return False
        self.at = start + len(literal)
        return True

    def need(self, literal: str) -> None:
        if not self.take(literal):
            raise Unsupported(f"expected {literal}")

    def group(self) -> str:
        """The content of the next {...}."""
        start = skip_space(self.tex, self.at)
        if self.tex[start : start + 1] != "{":
            raise Unsupported("expected {")
        end = match_brace(self.tex, start)
        self.at = end + 1
        return self.tex[start + 1 : end]

    def until(self, literal: str) -> str:
        """Everything before `literal`, which may not be inside a comment."""
        start = at = self.at
        while (at := self.tex.find(literal, at)) >= 0:
            line = self.tex[self.tex.rfind("\n", 0, at) + 1 : at]
            if code_part(line) == line:
                self.at = at + len(literal)
                return self.tex[start:at]
            at += 1
        raise Unsupported(f"expected {literal}")

    def finish(self) -> None:
        if self.tex[self.at :].strip():
            raise Unsupported("unexpected content at the end")


@dataclass
class Block:
    """Some whole lines of a file: lines[start:end]."""

    kind: str  # "blank", "comment", "text", or a kind named by the caller's classify()
    start: int
    end: int
    depth: int  # how many times the lines are commented out


def split_blocks(lines: list[str], classify, offset: int = 0, depth: int = 0) -> list[Block]:
    """Split lines into blocks, looking inside commented-out content as well.

    classify(lines, i) returns (kind, end) for a construct that starts at lines[i], or None for plain text.
    """
    blocks: list[Block] = []
    i = 0
    while i < len(lines):
        if not lines[i].strip():
            kind, end = "blank", i + 1
        elif is_comment(lines[i]):
            end = _comment_end(lines, i)
            inner = split_blocks(uncomment("\n".join(lines[i:end])).split("\n"), classify, offset + i, depth + 1)
            if any(block.kind not in ("blank", "comment") for block in inner):
                blocks += inner
            else:  # an ordinary remark, not commented-out content
                blocks.append(Block("comment", offset + i, offset + end, depth + 1))
            i = end
            continue
        elif found := classify(lines, i):
            kind, end = found
        else:
            kind, end = "comment" if depth else "text", i + 1
            while end < len(lines) and lines[end].strip() and not is_comment(lines[end]) and not classify(lines, end):
                end += 1
        blocks.append(Block(kind, offset + i, offset + end, depth))
        i = end
    return blocks


def _comment_end(lines: list[str], i: int) -> int:
    """End of a run of comment lines. Blank lines inside a commented-out environment belong to the run."""
    opened = 0
    while i < len(lines):
        if not lines[i].strip():
            following = next((k for k in range(i, len(lines)) if lines[k].strip()), None)
            if opened <= 0 or following is None or not is_comment(lines[following]):
                break
            i = following
        elif not is_comment(lines[i]):
            break
        else:
            bare = lines[i]
            while is_comment(bare):
                bare = uncomment(bare)
            opened += code_part(bare).count(r"\begin{") - code_part(bare).count(r"\end{")
            i += 1
    return i


def set_depth(text: str, was: int, now: int) -> str:
    """Comment out or restore text until it is commented `now` times."""
    for _ in range(was, now):
        text = comment(text)
    for _ in range(now, was):
        text = uncomment(text)
    return text


# --------------------------------------------------------------------------
# LaTeX -> nodes
# --------------------------------------------------------------------------


def parse_inline(s: str, names: frozenset = frozenset()) -> list:
    """Parse one run of text (no blank lines). `names` are the macros shown as details, e.g. companyname."""
    nodes: list = []

    def add(item) -> None:
        if isinstance(item, str):
            if nodes and isinstance(nodes[-1], str):
                if item == " " and nodes[-1].endswith(" "):
                    return
                nodes[-1] += item
                return
            if not item:
                return
        nodes.append(item)

    def space(i: int) -> int:
        end = skip_space(s, i)
        if s.count("\n", i, end) > 1:
            raise Unsupported("paragraph break")
        return end

    i = 0
    while i < len(s):
        ch = s[i]
        if ch in " \t\n":
            i = space(i)
            add(" ")
        elif m := PLAIN_RE.match(s, i):
            add(m.group())
            i = m.end()
        elif ch == "%":
            i = _parse_comment(s, i, nodes, add, names)
        elif ch == "\\":
            m = WORD_RE.match(s, i)
            i = _parse_command(s, m, add, space, names) if m else _parse_symbol(s, i, add, space)
        elif ch == "{":
            end = match_brace(s, i)
            inner = s[i + 1 : end]
            # {[} keeps a leading bracket from being read as an option; {} only ends a command name
            add(inner if inner in ("", "[", "]", "*") else {"t": "tex", "tex": s[i : end + 1]})
            i = end + 1
        elif ch == "$":
            end = s.find("$", i + 1)
            if end < 0:
                raise Unsupported("unfinished formula")
            tex = s[i : end + 1]
            add(MATH_CHARS.get(tex) or {"t": "tex", "tex": tex})
            i = end + 1
        elif s.startswith("---", i):
            add("—")
            i += 3
        elif s.startswith(("--", "``", "''"), i):
            add({"--": "–", "``": "“", "''": "”"}[s[i : i + 2]])
            i += 2
        elif ch in "-'`~":
            add({"-": "-", "'": "'", "`": "‘", "~": "\u00a0"}[ch])
            i += 1
        else:  # a stray } & # ^ _
            raise Unsupported(f"unexpected {ch}")
    return nodes


def _parse_comment(s: str, i: int, nodes: list, add, names: frozenset) -> int:
    line_start = s.rfind("\n", 0, i) + 1
    if s[line_start:i].strip():
        end = s.find("\n", i)
        end = len(s) if end < 0 else end
        if s[i + 1 : end].strip():
            raise Unsupported("comment at the end of a line")
        return LINE_JOIN_RE.match(s, end).end()  # a lone % joins two lines
    end = line_start
    while end < len(s) and (m := COMMENT_LINE_RE.match(s, end)):
        end = m.end()
    hidden = uncomment(s[line_start:end]).strip()
    spaced = not nodes or (isinstance(nodes[-1], str) and nodes[-1].endswith((" ", "\u00a0")))
    if hidden:
        try:
            content = parse_inline(hidden, names)
        except Unsupported:
            content = [{"t": "tex", "tex": hidden}]
        add({"t": "off", "c": content})
    if spaced and s[end:].strip():
        add(" ")  # the break before the comment already printed this space; repeat it so both sides read well
    return end


def _parse_symbol(s: str, i: int, add, space) -> int:
    two = s[i : i + 2]
    if len(two) < 2:
        raise Unsupported("stray backslash")
    if two[1] in "&%$#_{}":
        add(two[1])
    elif two[1] in " \n":
        add(" ")
    elif two == "\\\\":
        if s[i + 2 : i + 3] in ("*", "["):
            raise Unsupported("line break with options")
        add({"t": "br"})
        return space(i + 2)
    else:  # \, \- \/ and accents such as \'e or \"{o}
        end = i + 2
        if two[1] in "'`^\"~=.":
            end = match_brace(s, end) + 1 if s[end : end + 1] == "{" else end + 1
        add({"t": "tex", "tex": s[i:end]})
        return end
    return i + 2


def _parse_command(s: str, m: re.Match, add, space, names: frozenset) -> int:
    name, i = m.group(1), m.end()

    def argument(at: int, raw: bool = False) -> tuple[str, int]:
        at = skip_space(s, at)
        if s[at : at + 1] != "{":
            raise Unsupported(f"\\{name} without an argument")
        end = match_brace(s, at, raw)
        return s[at + 1 : end], end + 1

    if name in ("begin", "end", "item", "par", "vspace"):
        raise Unsupported(f"\\{name} inside text")
    if name in MARKS:
        body, i = argument(i)
        content = parse_inline(body.strip() if name == "footnote" else body, names)
        add({"t": MARKS[name], "c": content})
        return i
    if name in LINKS:
        url, i = argument(i, raw=True)
        body, i = argument(i)
        url = "#" + url if name == "hyperlink" else re.sub(r"\\([%#&_~{}$])", r"\1", url)
        add({"t": "a", "url": url, "c": parse_inline(body, names), "m": name})
        return i
    if name == "url":
        url, i = argument(i, raw=True)
        if "\\" in url:
            raise Unsupported("escaped \\url")
        add({"t": "a", "url": url, "c": [url], "m": "url"})
        return i
    if name in names or name in COMMAND_CHARS:
        add(COMMAND_CHARS[name] if name in COMMAND_CHARS else {"t": "var", "name": name})
        return i + 2 if s.startswith("{}", i) else space(i)  # LaTeX ignores spaces after a command name
    end = i
    while s[end : end + 1] in ("{", "["):
        if s[end] == "{":
            end = match_brace(s, end) + 1
        else:
            end = s.find("]", end) + 1
            if not end:
                raise Unsupported("unfinished option")
    add({"t": "tex", "tex": s[m.start() : end]})
    return end if end > i else space(i)


def trim(nodes: list) -> list:
    """Drop spaces and line breaks at the two ends of a field."""
    nodes = list(nodes)
    while nodes and nodes[0] == {"t": "br"}:
        nodes.pop(0)
    while nodes and nodes[-1] == {"t": "br"}:
        nodes.pop()
    if nodes and isinstance(nodes[0], str):
        nodes[0] = nodes[0].lstrip(" ")
    if nodes and isinstance(nodes[-1], str):
        nodes[-1] = nodes[-1].rstrip(" ")
    return [node for node in nodes if node != ""]


def parse_field(tex: str, names: frozenset = frozenset(), link: str = "hrefWithoutArrow") -> list:
    """parse_inline() for a whole field. Anything that would not survive a round trip stays raw LaTeX."""
    tex = tex.strip()
    if not tex:
        return []
    try:
        nodes = trim(parse_inline(tex, names))
        if comparable(render_field(nodes, link)) == comparable(tex):
            return nodes
    except Unsupported:
        pass
    return [{"t": "tex", "tex": tex}]


def comparable(tex: str) -> str:
    """squash(), minus the differences in spelling and line breaks that render_inline() may introduce."""
    out = ""
    for hidden, text in _segments(tex):
        if hidden:
            out += "%" + comparable(uncomment(text)) + "\n"
            continue
        text = re.sub(r"\\emph\b", r"\\textit", text).replace(r"\dots", r"\ldots")
        text = re.sub(r"(?<!\\)%[ \t]*(?=\n|$)", "", text)  # a lone % only joins two lines
        text = re.sub(r"(\\[A-Za-z]+)\s*(?:\{\}|\\[ \n]|\\$)", r"\1 ", text)  # \name{} and "\name\ " print the same
        out += squash(text).replace("``", '"').replace("''", '"').replace(r"\_", "_")
    return out.strip("\n")


# --------------------------------------------------------------------------
# Nodes -> LaTeX
# --------------------------------------------------------------------------


def escape(text: str, before: str = "") -> str:
    """Plain text -> LaTeX. Straight double quotes become proper opening and closing quotes."""
    text = " ".join(re.split(r"[ \t\r\n]+", text))
    if before.strip() and text.startswith('"'):
        text = "”" + text[1:]
    text = re.sub(r'(^|[\s(\[{/–—-])"', r"\1“", text).replace('"', "”")
    return "".join(ESCAPES.get(ch, ch) for ch in text)


def escape_url(url: str) -> str:
    url = urllib.parse.quote(url.strip(), safe="%/:?#[]@!&'()*+,;=~-._")
    return re.sub(r"([%#&])", r"\\\1", url)


def plain_text(nodes: list, details: dict | None = None) -> str:
    """The readable text of some nodes, without hidden parts and footnotes."""
    out = []
    for node in nodes or []:
        if isinstance(node, str):
            out.append(node)
        elif node["t"] == "var":
            out.append((details or {}).get(node["name"], ""))
        elif node["t"] == "br":
            out.append(" ")
        elif node["t"] not in ("off", "note", "tex"):
            out.append(plain_text(node["c"], details))
    return "".join(out)


def is_empty(nodes: list | None) -> bool:
    """True when nothing would be printed."""
    return all(
        not node.strip() if isinstance(node, str)
        else node["t"] in ("off", "br") or ("c" in node and node["t"] != "note" and is_empty(node["c"]))
        for node in nodes or []
    )


def settle(node: dict) -> dict:
    """Hiding all the text of a bullet or paragraph is the same as hiding the bullet or paragraph itself."""
    text = node["text"]
    if text and is_empty(text) and any(isinstance(part, dict) and part["t"] == "off" for part in text):
        shown = [inner for part in text if isinstance(part, dict) and part["t"] == "off" for inner in part["c"]]
        return {**node, "hidden": True, "text": trim(shown)}
    return node


def render_inline(nodes: list, link: str = "hrefWithoutArrow") -> str:
    r"""Nodes -> LaTeX. `link` is the command used for new links (\href draws an arrow in rs.tex)."""
    out = ""
    for node in nodes:
        kind = "text" if isinstance(node, str) else node["t"]
        if kind == "off":
            hidden = render_inline(node["c"], link).strip()
            if hidden:
                if out.endswith("\\ "):
                    out = out[:-2] + "{}"
                elif out and not out.endswith((" ", "\n")):
                    out += "%"  # no space here, so do not let the line break add one
                out = out.rstrip(" ") + ("\n" if out and not out.endswith("\n") else "") + comment(hidden) + "\n"
            continue
        if kind == "text":
            piece = escape(node, out[-1:])
        elif kind == "br":
            piece = "\\\\\n"
        elif kind == "var":
            piece = "\\" + node["name"]
        elif kind == "tex":
            piece = node["tex"].strip()
        elif kind == "a":
            piece = _render_link(node, link)
        else:
            inner = render_inline(node["c"], link)
            piece = f"\\{MARK_COMMANDS[kind]}{{{inner.strip() if kind == 'note' else inner}}}" if inner.strip() else inner
        if not piece:
            continue
        if not out or out.endswith("\n"):
            piece = piece.lstrip(" ")
            if piece.startswith(("[", "*")):
                piece = "{" + piece[0] + "}" + piece[1:]  # not an option of the command before it
        elif re.search(r"\\[A-Za-z]+$", out):  # keep a command name apart from what follows it
            if piece[0] == " ":
                piece = "\\" + piece
            elif piece[0].isalpha():
                piece = "{}" + piece
        elif out.endswith(" ") and not out.endswith("\\ "):
            piece = piece.lstrip(" ")
        out += piece
    return out


def render_field(nodes: list, link: str = "hrefWithoutArrow") -> str:
    """render_inline() for a whole field. Ends with a line break only when the last line is a comment."""
    return render_inline(trim(nodes), link)


def _render_link(node: dict, link: str) -> str:
    url, text = node["url"].strip(), render_inline(node["c"], link)
    if not url or not text.strip():
        return text
    if url.startswith("#"):
        return f"\\hyperlink{{{url[1:]}}}{{{text}}}"
    if node.get("m") == "url" and plain_text(node["c"]) == url and not re.search(r"[%#\\{}^\s]", url):
        return f"\\url{{{url}}}"
    command = node["m"] if node.get("m") in ("href", "hrefWithoutArrow") else link
    return f"\\{command}{{{escape_url(url)}}}{{{text}}}"


# --------------------------------------------------------------------------
# Line breaks
# --------------------------------------------------------------------------


GAP = r"(?<!\\)\s+"  # whitespace between words; "\ " is a space that must not become a line break


def _segments(tex: str) -> list[tuple[bool, str]]:
    """Split into runs of commented-out and visible lines."""
    runs: list[tuple[bool, list[str]]] = []
    for line in tex.split("\n"):
        hidden = is_comment(line)
        if runs and runs[-1][0] == hidden:
            runs[-1][1].append(line)
        else:
            runs.append((hidden, [line]))
    return [(hidden, "\n".join(lines)) for hidden, lines in runs]


def _words(text: str) -> list[str]:
    return re.split(GAP, text.strip())


def rewrap(new: str, old: str, width: int = 100) -> str:
    """Break the lines of `new` where `old` broke them, so a small edit stays a small diff in git."""
    old_segments = [(hidden, text, _words(text)) for hidden, text in _segments(old)]
    width = max([width] + [len(line.strip()) for line in old.split("\n")])
    out = []
    for hidden, text in _segments(new):
        words = _words(text)
        best, best_ratio = None, 0.3
        for was_hidden, old_text, old_words in old_segments:
            if was_hidden == hidden:
                ratio = SequenceMatcher(None, words, old_words, autojunk=False).ratio()
                if ratio > best_ratio:
                    best, best_ratio = old_text, ratio
        if hidden:
            inner = uncomment(text)
            out.append(comment(rewrap(inner, uncomment(best) if best else "", width)) if inner.strip() else text)
        else:
            out.append(_fill(words, best or "", width))
    return "\n".join(out)


def _fill(words: list[str], old: str, width: int) -> str:
    breaks = ["\n" in gap for gap in re.findall(GAP, old.strip())]
    after: set[int] = set()  # indexes of words that end a line
    for a, b, size in SequenceMatcher(None, words, _words(old), autojunk=False).get_matching_blocks():
        after.update(a + k for k in range(size) if b + k < len(breaks) and breaks[b + k])
    lines, line = [], ""
    for index, word in enumerate(words):
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}" if line else word
        if index in after:
            lines.append(line)
            line = ""
    return "\n".join(lines + [line] if line else lines)


def indent(text: str, by: str) -> str:
    """Indent every line that has text."""
    return "\n".join(by + line if line.strip() else line for line in text.split("\n"))
