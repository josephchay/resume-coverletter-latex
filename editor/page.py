"""The design shared by every document: paper, margins, font, spacing, headings, footer and colours.

Each setting is read from the line of the file that sets it, and written back to the same place. A setting whose line is
not there, or looks different from what is expected, is simply not offered.
"""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from typing import NamedTuple

GEOMETRY = r"\\usepackage\s*\[[^\]]*?\b{}[^\]]*\]\s*\{{geometry\}}"
SECTION_SPACING = r"^[ \t]*\\titlespacing\*?\{\\section\}\{[^{}]*\}"
PATTERNS = {  # settings that can have any fitting value, and where it is written
    "paper": [r"\\documentclass\[[^\]]*?\b(a4paper|letterpaper)\b", GEOMETRY.format("(a4paper|letterpaper)")],
    "size": [r"\\documentclass\[[^\]]*?\b(\d+pt)\b"],
    "top": [GEOMETRY.format(r"top\s*=\s*([\w.]+)")],
    "bottom": [GEOMETRY.format(r"bottom\s*=\s*([\w.]+)")],
    "left": [GEOMETRY.format(r"left\s*=\s*([\w.]+)")],
    "right": [GEOMETRY.format(r"right\s*=\s*([\w.]+)")],
    "stretch": [r"^[ \t]*\\setstretch\{([\d.]+)\}"],
    "sectionabove": [SECTION_SPACING + r"\{([\w.]+)\}"],
    "sectionbelow": [SECTION_SPACING + r"\{[\w.]+\}\{([\w.]+)\}"],
    "bulletgap": [r"^[ \t]*\\newenvironment\{highlights\}\{[^\]]*?\bparsep\s*=\s*([\w.]+)"],
    "entryright": [r"^[ \t]*\\def\\entryrightgap\{([\d.]+[a-z]{2})\}"],
    "paragraphgap": [r"^[ \t]*\\newcommand\{\\paragraphgap\}\{\\vspace\{([\w.]+)\}\}", r"^[ \t]*\\setlength\{\\parskip\}\{([\w.]+)\}"],
}
TOGETHER = {"paper"}  # written in several places at once; for the others the first pattern that fits is the right one
HEADING = r"^[ \t]*\\titleformat\{\\section\}\{[^\n]*?\\bfseries"
HEADING_SIZE, HEADING_COLOR, HEADING_RULE = r"\\(?:normalsize|large|Large)", r"(?:\\color\{primaryColor\})?", r"(?:\[\\vspace\{1pt\}\\titlerule\])?"
PAGE_NUMBER = r"\fancyfoot[R]{\color{gray}\textit{\small "
CHOICES = {  # settings with a few possible values: the pattern whose group is replaced, and the LaTeX for each value
    "bullet": (r"^[ \t]*\\renewcommand\{?\\labelitemi\}?\{(.*)\}[ \t]*$", {"circle": r"$\circ$", "dot": r"$\bullet$", "dash": "--"}),
    "headsize": (HEADING + rf"({HEADING_SIZE}){HEADING_COLOR}\}}", {"normal": r"\normalsize", "large": r"\large", "larger": r"\Large"}),
    "headcolor": (HEADING + rf"{HEADING_SIZE}({HEADING_COLOR})\}}", {"text": "", "accent": r"\color{primaryColor}"}),
    "headrule": (HEADING + rf"{HEADING_SIZE}{HEADING_COLOR}\}}\{{\}}\{{0pt\}}\{{\}}({HEADING_RULE})[ \t]*$", {"yes": r"[\vspace{1pt}\titlerule]", "no": ""}),
    "linkarrow": (r"^[ \t]*((?:% )?)\\renewcommand\{\\href\}\[2\]\{\\hrefWithoutArrow\{#1\}", {"yes": "", "no": "% "}),
    "footername": (r"^[ \t]*((?:% )?)\\fancyfoot\[C\]\{", {"yes": "", "no": "% "}),
    "pagenumber": (r"^[ \t]*((?:% )?\\fancyfoot\[R\]\{.*\})[ \t]*$", {
        "number": PAGE_NUMBER + r"\thepage}}", "of": PAGE_NUMBER + r"\thepage{} / \pageref*{LastPage}}}", "no": "% " + PAGE_NUMBER + r"\thepage}}",
    }),
}
COLOR_RE = re.compile(r"^[ \t]*\\definecolor\{(\w+)\}\{(HTML|RGB)\}\{([^}]*)\}", re.M)

LENGTH = r"\d{1,3}(\.\d+)?(mm|cm|in|pt|em|ex)"
VALID = {"paper": r"a4paper|letterpaper", "size": r"10pt|11pt|12pt", "stretch": r"[0-3](\.\d+)?"}

PAPER_POINTS = {"a4paper": (595.276, 841.89), "letterpaper": (612.0, 792.0)}  # width, height
UNIT_POINTS = {"mm": 72 / 25.4, "cm": 72 / 2.54, "in": 72.0, "pt": 72 / 72.27}


class Font(NamedTuple):
    """How a font is chosen in LaTeX, and a file and a folder that are there when it is installed."""

    package: str
    family: str = "rm"  # "sf" for a font without serifs
    options: str = ""
    file: str = ""
    folder: str = ""


FONTS = {
    "lmodern": Font("lmodern", file="lm/lmodern.sty", folder="public/lm"),
    "times": Font("times", file="psnfss/times.sty", folder="urw/times"),
    "palatino": Font("palatino", file="psnfss/palatino.sty", folder="urw/palatino"),
    "schoolbook": Font("newcent", file="psnfss/newcent.sty", folder="urw/ncntrsbk"),
    "bookman": Font("bookman", file="psnfss/bookman.sty", folder="urw/bookman"),
    "sans": Font("lmodern", "sf", file="lm/lmodern.sty", folder="public/lm"),
    "helvetica": Font("helvet", "sf", "[scaled=0.92]", "psnfss/helvet.sty", "urw/helvetic"),
    "avantgarde": Font("avant", "sf", file="psnfss/avant.sty", folder="urw/avantgar"),
    "fira": Font("FiraSans", "sf", file="fira/FiraSans.sty", folder="public/fira"),
}
SANS = r"\renewcommand{\familydefault}{\sfdefault}"
PACKAGES = "|".join(sorted({font.package for font in FONTS.values()}))
FONT_RE = re.compile(rf"^[^%\n]*?(\\usepackage(?:\[[^\]\n]*\])?\{{({PACKAGES})\}}({re.escape(SANS)})?)", re.M)
FAMILY_RE = re.compile(r"^[ \t]*\\renewcommand\{\\familydefault\}\{\\(sf|rm)default\}", re.M)

Edit = tuple[int, int, str]  # replace src[start:end] with the text


# --------------------------------------------------------------------------
# Reading and writing
# --------------------------------------------------------------------------


def read_setup(src: str) -> tuple[dict, dict]:
    """Return (values, spans): what the file uses now, and where each value is written."""
    values: dict = {"colors": {}}
    spans: dict[str, list[tuple[int, int]]] = {}
    if font := _read_font(src):
        values["font"] = font
    for key, patterns in PATTERNS.items():
        for pattern in patterns:
            if (key not in values or key in TOGETHER) and (m := re.search(pattern, src, re.M)):
                values.setdefault(key, m.group(1))
                spans.setdefault(key, []).append(m.span(1))
    for m in COLOR_RE.finditer(src):
        name, model, value = m.groups()
        try:
            if model == "RGB":
                value = "".join(f"{int(part):02x}" for part in value.split(","))
            int(value, 16)
        except ValueError:
            continue
        values["colors"][name] = "#" + value.lower()
        spans["color:" + name] = [m.span(3)]
    for key, (pattern, options) in CHOICES.items():
        if m := re.search(pattern, src, re.M):
            value = next((name for name, tex in options.items() if tex == m.group(1)), None)
            if value and not (key == "headcolor" and "primaryColor" not in values["colors"]):
                values[key] = value
                spans[key] = [m.span(1)]
    return values, spans


def setup_edits(src: str, new: dict) -> list[Edit]:
    """The replacements that turn the file's design into `new`."""
    old, spans = read_setup(src)
    edits: list[Edit] = []
    for key in PATTERNS:
        value = str(new.get(key, old.get(key, ""))).replace(" ", "")
        if key in old and value != old[key]:
            if not re.fullmatch(VALID.get(key, LENGTH), value):
                raise ValueError(f"“{value}” is not a valid value for {key}. Lengths need a unit, for example 20mm.")
            edits += [(start, end, value) for start, end in spans[key]]
    for key, (_, options) in CHOICES.items():
        value = new.get(key, old.get(key))
        if key in old and value != old[key]:
            if value not in options:
                raise ValueError(f"“{value}” is not a valid value for {key}.")
            edits.append((*spans[key][0], options[value]))
    if "font" in old and new.get("font", old["font"]) != old["font"]:
        edits += _font_edits(src, new["font"])
    for name, value in new.get("colors", {}).items():
        if name in old["colors"] and value.lower() != old["colors"][name]:
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
                raise ValueError(f"“{value}” is not a colour.")
            start, end = spans["color:" + name][0]
            rgb = ", ".join(str(int(value[i : i + 2], 16)) for i in (1, 3, 5))
            edits.append((start, end, rgb if "," in src[start:end] else value[1:].upper()))
    return edits


def same_setup(one: dict, other: dict) -> bool:
    """Whether two designs are the same, apart from spaces and capitals."""
    def plain(setup: dict) -> dict:
        return {**{key: str(value).replace(" ", "") for key, value in setup.items() if key != "colors"},
                **{f"color:{name}": value.lower() for name, value in setup.get("colors", {}).items()}}
    return plain(one) == plain(other)


def _read_font(src: str) -> str | None:
    m = FONT_RE.search(src)
    if not m:
        return None
    family = "sf" if m.group(3) else other.group(1) if (other := FAMILY_RE.search(src)) else "rm"
    return next((name for name, font in FONTS.items() if (font.package, font.family) == (m.group(2), family)), None)


def _font_edits(src: str, name: str) -> list[Edit]:
    if name not in FONTS:
        raise ValueError(f"“{name}” is not one of the fonts.")
    font = FONTS[name]
    m = FONT_RE.search(src)
    command = rf"\usepackage{font.options}{{{font.package}}}"
    other = None if m.group(3) else FAMILY_RE.search(src)
    if other:  # the file has a line of its own for this
        return [(*m.span(1), command), (*other.span(1), font.family)]
    return [(*m.span(1), command + (SANS if font.family == "sf" else ""))]


def apply_edits(src: str, edits: list[Edit]) -> str:
    for start, end, text in sorted(edits, reverse=True):
        src = src[:start] + text + src[end:]
    return src


# --------------------------------------------------------------------------
# Fonts on this computer
# --------------------------------------------------------------------------


def installed_fonts() -> list[str]:
    """The fonts that can be used without installing anything. Looks for their files, because asking MiKTeX could start an installation."""
    program = shutil.which("pdflatex")
    if not program:
        return []
    places = [Path(program), Path(program).resolve()]
    roots = [parent for place in places for parent in place.parents]  # MiKTeX: its own folder is a few levels up
    roots += [parent / "texmf-dist" for parent in roots]  # TeX Live
    roots += [Path("/usr/share/texlive/texmf-dist"), Path("/usr/share/texmf")]
    roots += [Path(os.environ[name]) / "MiKTeX" for name in ("APPDATA", "LOCALAPPDATA", "PROGRAMDATA") if name in os.environ]
    roots = [root for root in dict.fromkeys(roots) if (root / "tex" / "latex").is_dir() or (root / "fonts" / "type1").is_dir()]

    def there(path: str) -> bool:
        return any((root / path).exists() for root in roots)

    return [name for name, font in FONTS.items() if there(f"tex/latex/{font.file}") and there(f"fonts/type1/{font.folder}")]


# --------------------------------------------------------------------------
# The page
# --------------------------------------------------------------------------


class Layout(NamedTuple):
    """A page and the area inside its margins, in points from the top left corner."""

    width: float
    height: float
    left: float = 0.0
    top: float = 0.0
    right: float = 0.0
    bottom: float = 0.0


def read_layout(src: str) -> Layout:
    setup, _ = read_setup(src)
    width, height = PAPER_POINTS[setup.get("paper", "letterpaper")]

    def margin(name: str) -> float:
        m = re.fullmatch(r"([\d.]+)(mm|cm|in|pt)", setup.get(name, ""))
        return float(m.group(1)) * UNIT_POINTS[m.group(2)] if m else 0.0

    return Layout(width, height, margin("left"), margin("top"), width - margin("right"), height - margin("bottom"))
