"""Undo for the brain's file changes (roadmap W5).

Before an allowed file change runs, the PreToolUse path (agent.py `_decide`)
calls `UndoStore.snapshot`. What is kept:

    Write / Edit / MultiEdit / NotebookEdit   the file's previous content, or "did not exist"
    PowerShell Remove-Item (one file)          the file's content
    PowerShell Move-Item / Rename-Item         source + destination (moved back on undo;
                                               an overwritten destination is kept too)
    PowerShell Copy-Item (one file)            the destination's previous content, or "did not exist"

PowerShell is parsed conservatively: one statement, one existing file, absolute
paths, no variables / pipes / wildcards / -Recurse. Anything unsure is simply
not snapshotted; the snapshot never blocks a tool.

After the tool runs, `finish` (PostToolUse) records each path's new hash, so an
undo can refuse when the file changed since (unless `force`).

Storage: <root>/<n>/meta.json + blob files; FILE_CAP per file and TOTAL_CAP in all.

One request, one group (intelligence plan I8): every change made between two `end_turn` calls
(agent.py calls it when the brain's turn ends) carries the same `turn` id. `undo_turn` puts back
everything the last request changed, newest first. The store keeps at least the last MAX_CHANGES
changes and drops old ones a whole request at a time, so a request is never left half kept: the
oldest request goes only when at least MAX_CHANGES changes are left without it (a request of 50
changes followed by one small edit is still there to undo; before, it went whole and one change
was left). So the store can hold more than MAX_CHANGES for a while, always fewer than MAX_CHANGES
plus the oldest request's size. Only TOTAL_CAP bytes can make it keep fewer. A single request that
makes more than TURN_CAP changes, or more bytes than TOTAL_CAP, loses its oldest ones, and its
oldest kept record then carries how many went (`cut`), which `undo_turn` says.
MAX_CHANGES and TURN_CAP are first values, not measured.

Integrity (security review E-11): the store is under AppData, where the brain's
own Write tool could forge a record ("blob": "C:\\Users\\me\\.ssh\\id_rsa") and
use undo to copy any file somewhere readable. So every meta.json is signed with
an HMAC (meta.sig next to it); a record without a valid signature, with a blob
name other than `blob<n>`, a blob outside its own record folder, a blob whose
content no longer matches the recorded hash, or a record folder that leads
outside the store, is never used.

The signing key (I8): the app makes it once, keeps it in its own key store (encrypted by the
operating system's secret store, electron/services/undo-key.js) and hands it to the engine in
JARVIS_VOICE_UNDO_KEY at start. It is taken out of the environment as this module loads, so the
brain's own commands never inherit it, and it is never written by the engine. With it, the
history survives an engine restart. Without it (no secret store on this PC, or the engine run by
hand) the key is random for this process, as before, and a record written by an earlier engine
process cannot be verified and is ignored.

A change above the caps is recorded as "skipped" with a note (it cannot be undone). The memory
folder, the store itself and anything safety.py treats as secret are never copied.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import threading
import time
from dataclasses import dataclass
from typing import Any

from jarvis_voice import safety

# How many changes are kept (first value; it was 10, too few for one request that edits many files).
MAX_CHANGES = 50
# One request alone may keep up to this many before its own oldest changes go (first value).
TURN_CAP = 200
FILE_CAP = 20 * 1024 * 1024
TOTAL_CAP = 200 * 1024 * 1024

FILE_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})

KEY_ENV = "JARVIS_VOICE_UNDO_KEY"
_KEY_HEX = re.compile(r"[0-9a-fA-F]{64}")


def _take_key() -> tuple[bytes, bool]:
    """(key, kept across restarts). The app's key comes in the environment and is removed from it
    here; anything else (absent, malformed) = a random key for this process only."""
    given = os.environ.pop(KEY_ENV, "").strip()
    if _KEY_HEX.fullmatch(given):
        return bytes.fromhex(given), True
    return secrets.token_bytes(32), False


# Signing key for meta.json: the app's (kept in its key store, never written by the engine), or random per process.
_SIGN_KEY, KEY_KEPT = _take_key()
SIG_FILE = "meta.sig"
_BLOB_NAME = re.compile(r"blob\d+")
_HASH = re.compile(r"[0-9a-f]{64}")
_KINDS = {"write": 1, "delete": 1, "copy": 1, "move": 2}


def default_root() -> str:
    """The engine's per-user data folder (the app's userData via JARVIS_VOICE_AGENT_HOME), else %APPDATA%/Jarvis/undo."""
    override = os.environ.get("JARVIS_VOICE_UNDO_DIR", "").strip()
    if override:
        return override
    home = os.environ.get("JARVIS_VOICE_AGENT_HOME", "").strip()
    if home:
        return os.path.join(home, "undo")
    base = os.environ.get("APPDATA", "").strip() or os.path.expanduser("~")
    return os.path.join(base, "Jarvis", "undo")


# ── PowerShell parsing (conservative) ───────────────────────────────────────

_VERBS = {
    "move-item": "move", "mv": "move", "move": "move", "mi": "move",
    "rename-item": "rename", "ren": "rename", "rni": "rename",
    "remove-item": "delete", "rm": "delete", "del": "delete", "erase": "delete", "ri": "delete",
    "copy-item": "copy", "cp": "copy", "copy": "copy", "cpi": "copy",
}
_PATH_FLAGS = frozenset({"-path", "-literalpath", "-lp", "-pspath"})
_DEST_FLAGS = frozenset({"-destination", "-dest"})
_NAME_FLAGS = frozenset({"-newname"})
_SWITCHES = frozenset({"-force", "-confirm:$false", "-passthru", "-verbose", "-f", "-v", "--"})
_VALUE_SWITCHES = frozenset({"-erroraction", "-ea"})
_UNSAFE = re.compile(r"[;|&<>`(){}@\n\r]")
_TOKEN = re.compile(r"'[^']*'|\"[^\"]*\"|[^\s'\"]+")
_ENV = re.compile(r"\$env:([A-Za-z_][A-Za-z0-9_()]*)|\$\{env:([A-Za-z_][A-Za-z0-9_()]*)\}", re.I)
_HOME = re.compile(r"^(?:\$home|~)(?=[\\/]|$)", re.I)


@dataclass(frozen=True)
class ShellChange:
    verb: str  # move | rename | delete | copy
    source: str
    dest: str = ""  # final file path (moves, renames, copies)


def _expand(text: str) -> str | None:
    """`$env:X`, `$HOME`, `~` filled in; any other `$` = unknown → None."""
    text = _HOME.sub(lambda _m: os.path.expanduser("~"), text)

    def env(match: re.Match[str]) -> str:
        value = os.environ.get(match.group(1) or match.group(2), "")
        return value if value else "\x00"

    text = _ENV.sub(env, text)
    if "$" in text or "\x00" in text:
        return None
    return text


def _value(token: str) -> str | None:
    if token.startswith("'") and token.endswith("'") and len(token) >= 2:
        return token[1:-1]  # single quotes: literal
    if token.startswith('"') and token.endswith('"') and len(token) >= 2:
        token = token[1:-1]
    return _expand(token)


def _is_abs(path: str) -> bool:
    return bool(re.match(r"^[A-Za-z]:[\\/]", path) or path.startswith("\\\\") or (os.name != "nt" and path.startswith("/")))


def parse_powershell(command: str) -> ShellChange | None:
    """A simple single-file Move/Rename/Remove/Copy-Item, or None when unsure."""
    text = str(command or "").strip()
    if not text or _UNSAFE.search(text):
        return None
    tokens = _TOKEN.findall(text)
    if not tokens or tokens[0].lower() not in _VERBS:
        return None
    verb = _VERBS[tokens[0].lower()]
    named: dict[str, str] = {}
    positional: list[str] = []
    i = 1
    while i < len(tokens):
        token = tokens[i]
        low = token.lower()
        if low in _SWITCHES:
            i += 1
            continue
        if low in _VALUE_SWITCHES:
            i += 2
            continue
        target = "path" if low in _PATH_FLAGS else "dest" if low in _DEST_FLAGS else "name" if low in _NAME_FLAGS else ""
        if target:
            if i + 1 >= len(tokens) or target in named:
                return None
            named[target] = tokens[i + 1]
            i += 2
            continue
        if low.startswith("-"):
            return None  # -Recurse, -Include, -WhatIf, … : not a simple single-file change
        positional.append(token)
        i += 1
    order = ["path", "name" if verb == "rename" else "dest"]
    for token in positional:
        slot = next((name for name in order if name not in named), None)
        if slot is None:
            return None
        named[slot] = token
    raw_path = named.get("path")
    if raw_path is None or "," in raw_path.strip("'\""):
        return None
    source = _value(raw_path)
    if not source or re.search(r"[*?\[\]]", source) or not _is_abs(source):
        return None
    source = os.path.normpath(source)
    if not os.path.isfile(source):
        return None
    if verb == "delete":
        return None if "dest" in named or "name" in named else ShellChange("delete", source)
    if verb == "rename":
        raw_name = named.get("name")
        name = _value(raw_name) if raw_name else None
        if not name or re.search(r"[\\/*?\[\]:]", name) or name in (".", ".."):
            return None
        dest = os.path.join(os.path.dirname(source), name)
    else:
        raw_dest = named.get("dest")
        dest_text = _value(raw_dest) if raw_dest else None
        if not dest_text or re.search(r"[*?\[\]]", dest_text) or "," in dest_text or not _is_abs(dest_text):
            return None
        dest = os.path.normpath(dest_text)
        if os.path.isdir(dest) or dest_text.endswith(("\\", "/")):
            dest = os.path.join(dest, os.path.basename(source))
        if os.path.isdir(dest):
            return None
    if os.path.normcase(os.path.abspath(dest)) == os.path.normcase(os.path.abspath(source)):
        return None
    return ShellChange("move" if verb == "rename" else verb, source, dest)


# ── Store ──────────────────────────────────────────────────────────────────


def _state(path: str) -> str | None:
    """sha256 of a file, None when absent, "dir" for a folder."""
    if os.path.isdir(path):
        return "dir"
    if not os.path.isfile(path):
        return None
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _mb(size: int) -> str:
    return f"{size / (1024 * 1024):.1f} MB"


def _sign(data: bytes) -> str:
    return hmac.new(_SIGN_KEY, data, hashlib.sha256).hexdigest()


def _inside(path: str, folder: str) -> bool:
    """Does `path` (links resolved) sit inside `folder` (links resolved)?"""
    try:
        target = os.path.normcase(os.path.realpath(path))
        base = os.path.normcase(os.path.realpath(folder)).rstrip("\\/")
    except (OSError, ValueError):
        return False
    return target.startswith(base + os.sep)


class UndoStore:
    def __init__(self, root: str, memory_dir: str = "", *, max_changes: int = MAX_CHANGES,
                 file_cap: int = FILE_CAP, total_cap: int = TOTAL_CAP, turn_cap: int = TURN_CAP) -> None:
        self.root = os.path.abspath(root)
        self.memory_dir = memory_dir or ""
        self.max_changes = max_changes
        self.file_cap = file_cap
        self.total_cap = total_cap
        self.turn_cap = max(turn_cap, max_changes)
        self._lock = threading.RLock()
        self._turn = ""      # the id of the request now running ("" until its first change)

    # ── one request, one group ──

    def end_turn(self) -> None:
        """The brain's turn is over: the next change starts a new group."""
        with self._lock:
            self._turn = ""

    def _turn_id(self) -> str:
        if not self._turn:
            self._turn = secrets.token_hex(8)
        return self._turn

    # ── what is excluded ──

    def _excluded(self, path: str) -> bool:
        full = os.path.normcase(os.path.abspath(path))
        for folder in (self.root, self.memory_dir):
            if folder:
                base = os.path.normcase(os.path.abspath(folder)).rstrip("\\/")
                if full == base or full.startswith(base + os.sep):
                    return True
        return safety.is_private_path(path)

    # ── records on disk ──

    def _ids(self) -> list[int]:
        try:
            return sorted(int(name) for name in os.listdir(self.root) if name.isdigit())
        except OSError:
            return []

    def _folder(self, rid: int) -> str | None:
        """The record's folder, only when it really is a folder inside the store (no link leading out)."""
        folder = os.path.join(self.root, str(rid))
        if os.path.islink(folder) or not os.path.isdir(folder):
            return None
        return folder if _inside(folder, self.root) else None

    def _load(self, rid: int) -> dict[str, Any] | None:
        folder = self._folder(rid)
        if folder is None:
            return None
        try:
            with open(os.path.join(folder, "meta.json"), "rb") as handle:
                data = handle.read()
            with open(os.path.join(folder, SIG_FILE), encoding="ascii") as handle:
                signature = handle.read().strip()
        except (OSError, ValueError):
            return None
        if not hmac.compare_digest(signature, _sign(data)):
            return None  # forged, edited, or written by an earlier engine process
        try:
            meta = json.loads(data.decode("utf-8"))
        except ValueError:
            return None
        return meta if self._valid(meta, rid, folder) else None

    def _valid(self, meta: Any, rid: int, folder: str) -> bool:
        """Shape check of a (signed) record: its own id, known kind, absolute paths, `blob<n>` names inside its folder."""
        if not isinstance(meta, dict) or meta.get("id") != rid or meta.get("kind") not in _KINDS:
            return False
        entries = meta.get("entries")
        if not isinstance(entries, list):
            return False
        if meta.get("status") != "skipped" and len(entries) != _KINDS[meta["kind"]]:
            return False
        for entry in entries:
            if not isinstance(entry, dict):
                return False
            path = entry.get("path")
            if not isinstance(path, str) or not path or "\x00" in path or not os.path.isabs(path):
                return False
            if os.path.normpath(path) != path:
                return False  # every path is stored normalised: "..", "/./" or mixed separators = not ours
            for name in ("before", "after"):
                value = entry.get(name)
                if value is not None and value != "dir" and not (isinstance(value, str) and _HASH.fullmatch(value)):
                    return False
            blob = entry.get("blob")
            if blob is None:
                continue
            if not isinstance(blob, str) or not _BLOB_NAME.fullmatch(blob) or entry.get("before") in (None, "dir"):
                return False
            if not _inside(os.path.join(folder, blob), folder):
                return False
        return True

    def _save(self, meta: dict[str, Any]) -> None:
        folder = os.path.join(self.root, str(meta["id"]))
        data = json.dumps(meta, indent=1).encode("utf-8")
        tmp = os.path.join(folder, "meta.json.tmp")
        with open(tmp, "wb") as handle:
            handle.write(data)
        os.replace(tmp, os.path.join(folder, "meta.json"))
        sig_tmp = os.path.join(folder, SIG_FILE + ".tmp")
        with open(sig_tmp, "w", encoding="ascii") as handle:
            handle.write(_sign(data))
        os.replace(sig_tmp, os.path.join(folder, SIG_FILE))

    def _drop(self, rid: int) -> None:
        shutil.rmtree(os.path.join(self.root, str(rid)), ignore_errors=True)

    def _size(self, rid: int) -> int:
        folder = os.path.join(self.root, str(rid))
        try:
            return sum(entry.stat().st_size for entry in os.scandir(folder) if entry.is_file())
        except OSError:
            return 0

    def _groups(self, ids: list[int]) -> list[list[int]]:
        """The record ids, oldest first, as runs that belong to one request (a record with no turn id,
        or one that cannot be read, is a group of its own)."""
        groups: list[list[int]] = []
        last = None
        for rid in ids:
            meta = self._load(rid)
            turn = str(meta.get("turn") or "") if meta else ""
            if turn and turn == last:
                groups[-1].append(rid)
            else:
                groups.append([rid])
            last = turn
        return groups

    def _prune(self, keep: int) -> None:
        """Old changes go a whole request at a time, and only while at least `max_changes` are left without
        the oldest request. Only the newest request can lose part of itself: past `turn_cap` changes, or
        when it alone is over `total_cap` bytes (never the record `keep`). The bytes cap always wins."""
        ids = self._ids()
        groups = self._groups(ids)
        cut = 0   # changes of the newest request that went (with what its dropped records already carried)

        def drop_oldest() -> None:
            nonlocal cut
            if len(groups) > 1:
                for rid in groups.pop(0):
                    self._drop(rid)
                    ids.remove(rid)
                return
            gone = self._load(ids[0]) or {}
            carried = gone.get("cut")
            cut += 1 + (carried if isinstance(carried, int) and not isinstance(carried, bool) and carried > 0 else 0)
            self._drop(ids.pop(0))
            groups[0].pop(0)

        while len(ids) > self.max_changes:
            if len(groups) == 1:
                if len(ids) <= self.turn_cap:
                    break
            elif len(ids) - len(groups[0]) < self.max_changes:
                break   # without the oldest request fewer than `max_changes` would be left: it stays whole
            drop_oldest()
        while ids and ids[0] != keep and sum(self._size(rid) for rid in ids) > self.total_cap:
            drop_oldest()
        if cut and ids:
            oldest = self._load(ids[0])
            if oldest is not None:
                oldest["cut"] = cut
                self._save(oldest)

    # ── snapshot ──

    def snapshot(self, tool_name: str, tool_input: dict[str, Any] | None, tool_id: str | None = None) -> int | None:
        """Keep what the change will overwrite. Returns the record id, or None (nothing to keep)."""
        tool_input = tool_input or {}
        plan = self._plan(tool_name, tool_input)
        if plan is None:
            return None
        kind, entries, summary = plan
        if any(self._excluded(entry["path"]) for entry in entries):
            return None
        with self._lock:
            os.makedirs(self.root, exist_ok=True)
            rid = (self._ids() or [0])[-1] + 1
            folder = os.path.join(self.root, str(rid))
            os.makedirs(folder, exist_ok=True)
            meta: dict[str, Any] = {
                "id": rid, "time": time.time(), "tool": tool_name, "kind": kind, "summary": summary,
                "tool_id": tool_id or "", "status": "pending", "note": "", "entries": [],
                "turn": self._turn_id(),
            }
            try:
                return self._fill(meta, folder, entries)
            except BaseException:
                self._drop(rid)
                raise

    def _fill(self, meta: dict[str, Any], folder: str, entries: list[dict[str, Any]]) -> int | None:
        rid = meta["id"]
        for index, entry in enumerate(entries):
            path = entry["path"]
            before = _state(path)
            if before == "dir":
                self._drop(rid)
                return None
            record = {"path": path, "before": before, "blob": None, "after": None}
            if before is not None and entry.get("keep", True):
                size = os.path.getsize(path)
                if size > self.file_cap:
                    meta["status"] = "skipped"
                    meta["note"] = f"{path} is {_mb(size)}, over the {_mb(self.file_cap)} limit, so no copy was kept"
                    meta["entries"] = []
                    for name in os.listdir(folder):
                        if name.startswith("blob"):
                            os.remove(os.path.join(folder, name))
                    break
                blob = f"blob{index}"
                shutil.copyfile(path, os.path.join(folder, blob))
                record["blob"] = blob
            meta["entries"].append(record)
        self._save(meta)
        self._prune(keep=rid)
        return rid

    def _plan(self, tool_name: str, tool_input: dict[str, Any]) -> tuple[str, list[dict[str, Any]], str] | None:
        if tool_name in FILE_TOOLS:
            raw = tool_input.get("file_path") or tool_input.get("notebook_path") or ""
            if not raw or not os.path.isabs(str(raw)):
                return None
            path = os.path.normpath(str(raw))
            verb = "created or rewrote" if tool_name == "Write" else "edited"
            return "write", [{"path": path}], f"{verb} {path}"
        if tool_name in safety.SHELL_TOOLS:
            change = parse_powershell(str(tool_input.get("command") or ""))
            if change is None:
                return None
            if change.verb == "delete":
                return "delete", [{"path": change.source}], f"deleted {change.source}"
            if change.verb == "copy":
                return "copy", [{"path": change.dest}], f"copied {change.source} to {change.dest}"
            # Move: the source comes back by moving; only an overwritten destination needs a copy.
            return "move", [{"path": change.source, "keep": False}, {"path": change.dest}], f"moved {change.source} to {change.dest}"
        return None

    # ── after the tool ran ──

    def finish(self, tool_id: str, ok: bool = True) -> None:
        """PostToolUse (ok) / PostToolUseFailure (not ok) for the record made for this call."""
        if not tool_id:
            return
        with self._lock:
            for rid in reversed(self._ids()):
                meta = self._load(rid)
                if meta and meta.get("tool_id") == tool_id and meta.get("status") in ("pending", "skipped"):
                    if not ok:
                        self._drop(rid)
                    elif meta.get("status") == "pending":
                        self._settle(meta)
                    return

    def _settle(self, meta: dict[str, Any]) -> None:
        """Record each path's state now; a call that changed nothing leaves no record."""
        for entry in meta["entries"]:
            entry["after"] = _state(entry["path"])
        if all(entry["after"] == entry["before"] for entry in meta["entries"]):
            self._drop(meta["id"])
            return
        meta["status"] = "done"
        self._save(meta)

    def _records(self) -> list[dict[str, Any]]:
        """Newest first; leftover pending records (no PostToolUse came) are settled now."""
        out = []
        for rid in reversed(self._ids()):
            meta = self._load(rid)
            if meta is None:
                self._drop(rid)
                continue
            if meta.get("status") == "pending":
                self._settle(meta)
                if not os.path.isdir(os.path.join(self.root, str(rid))):
                    continue
            out.append(meta)
        return out

    # ── tools ──

    def list_recent(self) -> str:
        with self._lock:
            records = self._records()
        if not records:
            return "No recent file changes are saved for undo."
        lines = ["Recent file changes, newest first:"]
        for number, meta in enumerate(records, 1):
            when = time.strftime("%H:%M", time.localtime(meta.get("time", 0)))
            tail = f" (cannot be undone: {meta['note']})" if meta.get("status") == "skipped" else ""
            lines.append(f"{number}. {when} {meta.get('summary', '')}{tail}")
        last = self._last_turn(records)
        if len(last) > 1:
            lines.append(f"Changes 1 to {len(last)} were made for the same request (whole_request undoes them together).")
        return "\n".join(lines)

    @staticmethod
    def _last_turn(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The newest record and every record before it made for the same request (records are newest first)."""
        if not records:
            return []
        turn = str(records[0].get("turn") or "")
        if not turn:
            return records[:1]
        group = []
        for meta in records:
            if str(meta.get("turn") or "") != turn:
                break
            group.append(meta)
        return group

    def undo(self, count: int = 1, force: bool = False) -> str:
        count = max(1, min(int(count or 1), max(self.max_changes, self.turn_cap)))
        with self._lock:
            records = self._records()
            if not records:
                return "There is no recent file change to undo."
            return "\n".join(self._undo_records(records[:count], force)[0])

    def undo_turn(self, force: bool = False) -> str:
        """Put back every file change made for the last request that changed files, newest first."""
        with self._lock:
            records = self._records()
            if not records:
                return "There is no recent file change to undo."
            group = self._last_turn(records)
            done, left = self._undo_records(group, force)
            if left:
                done.append(f"{left} earlier change{'s' if left != 1 else ''} of that request {'were' if left != 1 else 'was'} left as "
                            f"{'they are' if left != 1 else 'it is'}.")
            gone = group[-1].get("cut")
            if isinstance(gone, int) and not isinstance(gone, bool) and gone > 0:
                done.append(f"That request made {gone} earlier change{'s' if gone != 1 else ''} that {'were' if gone != 1 else 'was'} "
                            "over the limit of what is kept, so they cannot be undone. Say so.")
            return "\n".join(done)

    def _undo_records(self, records: list[dict[str, Any]], force: bool) -> tuple[list[str], int]:
        """Undo these (newest first), stopping at the first that cannot be. Returns (lines, how many were not reached)."""
        done: list[str] = []
        for index, meta in enumerate(records):
            if meta.get("status") == "skipped":
                self._drop(meta["id"])
                done.append(f"Could not undo: {meta.get('summary')} — {meta.get('note')}.")
                continue
            problem = self._check(meta, force)
            if problem:
                done.append(f"Not undone: {problem}")
                return done, len(records) - index - 1
            try:
                done.append(self._restore(meta))
            except OSError as error:
                done.append(f"Not undone: {meta.get('summary')} — {error}")
                return done, len(records) - index - 1
            self._drop(meta["id"])
        return done, 0

    def _check(self, meta: dict[str, Any], force: bool) -> str:
        for entry in meta["entries"]:
            verdict = safety.review_file("Write", {"file_path": entry["path"]}, self.memory_dir)
            if verdict.action != "allow" or self._excluded(entry["path"]):
                return f"{entry['path']} is a protected file."
        if force:
            return ""
        for entry in meta["entries"]:
            if _state(entry["path"]) != entry["after"]:
                return (f"{entry['path']} was changed after that change ({meta.get('summary')}), so undoing would lose "
                        "the newer changes. Only if they confirm, call again with force=true.")
        return ""

    def _put_back(self, meta: dict[str, Any], entry: dict[str, Any]) -> None:
        path = entry["path"]
        if entry["before"] is None:
            if os.path.isfile(path):
                os.remove(path)
            return
        folder = self._folder(int(meta["id"]))
        blob = str(entry.get("blob") or "")
        if folder is None or not _BLOB_NAME.fullmatch(blob):
            raise OSError("the saved copy is not in the undo store")
        source = os.path.join(folder, blob)
        if os.path.islink(source) or not os.path.isfile(source) or not _inside(source, folder):
            raise OSError("the saved copy is not in the undo store")
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        tmp = path + ".jarvis-undo.tmp"
        shutil.copyfile(source, tmp)
        # The copy must be exactly what was saved (a swapped or hard-linked blob is refused).
        if _state(tmp) != entry["before"]:
            os.remove(tmp)
            raise OSError("the saved copy was changed after it was made")
        os.replace(tmp, path)

    def _restore(self, meta: dict[str, Any]) -> str:
        kind = meta.get("kind")
        entries = meta["entries"]
        if kind == "move":
            source, dest = entries
            if not os.path.isfile(dest["path"]):
                raise OSError(f"{dest['path']} is no longer there to move back")
            os.makedirs(os.path.dirname(source["path"]) or ".", exist_ok=True)
            os.replace(dest["path"], source["path"])
            if dest["before"] is not None:
                self._put_back(meta, dest)
                return f"Undone: moved {dest['path']} back to {source['path']} and restored the file it had replaced."
            return f"Undone: moved {dest['path']} back to {source['path']}."
        for entry in entries:
            self._put_back(meta, entry)
        entry = entries[0]
        if entry["before"] is None:
            return f"Undone: deleted {entry['path']}, which did not exist before."
        return f"Undone: {entry['path']} is back to how it was before."
