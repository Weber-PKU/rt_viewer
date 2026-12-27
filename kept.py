"""Things that the user keeps under a name in this viewer: a JSON file with a list of rows, {name, ...}, in the settings folder, so that they
serve every project. Antennas (antennas.py) and sets of changed materials (materials.py) are kept this way.

A row is checked when it is saved and again when the file is read, for the file may be older or changed by hand. One that cannot be used stays in
the file and is listed with its `problem`, so that it can be looked at or deleted.
"""
from __future__ import annotations

import functools
import hashlib
import json
import os
import threading
import time
import unicodedata
from pathlib import Path

import engine
from engine import BadRequest

MOST, LONGEST = 200, 60                                # rows of a list, and letters of a name


class Kept:
    """file(): where the list is; what: a row in words, such as "antenna"; look(row): what the page needs of a row beside its name, or BadRequest
    if it cannot be used."""

    def __init__(self, file, what: str, look):
        self.file, self.what = file, what
        self._lock, self._last = threading.RLock(), 0      # _last: the number of the last list that was given out
        self._usable = functools.lru_cache(2 * MOST)(lambda text: self._look(look, text))

    def own(self) -> dict:
        """{own: the rows, at: a number that grows with every list}. A page that gets answers in another order than they were given keeps the one
        with the largest number. A row: {name, rev} with what look() gives, or `problem`: why it cannot be used. `rev` changes with whatever is
        kept under the name."""
        with self._lock:                               # Windows does not replace a file that is being read
            try:
                rows = self._read()
            except BadRequest:                         # said when something is to be written
                rows = []
            return self._told(rows)

    def save(self, name, row: dict, replace=None) -> dict:
        """Keep a row; replace: True to write over one of that name. Returns own() and `item`, {name, rev} of the row."""
        if replace not in (None, True, False) or isinstance(replace, (int, float)) and not isinstance(replace, bool):
            raise BadRequest("replace must be true or false")
        name = name_of(name)
        with self._lock:
            rows = self._read()
            if any(_named(r, name) for r in rows) and replace is not True:
                raise BadRequest(f"there is {self._a} {name!r} already")
            rows = [r for r in rows if not _named(r, name)] + [{"name": name, **row}]
            if len(rows) > MOST:
                raise BadRequest(f"{MOST} are kept at most: delete some")
            return {**self._write(rows), "item": {"name": name, "rev": _rev(row)}}

    def rename(self, b: dict) -> dict:
        """Body {name, to}, and `rev` to be sure that it is still what was seen. Returns own() and `item`."""
        to = name_of(b.get("to"))
        with self._lock:
            rows = self._read()
            one = self._find(rows, b)
            if any(r is not one and _named(r, to) for r in rows):
                raise BadRequest(f"there is {self._a} {to!r} already")
            one["name"] = to
            return {**self._write(rows), "item": {"name": to, "rev": _rev(one)}}

    def delete(self, b: dict) -> dict:
        """Body {name}, and `rev` as for rename(). Returns own()."""
        with self._lock:
            rows = self._read()
            one = self._find(rows, b)
            return self._write([r for r in rows if r is not one])

    # ------------------------------------------------------------------------------------------- the file
    @property
    def _a(self) -> str:
        return f"{'an' if self.what[0] in 'aeiou' else 'a'} {self.what}"

    def _read(self) -> list:
        file = Path(self.file())
        try:
            rows = json.loads(file.read_text(encoding="utf-8"))
            if not isinstance(rows, list):
                raise ValueError("not a list")
            return rows
        except FileNotFoundError:
            return []
        except (OSError, ValueError) as e:             # what cannot be read must not be written over
            raise BadRequest(f"{file} cannot be read ({e}): repair it or move it away") from None

    def _write(self, rows: list) -> dict:
        rows, file = sorted(rows, key=lambda r: _title(r).lower()), Path(self.file())
        file.parent.mkdir(parents=True, exist_ok=True)
        new = file.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
        new.write_text(json.dumps(rows, indent=1), encoding="utf-8")
        os.replace(new, file)
        return self._told(rows)

    def _told(self, rows: list) -> dict:
        self._last = max(self._last + 1, time.time_ns() // 1000)       # grows also from one start of the viewer to the next
        return {"own": [{"name": _title(r), "rev": _rev(r), **self._usable(json.dumps(r, sort_keys=True))} for r in rows], "at": self._last}

    def _find(self, rows: list, b: dict):
        name, rev = b.get("name"), b.get("rev")
        same = [r for r in rows if _title(r) == name]
        for r in same:
            if rev is None or _rev(r) == rev:
                return r
        raise BadRequest(f"the {self.what} {name!r} was changed meanwhile") if same else engine.NotFound(f"there is no {self.what} {name!r}")

    def _look(self, look, text: str) -> dict:
        row = json.loads(text)
        try:
            if not isinstance(row, dict):
                raise BadRequest(f"it is no {self.what}")
            name_of(row.get("name"))
            return look(row)
        except (BadRequest, OverflowError) as e:       # one bad row must not hide the others
            return {"problem": str(e)}


def name_of(v) -> str:
    v = " ".join(v.split()) if isinstance(v, str) else ""
    if not 0 < len(v) <= LONGEST:
        raise BadRequest(f"a name needs 1 to {LONGEST} letters")
    if any(unicodedata.category(c) == "Cc" for c in v):
        raise BadRequest("a name holds no control characters")
    return v


def _title(row) -> str:
    return row["name"] if isinstance(row, dict) and isinstance(row.get("name"), str) and row["name"].strip() else "(without a name)"


def _named(row, name: str) -> bool:
    return isinstance(row, dict) and row.get("name") == name


def _rev(row) -> str:
    what = {k: v for k, v in row.items() if k != "name"} if isinstance(row, dict) else row
    return hashlib.sha1(json.dumps(what, sort_keys=True).encode()).hexdigest()[:12]
