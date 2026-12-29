"""Spelling, looked up in the dictionaries that come with Windows. Nothing is sent anywhere.

British and American English are checked separately: a word that is wrong in both is a mistake, a word that is wrong in
one of them only tells which of the two the text is written in.
"""

from __future__ import annotations

import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DICTIONARY = Path(__file__).resolve().parent / "dictionary.txt"  # words the user has confirmed, one per line
BRITISH, AMERICAN = "en-GB", "en-US"
MAX_SUGGESTIONS = 5
WORKERS = 4  # finding suggestions takes about 30 ms per word, so several are looked up at a time

_lock = threading.Lock()
_known: dict[tuple[str, str], bool] = {}  # (language, word) -> whether the dictionary has it
_suggested: dict[tuple[str, str], list[str]] = {}


def check(words: list[str], dictionary: Path = DICTIONARY) -> dict:
    """Look up some words.

    Returns {"available": bool, "wrong": {word: suggestions}, "regional": {word: [language it is right in, the other
    language's spellings]}}.
    """
    confirmed = {word.casefold() for word in read_words(dictionary)}
    words = [word for word in dict.fromkeys(words) if word.casefold() not in confirmed]
    if sys.platform != "win32":
        return {"available": False, "wrong": {}, "regional": {}}
    with _lock:
        try:
            with _Dictionaries() as look_up:
                unknown = {language: {word for word in words if not look_up.knows(language, word)} for language in (BRITISH, AMERICAN)}
                only = {language: unknown[language] - unknown[other] for language, other in _both_ways()}
                main = BRITISH if len(only[AMERICAN]) >= len(only[BRITISH]) else AMERICAN
                both = [word for word in words if word in unknown[BRITISH] & unknown[AMERICAN]]
                _suggest_all([(main, word) for word in both] + [(language, word) for language in only for word in only[language]])
                wrong = {word: _suggested[main, word] for word in both}
                regional = {}
                for language, other in _both_ways():
                    for word in only[other]:  # right in `language`; is there a spelling that is right only in `other`?
                        pairs = [text for text in _suggested[other, word] if " " not in text and not look_up.knows(language, text)]
                        if pairs:
                            regional[word] = [language, pairs]
        except OSError:  # the English dictionaries are not installed
            return {"available": False, "wrong": {}, "regional": {}}
    return {"available": True, "wrong": wrong, "regional": regional}


def _both_ways() -> tuple:
    return (BRITISH, AMERICAN), (AMERICAN, BRITISH)


def _suggest_all(wanted: list[tuple[str, str]]) -> None:
    wanted = [key for key in wanted if key not in _suggested]

    def work(part: list[tuple[str, str]]) -> None:
        with _Dictionaries() as look_up:
            _suggested.update({(language, word): look_up.suggest(language, word) for language, word in part})

    parts = [part for start in range(WORKERS) if (part := wanted[start::WORKERS])]
    with ThreadPoolExecutor(WORKERS) as pool:
        list(pool.map(work, parts))


def read_words(dictionary: Path = DICTIONARY) -> list[str]:
    return dictionary.read_text(encoding="utf-8").split("\n") if dictionary.exists() else []


def change_words(add: list[str], remove: list[str], dictionary: Path = DICTIONARY) -> None:
    """Add words to the user's own dictionary, or take them out again."""
    with _lock:
        words = {word.strip() for word in [*read_words(dictionary), *add]} - {"", *remove}
        dictionary.write_text("".join(f"{word}\n" for word in sorted(words, key=str.casefold)), encoding="utf-8", newline="\n")


# --------------------------------------------------------------------------
# The Windows spell checker (ISpellChecker), called without extra packages
# --------------------------------------------------------------------------

if sys.platform == "win32":
    import ctypes
    from ctypes import HRESULT, POINTER, byref, c_long, c_ulong, c_void_p, c_wchar_p

    _ole = ctypes.WinDLL("ole32")
    _ole.CoTaskMemFree.argtypes = [c_void_p]
    _ole.CoCreateInstance.argtypes = [c_void_p, c_void_p, c_ulong, c_void_p, c_void_p]
    _ole.CoCreateInstance.restype = HRESULT
    _FACTORY = "{7AB36653-1796-484B-BDFA-E74F1DB7C1DC}", "{8E018A9D-2415-4677-BF08-794EA61F94BB}"

    def _guid(text: str):
        out = (ctypes.c_ubyte * 16)()
        _ole.CLSIDFromString(c_wchar_p(text), byref(out))
        return out

    def _call(thing: c_void_p, number: int, *args, types: tuple = (), result=HRESULT):
        """Call the method with this number in the object's table. A failing one raises OSError."""
        table = ctypes.cast(thing, POINTER(POINTER(c_void_p))).contents
        return ctypes.WINFUNCTYPE(result, c_void_p, *types)(table[number])(thing, *args)

    def _release(thing: c_void_p) -> None:
        _call(thing, 2, result=c_ulong)

    class _Dictionaries:
        def __enter__(self) -> _Dictionaries:
            self.checkers: dict[str, c_void_p] = {}
            _ole.CoInitializeEx(None, 0)
            self.factory = c_void_p()
            _ole.CoCreateInstance(byref(_guid(_FACTORY[0])), None, 1, byref(_guid(_FACTORY[1])), byref(self.factory))
            return self

        def __exit__(self, *_error) -> None:
            for thing in [*self.checkers.values(), self.factory]:
                _release(thing)
            _ole.CoUninitialize()

        def _checker(self, language: str) -> c_void_p:
            if language not in self.checkers:
                checker = c_void_p()
                _call(self.factory, 5, language, byref(checker), types=(c_wchar_p, POINTER(c_void_p)))
                self.checkers[language] = checker
            return self.checkers[language]

        def knows(self, language: str, word: str) -> bool:
            key = language, word
            if key not in _known:
                errors, first = c_void_p(), c_void_p()
                _call(self._checker(language), 4, word, byref(errors), types=(c_wchar_p, POINTER(c_void_p)))
                _call(errors, 3, byref(first), types=(POINTER(c_void_p),), result=c_long)
                _known[key] = not first
                if first:
                    _release(first)
                _release(errors)
            return _known[key]

        def suggest(self, language: str, word: str) -> list[str]:
            texts, found = c_void_p(), []
            _call(self._checker(language), 5, word, byref(texts), types=(c_wchar_p, POINTER(c_void_p)))
            while len(found) < MAX_SUGGESTIONS:
                text, count = c_void_p(), c_ulong()
                _call(texts, 3, 1, byref(text), byref(count), types=(c_ulong, POINTER(c_void_p), POINTER(c_ulong)), result=c_long)
                if not count.value:
                    break
                found.append(ctypes.wstring_at(text.value))
                _ole.CoTaskMemFree(text)
            _release(texts)
            return found
