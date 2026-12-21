#!/usr/bin/env python3
r"""Fill in a LaTeX cover-letter template from terminal prompts and compile it with pdflatex.

The LaTeX file is expected one directory above this script. You are asked which
.tex file to use, then for the values below. The .tex file is never modified:
your answers replace the contents of these \newcommand definitions in a
temporary copy, which is then compiled:

    \senderrole   \companyname   \recipientaddress   \recipientcity   \companyindustry

Before those questions you can add company or job-ad sources (a website URL, a
text file or pasted text). source_analyzer.py reads them and pre-fills each
question with its best guess as [auto: ...]. At a question, Enter accepts the
guess, ? lists the other candidates and where each came from, - keeps the
template's own value, and anything you type replaces it.

Usage:
    python make_cover_letter.py                              # asks which .tex file to use
    python make_cover_letter.py ../other.tex -o letter.pdf   # skips that question
    python make_cover_letter.py -s https://example.com/careers/backend -y --open
                                                             # no questions: auto-fill, build, open
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

try:  # optional: pre-fills the questions from a website or text (source_analyzer.py, same folder)
    from source_analyzer import auto_fill
except ImportError:
    auto_fill = None

# (macro name, prompt label). Add a row to prompt for another \newcommand, e.g.
# ("recipientname", "Recipient name") or ("salutation", "Salutation").
FIELDS = [
    ("senderrole", "Role / job title"),
    ("companyname", "Company name"),
    ("recipientaddress", "Recipient address"),
    ("recipientcity", "Recipient city"),
    ("companyindustry", "Company industry (placed before the word 'sector')"),
]

# The LaTeX file lives one directory above this script.
TEMPLATE_DIR = Path(__file__).resolve().parent.parent
PREFERRED_TEMPLATE = "cover-letter.tex"  # listed first (and the default) when present
DEFAULT_OUTPUT_NAME = "cover-letter.pdf"

LATEX_SPECIAL = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def latex_escape(text: str) -> str:
    """Make plain text safe to put inside a LaTeX macro (e.g. 'R&D' -> 'R\\&D')."""
    return "".join(LATEX_SPECIAL.get(ch, ch) for ch in text)


def find_macro_body(tex: str, name: str) -> tuple[int, int]:
    r"""Return (start, end) offsets of the text inside the braces of \newcommand{\name}{...}."""
    opener = re.compile(
        # '^' plus optional indentation only, so commented-out definitions are ignored
        r"^[ \t]*\\(?:re)?newcommand\*?\s*\{\\" + re.escape(name) + r"\}\s*\{",
        re.MULTILINE,
    )
    match = opener.search(tex)
    if match is None:
        raise ValueError(f"\\newcommand{{\\{name}}} was not found")

    start = i = match.end()
    depth = 1
    while i < len(tex):
        ch = tex[i]
        if ch == "\\":  # skip escaped characters such as \{ \} \% \\
            i += 2
        elif ch == "%":  # skip LaTeX comments
            newline = tex.find("\n", i)
            i = len(tex) if newline == -1 else newline + 1
        else:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return start, i
            i += 1
    raise ValueError(f"Unbalanced braces in the definition of \\{name}")


def get_macro(tex: str, name: str) -> str:
    start, end = find_macro_body(tex, name)
    return tex[start:end].strip()


def set_macro(tex: str, name: str, latex_value: str) -> str:
    # Slicing (not re.sub) so backslashes in the value are never treated as escapes.
    start, end = find_macro_body(tex, name)
    return tex[:start] + latex_value + tex[end:]


def find_templates() -> list[Path]:
    """The .tex files in TEMPLATE_DIR, with PREFERRED_TEMPLATE first."""
    files = [p for p in TEMPLATE_DIR.glob("*.tex") if p.is_file()]
    return sorted(files, key=lambda p: (p.name != PREFERRED_TEMPLATE, p.name.lower()))


def resolve_template(answer: str, candidates: list[Path]) -> Path | None:
    """Turn what was typed (a list number, a file name or a path) into an existing file."""
    if answer.isdigit() and 1 <= int(answer) <= len(candidates):
        return candidates[int(answer) - 1]
    typed = Path(answer).expanduser()
    if len(typed.parts) == 1:  # a bare name is looked up in TEMPLATE_DIR
        typed = TEMPLATE_DIR / typed
    # typing the name without ".tex" works too
    for path in (typed, typed.parent / (typed.name + ".tex")):
        if path.is_file():
            return path.resolve()
    return None


def choose_template(auto: bool = False) -> Path | None:
    """Ask which LaTeX file to use: a list number, a file name or a path (auto: take the first one)."""
    candidates = find_templates()
    if auto:
        return candidates[0] if candidates else None
    if len(candidates) > 1:
        print(f"LaTeX files in {TEMPLATE_DIR}:")
        for number, path in enumerate(candidates, start=1):
            print(f"  {number}) {path.name}")
        label, hint = "LaTeX file (number or name)", " [1]"
    elif candidates:
        label, hint = "LaTeX file", f" [{candidates[0].name}]"
    else:
        print(f"No .tex files found in {TEMPLATE_DIR}.")
        label, hint = "LaTeX file (name or path)", ""

    while True:
        answer = input(f"{label}{hint}: ").strip().strip("'\"")
        if not answer:
            if candidates:
                return candidates[0]
            print("  Please enter a file name or path.")
            continue
        found = resolve_template(answer, candidates)
        if found is not None:
            return found
        print(f"  Could not find '{answer}'.")


KEEP = object()  # the picker's answer for "use the template's own value"


def pick_candidate(candidates: list[tuple[str, str]], default: str):
    """List the candidates and let the user choose one. Returns its text, KEEP, or None to go back."""
    for number, (value, origin) in enumerate(candidates, start=1):
        print(f"    {number}) {value}    <- {origin}")
    if default:
        print(f"    0) keep the template's own value: {default}")
    while True:
        choice = input("  Pick a number, or press Enter to go back: ").strip()
        if not choice:
            return None
        if choice == "0" and default:
            return KEEP
        if choice.isdigit() and 1 <= int(choice) <= len(candidates):
            return candidates[int(choice) - 1][0]
        print("  Not a valid choice.")


def ask(label: str, default: str, candidates: list[tuple[str, str]] | None = None) -> str | None:
    """Prompt once.

    Returns the text to use, or None to keep the template's own value. Enter accepts the
    value shown in [brackets]: the best auto-filled candidate if there is one, otherwise
    the template's value. '?' lists the candidates and where each came from, '-' keeps the
    template's own value, anything else typed is used as is.
    """
    candidates = candidates or []
    best = candidates[0][0] if candidates else None
    shown = f"auto: {best}" if best else default
    more = f" (? = {len(candidates) - 1} more)" if len(candidates) > 1 else ""
    hint = f" [{shown}]{more}" if shown else ""
    while True:
        answer = input(f"{label}{hint}: ").strip()
        if answer == "?":
            if not candidates:
                print("  Nothing was auto-filled for this field.")
                continue
            picked = pick_candidate(candidates, default)
            if picked is None:
                continue
            return None if picked is KEEP else picked
        if answer == "-" and best and default:
            return None
        if answer:
            return answer
        if best:
            return best
        if default:
            return None
        print("  This field is required.")


def run_auto_fill(sources: list[str], interactive: bool = True) -> dict[str, list[tuple[str, str]]]:
    """Offer the website / text auto-fill step. Returns {macro name: [(value, where it was found), ...]}."""
    if not sources and not interactive:
        return {}
    if auto_fill is None:
        print("Auto-fill is unavailable: source_analyzer.py was not found next to this script.\n")
        return {}
    try:
        found = auto_fill(sources or None)
    except (EOFError, KeyboardInterrupt):
        raise
    except Exception as err:  # auto-fill must never get in the way of manual entry
        print(f"Auto-fill failed ({err}); continuing with manual entry.\n")
        return {}
    candidates = {macro: options for macro, options in found.items() if options and macro in dict(FIELDS)}
    if candidates:
        names = ", ".join(label.split(" (")[0] for macro, label in FIELDS if macro in candidates)
        print(f"Pre-filled: {names}.")
        if interactive:
            print("At each question: Enter accepts [auto: ...], ? lists other candidates, - keeps the template's own value.")
    print()
    return candidates


def summarize_errors(log_text: str) -> str:
    """Pull the LaTeX error message(s) out of a pdflatex log."""
    lines = log_text.splitlines()
    errors = []
    for i, line in enumerate(lines):
        if line.startswith("!") and not line.startswith(("!  ==>", "! Emergency stop")):
            chunk = []
            for text in lines[i : i + 6]:
                if not text.strip():  # an error message ends at the first blank line
                    break
                chunk.append(text)
            errors.append("\n".join(chunk))
    return "\n\n".join(errors[:3]) or "\n".join(lines[-15:])


def latex_hint(log_text: str) -> str:
    """A pointer for the most common pdflatex failures: a missing package or image."""
    package = re.search(r"File [`']([\w.+-]+)\.(?:sty|cls)' not found", log_text)
    if package:
        name = package.group(1)
        return (
            f"\n\nHint: the LaTeX package '{name}' is not installed. Try: tlmgr install {name}\n"
            "(or install a fuller TeX distribution, e.g. texlive-latex-extra and texlive-fonts-recommended "
            "on Debian/Ubuntu)."
        )
    image = re.search(r"File [`']([^']+\.(?:png|jpe?g|pdf))' not found", log_text)
    if image:
        return f"\n\nHint: put {image.group(1)} in the same folder as the .tex file."
    return ""


def compile_pdf(tex_source: str, template_dir: Path, pdf_path: Path) -> None:
    """Compile tex_source with pdflatex and move the resulting PDF to pdf_path.

    pdflatex runs with the template's folder as its working directory, so
    relative files (such as signature-cropped.png) resolve exactly as they do
    when you compile the template itself. All build files (.aux, .log, ...) go
    into a throw-away subfolder that is deleted afterwards. Raises RuntimeError
    with a readable message when anything goes wrong.
    """
    try:
        build_dir = Path(tempfile.mkdtemp(prefix="build_", dir=template_dir))
    except OSError as err:
        raise RuntimeError(f"Cannot write in {template_dir}: {err.strerror or err}") from None
    try:
        (build_dir / "letter.tex").write_text(tex_source, encoding="utf-8")
        result = subprocess.run(
            [
                "pdflatex",
                "-interaction=nonstopmode",
                "-halt-on-error",
                f"-output-directory={build_dir.name}",
                f"{build_dir.name}/letter.tex",
            ],
            cwd=template_dir,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            errors="replace",
        )
        built_pdf = build_dir / "letter.pdf"
        if result.returncode != 0 or not built_pdf.exists():
            log = build_dir / "letter.log"
            log_text = (
                log.read_text(encoding="utf-8", errors="replace")
                if log.exists()
                else result.stdout
            )
            raise RuntimeError("pdflatex failed:\n\n" + summarize_errors(log_text) + latex_hint(log_text))
        try:
            pdf_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(built_pdf), str(pdf_path))
        except PermissionError:
            raise RuntimeError(
                f"Could not write {pdf_path}. If it is open in a PDF viewer, close it and run again."
            ) from None
    finally:
        shutil.rmtree(build_dir, ignore_errors=True)


def fail(message: str) -> int:
    print(message, file=sys.stderr)
    return 1


def open_file(path: Path) -> None:
    """Open the PDF in the default viewer (best effort)."""
    try:
        if sys.platform.startswith("win"):
            os.startfile(str(path))
        else:
            opener = "open" if sys.platform == "darwin" else "xdg-open"
            subprocess.run([opener, str(path)], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        print("Could not open the PDF automatically.")


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "template",
        nargs="?",
        type=Path,
        help="LaTeX file to use; if omitted you are asked to choose one",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        help=f"output PDF (default: {DEFAULT_OUTPUT_NAME} next to the LaTeX file)",
    )
    parser.add_argument(
        "-s",
        "--source",
        action="append",
        default=[],
        metavar="URL_OR_FILE",
        help="company or job-ad website, or a text file, to pre-fill the questions from "
        "(repeatable; skips the source question)",
    )
    parser.add_argument(
        "-y",
        "--yes",
        action="store_true",
        help="ask nothing: use the best auto-filled value for each question, "
        "or the template's own value where nothing was found",
    )
    parser.add_argument("-O", "--open", action="store_true", help="open the PDF when it is ready")
    args = parser.parse_args()

    if shutil.which("pdflatex") is None:
        return fail(
            "pdflatex was not found. Install a TeX distribution "
            "(TeX Live, MacTeX or MiKTeX) and make sure it is on your PATH."
        )

    template = None
    if args.template:
        template = args.template.expanduser().resolve()
        if not template.is_file():
            return fail(f"LaTeX file not found: {template}")

    if args.yes:
        print("Cover letter generator - running without questions (--yes).\n")
    else:
        print("Cover letter generator - press Enter to keep the value shown in [brackets].\n")
    try:
        if template is None:
            template = choose_template(auto=args.yes)
            if template is None:
                return fail(f"No .tex file found in {TEMPLATE_DIR}. Pass the file as an argument.")
        print(f"Using: {template}\n")

        tex = template.read_text(encoding="utf-8")
        try:
            defaults = {macro: get_macro(tex, macro) for macro, _ in FIELDS}
        except ValueError as err:
            return fail(f"{template.name}: {err}")

        candidates = run_auto_fill(args.source, interactive=not args.yes)

        for macro, label in FIELDS:
            options = candidates.get(macro, [])
            if args.yes:
                name = label.split(" (")[0]
                answer = options[0][0] if options else None
                print(f"{name}: {answer if options else defaults[macro]}    <- {options[0][1] if options else 'template'}")
            else:
                answer = ask(label, defaults[macro], options)
            if answer is not None:
                tex = set_macro(tex, macro, latex_escape(answer))
    except (EOFError, KeyboardInterrupt):
        print("\nCancelled.")
        return 1

    output = (args.output or template.with_name(DEFAULT_OUTPUT_NAME)).expanduser().resolve()

    print("\nRunning pdflatex ...")
    try:
        compile_pdf(tex, template.parent, output)
    except RuntimeError as err:
        return fail(str(err))

    print(f"Done: {output}")
    if args.open:
        open_file(output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
