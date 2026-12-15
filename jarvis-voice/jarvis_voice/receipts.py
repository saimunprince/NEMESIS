"""Turn receipts (plan F9): a request sent again with the same turn id runs once.

The app may send an optional `turn_id` with a request that starts work (POST /work/task,
POST /beta/turn). The first request with that id claims it; when it finishes, its answer is kept.
A repeat of the id (a retry after a lost answer, or after the engine restarted) gets the first
answer back with `repeat: true`, and nothing runs again. A request without an id behaves as before.

Kept on disk (SQLite, in the agent's home), so a repeat across an engine restart is caught too.
A claim whose request failed is released, so a retry can run. Receipts older than a week, and
beyond the newest few thousand, are dropped. When the database cannot be opened, nothing is
remembered and every request runs (the old behaviour), and that is logged once.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
from typing import Any

from loguru import logger

FILE = "receipts.sqlite"
TURN_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
KEEP_SECONDS = 7 * 24 * 3600
KEEP_ROWS = 5000
PENDING_SECONDS = 15 * 60  # a claim older than this without an answer is treated as lost

_lock = threading.Lock()
_db: sqlite3.Connection | None = None
_db_path = ""
_warned = False


def valid_id(value: Any) -> str:
    """The turn id, or "" when absent or malformed (then the request runs as before)."""
    text = value if isinstance(value, str) else ""
    return text if TURN_ID.fullmatch(text) else ""


def _path() -> str:
    home = os.environ.get("JARVIS_VOICE_AGENT_HOME", "").strip()
    return os.path.join(home, FILE) if home else ""


def _connect() -> sqlite3.Connection | None:
    global _db, _db_path, _warned
    path = _path()
    if _db is not None and path == _db_path:
        return _db
    if _db is not None:
        _db.close()
        _db = None
    if not path:
        return None
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        db = sqlite3.connect(path, check_same_thread=False, timeout=2)
        db.execute(
            "CREATE TABLE IF NOT EXISTS receipts (kind TEXT NOT NULL, id TEXT NOT NULL, created REAL NOT NULL, "
            "done INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL DEFAULT '', PRIMARY KEY (kind, id))"
        )
        db.commit()
    except (OSError, sqlite3.Error) as error:
        if not _warned:
            _warned = True
            logger.warning(f"Receipts: could not open the receipts database ({error}); repeated turns are not caught")
        return None
    _db, _db_path = db, path
    _prune(db)
    return db


def _prune(db: sqlite3.Connection) -> None:
    try:
        db.execute("DELETE FROM receipts WHERE created < ?", (time.time() - KEEP_SECONDS,))
        db.execute(
            "DELETE FROM receipts WHERE rowid NOT IN (SELECT rowid FROM receipts ORDER BY created DESC LIMIT ?)",
            (KEEP_ROWS,),
        )
        db.commit()
    except sqlite3.Error:
        pass


def claim(kind: str, turn_id: str) -> dict[str, Any] | None:
    """None = first time: run it (then `finish` or `release`). A dict = a repeat: answer with it, run nothing."""
    if not turn_id:
        return None
    with _lock:
        db = _connect()
        if db is None:
            return None
        try:
            row = db.execute("SELECT created, done, result FROM receipts WHERE kind = ? AND id = ?", (kind, turn_id)).fetchone()
            now = time.time()
            if row is None or (not row[1] and now - row[0] > PENDING_SECONDS):
                db.execute(
                    "INSERT OR REPLACE INTO receipts (kind, id, created, done, result) VALUES (?, ?, ?, 0, '')",
                    (kind, turn_id, now),
                )
                db.commit()
                return None
        except sqlite3.Error as error:
            logger.warning(f"Receipts: lookup failed ({error}); the request runs")
            return None
    if not row[1]:
        logger.info(f"Receipts: {kind} {turn_id} is already running — not started again")
        return {"ok": True, "repeat": True, "pending": True}
    logger.info(f"Receipts: {kind} {turn_id} was already done — the first answer is returned")
    try:
        first = json.loads(row[2]) if row[2] else {}
    except ValueError:
        first = {}
    return {**(first if isinstance(first, dict) else {}), "repeat": True}


def finish(kind: str, turn_id: str, result: dict[str, Any]) -> None:
    """Keep the answer of a claimed request, for a repeat of its id."""
    if not turn_id:
        return
    with _lock:
        db = _connect()
        if db is None:
            return
        try:
            db.execute(
                "UPDATE receipts SET done = 1, result = ? WHERE kind = ? AND id = ?",
                (json.dumps(result, ensure_ascii=False, default=str)[:20_000], kind, turn_id),
            )
            db.commit()
        except sqlite3.Error as error:
            logger.warning(f"Receipts: could not keep the answer ({error})")


def release(kind: str, turn_id: str) -> None:
    """A claimed request failed: forget the claim, so a retry with the same id can run."""
    if not turn_id:
        return
    with _lock:
        db = _connect()
        if db is None:
            return
        try:
            db.execute("DELETE FROM receipts WHERE kind = ? AND id = ? AND done = 0", (kind, turn_id))
            db.commit()
        except sqlite3.Error:
            pass


def close() -> None:
    """Close the database (tests; the engine's shutdown)."""
    global _db, _db_path
    with _lock:
        if _db is not None:
            _db.close()
        _db, _db_path = None, ""
