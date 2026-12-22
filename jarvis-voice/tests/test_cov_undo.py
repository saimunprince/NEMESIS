"""undo.py: what is kept for undo, what is never copied, and that a forged or damaged record is never used.

Every file lives under a temporary directory. Shell commands are only PARSED (parse_powershell /
snapshot); the "tool" that changes a file is a plain Python write in the test.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import tempfile
import unittest
from unittest import mock

from jarvis_voice import undo
from jarvis_voice.undo import ShellChange, UndoStore, parse_powershell

NOTHING = "There is no recent file change to undo."
NONE_SAVED = "No recent file changes are saved for undo."


def write(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def read(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


class Case(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = os.path.realpath(tmp.name)
        self.work = os.path.join(self.base, "work")
        self.memory = os.path.join(self.base, "memory")
        self.root = os.path.join(self.base, "store")
        os.makedirs(self.work)
        os.makedirs(self.memory)
        self.store = UndoStore(self.root, self.memory)

    def p(self, *parts: str) -> str:
        return os.path.join(self.work, *parts)

    def change(self, path: str, new: str, tool_id: str = "t1", tool: str = "Write") -> int | None:
        rid = self.store.snapshot(tool, {"file_path": path}, tool_id)
        write(path, new)
        self.store.finish(tool_id)
        return rid

    def record(self, rid: int) -> str:
        return os.path.join(self.root, str(rid))

    def meta(self, rid: int) -> dict:
        with open(os.path.join(self.record(rid), "meta.json"), encoding="utf-8") as handle:
            return json.load(handle)

    def put_meta(self, rid: int, meta, *, sign: bool) -> None:
        """Write a record's meta.json the way something other than UndoStore would."""
        data = meta if isinstance(meta, bytes) else json.dumps(meta).encode("utf-8")
        os.makedirs(self.record(rid), exist_ok=True)
        with open(os.path.join(self.record(rid), "meta.json"), "wb") as handle:
            handle.write(data)
        if sign:
            with open(os.path.join(self.record(rid), undo.SIG_FILE), "w", encoding="ascii") as handle:
                handle.write(undo._sign(data))


class ForgedRecords(Case):
    """Security review E-11: the store sits where the brain's own Write tool can reach it."""

    def forged(self, victim: str, loot: str) -> dict:
        return {
            "id": 1, "time": 0, "tool": "Write", "kind": "write", "summary": "edited x", "tool_id": "x", "status": "done", "note": "",
            "entries": [{"path": victim, "before": "0" * 64, "blob": loot, "after": None}],
        }

    def test_a_record_with_no_signature_is_ignored_and_removed(self):
        secret = os.path.join(self.base, "secret.key")
        write(secret, "private")
        victim = self.p("readable.txt")
        self.put_meta(1, self.forged(victim, secret), sign=False)
        self.assertEqual(self.store.list_recent(), NONE_SAVED)
        self.assertEqual(self.store.undo(force=True), NOTHING)
        self.assertFalse(os.path.exists(victim))        # nothing was copied anywhere
        self.assertFalse(os.path.isdir(self.record(1)))  # and the forgery is gone

    def test_a_made_up_signature_is_ignored(self):
        victim = self.p("readable.txt")
        self.put_meta(1, self.forged(victim, "blob0"), sign=False)
        for signature in ("0" * 64, "", "not hex", "é"):
            with self.subTest(signature=signature):
                os.makedirs(self.record(1), exist_ok=True)
                self.put_meta(1, self.forged(victim, "blob0"), sign=False)
                with open(os.path.join(self.record(1), undo.SIG_FILE), "w", encoding="utf-8") as handle:
                    handle.write(signature)
                self.assertEqual(self.store.undo(force=True), NOTHING)
                self.assertFalse(os.path.exists(victim))

    def test_a_real_record_edited_afterwards_is_ignored(self):
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        other = self.p("other.txt")
        write(other, "keep me")
        meta = self.meta(rid)
        meta["entries"][0]["path"] = other  # point the undo at another file, keep the old signature
        with open(os.path.join(self.record(rid), "meta.json"), "w", encoding="utf-8") as handle:
            json.dump(meta, handle, indent=1)
        self.assertEqual(self.store.undo(force=True), NOTHING)
        self.assertEqual(read(other), "keep me")
        self.assertEqual(read(path), "new")

    def test_records_of_an_earlier_engine_process_are_ignored(self):
        path = self.p("a.txt")
        write(path, "old")
        self.change(path, "new")
        self.assertIn("1.", self.store.list_recent())
        with mock.patch.object(undo, "_SIGN_KEY", secrets.token_bytes(32)):  # a restart: a new key in memory
            self.assertEqual(UndoStore(self.root, self.memory).undo(), NOTHING)
        self.assertEqual(read(path), "new")

    def test_a_swapped_saved_copy_is_refused(self):
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        with open(os.path.join(self.record(rid), "blob0"), "w", encoding="utf-8") as handle:
            handle.write("something else entirely")
        result = self.store.undo()
        self.assertTrue(result.startswith("Not undone: "))
        self.assertIn("the saved copy was changed after it was made", result)
        self.assertEqual(read(path), "new")
        self.assertFalse(os.path.exists(path + ".jarvis-undo.tmp"))  # no half-written copy is left behind

    def test_a_missing_saved_copy_is_refused(self):
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        os.remove(os.path.join(self.record(rid), "blob0"))
        result = self.store.undo()
        self.assertIn("the saved copy is not in the undo store", result)
        self.assertEqual(read(path), "new")

    def test_a_saved_copy_replaced_by_a_link_is_refused(self):
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        loot = os.path.join(self.base, "loot.txt")
        write(loot, "old")  # same content, so only the link itself gives it away
        blob = os.path.join(self.record(rid), "blob0")
        os.remove(blob)
        try:
            os.symlink(loot, blob)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"cannot make a symbolic link here: {error}")
        # A link that leaves the record's folder fails the record check when it is loaded, so the
        # whole record is ignored; a link the loader let through is refused when it is put back.
        # Either way nothing is restored through the link.
        result = self.store.undo()
        self.assertTrue(result == NOTHING or "the saved copy is not in the undo store" in result, result)
        self.assertEqual(read(path), "new")
        self.assertEqual(read(loot), "old")

    def test_a_record_folder_that_is_a_link_is_ignored(self):
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        moved = os.path.join(self.base, "elsewhere")
        shutil.move(self.record(rid), moved)
        try:
            os.symlink(moved, self.record(rid), target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"cannot make a symbolic link here: {error}")
        self.assertEqual(self.store.undo(force=True), NOTHING)
        self.assertEqual(read(path), "new")


class SignedButMalformedRecords(Case):
    """Defence in depth: even a correctly signed record must have the shape UndoStore itself writes."""

    def setUp(self) -> None:
        super().setUp()
        self.path = self.p("a.txt")
        write(self.path, "old")
        self.rid = self.change(self.path, "new")
        self.good = self.meta(self.rid)

    def assert_unused(self) -> None:
        self.assertEqual(self.store.list_recent(), NONE_SAVED)
        self.assertEqual(self.store.undo(force=True), NOTHING)
        self.assertEqual(read(self.path), "new")

    def test_the_untouched_record_is_valid(self):
        self.put_meta(self.rid, self.good, sign=True)  # the helper itself writes a record the store accepts
        self.assertIn("back to how it was before", self.store.undo())
        self.assertEqual(read(self.path), "old")

    def test_bad_shapes(self):
        entry = self.good["entries"][0]
        outside = os.path.join(self.base, "outside.bin")
        cases = {
            "another record's id": {"id": self.rid + 5},
            "an id that is text": {"id": str(self.rid)},
            "unknown kind": {"kind": "exec"},
            "no kind": {"kind": None},
            "entries is not a list": {"entries": {"0": entry}},
            "no entries": {"entries": []},
            "too many entries for a write": {"entries": [entry, dict(entry)]},
            "an entry that is not a record": {"entries": ["blob0"]},
            "a relative path": {"entries": [{**entry, "path": os.path.join("work", "a.txt")}]},
            "an empty path": {"entries": [{**entry, "path": ""}]},
            "a path that is not text": {"entries": [{**entry, "path": 7}]},
            "a path with a NUL": {"entries": [{**entry, "path": self.path + "\x00.txt"}]},
            "a path with .. in it": {"entries": [{**entry, "path": os.path.join(self.work, "sub", "..", "a.txt")}]},
            "a hash that is no hash": {"entries": [{**entry, "before": "abc"}]},
            "an upper-case hash": {"entries": [{**entry, "before": entry["before"].upper()}]},
            "an after-state that is no hash": {"entries": [{**entry, "after": 12}]},
            "a blob outside the record (absolute)": {"entries": [{**entry, "blob": outside}]},
            "a blob outside the record (..)": {"entries": [{**entry, "blob": os.path.join("..", "..", "outside.bin")}]},
            "a blob with another name": {"entries": [{**entry, "blob": "meta.json"}]},
            "a blob name that is not text": {"entries": [{**entry, "blob": 0}]},
            "a blob for a file that did not exist": {"entries": [{**entry, "before": None}]},
            "a blob for a folder": {"entries": [{**entry, "before": "dir"}]},
        }
        for label, change in cases.items():
            with self.subTest(label):
                self.put_meta(self.rid, {**self.good, **change}, sign=True)
                self.assert_unused()

    def test_signed_bytes_that_are_not_a_record(self):
        for data in (b"not json at all", b"[1, 2, 3]", b"null", b"\xff\xfe"):
            with self.subTest(data=data):
                self.put_meta(self.rid, data, sign=True)
                self.assert_unused()


class WhatIsNeverCopied(Case):
    def assert_no_record(self, tool: str, tool_input: dict) -> None:
        self.assertIsNone(self.store.snapshot(tool, tool_input, "t1"))
        self.assertEqual(self.store.list_recent(), NONE_SAVED)
        leftovers = [name for name in os.listdir(self.root)] if os.path.isdir(self.root) else []
        self.assertEqual(leftovers, [])

    def test_secret_files(self):
        for name in (".env", ".env.local", "id_rsa", "server.pem", "credentials.json", "vault.kdbx"):
            path = self.p(name)
            write(path, "secret")
            with self.subTest(name=name):
                self.assert_no_record("Write", {"file_path": path})
                self.assert_no_record("Edit", {"file_path": path})
                self.assert_no_record("PowerShell", {"command": f"Remove-Item '{path}'"})

    def test_face_prints(self):
        path = os.path.join(self.base, "Jarvis AI", "Faces", "a.json")
        write(path, "{}")
        self.assert_no_record("Write", {"file_path": path})

    def test_the_memory_folder_and_the_store_itself(self):
        note = os.path.join(self.memory, "note.md")
        write(note, "x")
        self.assert_no_record("Write", {"file_path": note})
        self.assert_no_record("Write", {"file_path": self.memory})
        self.assert_no_record("Write", {"file_path": os.path.join(self.root, "1", "meta.json")})
        self.assert_no_record("Write", {"file_path": self.root})

    def test_moving_a_file_onto_a_secret_file_keeps_no_copy(self):
        source = self.p("a.txt")
        secret = self.p(".env")
        write(source, "x")
        write(secret, "secret")
        self.assert_no_record("PowerShell", {"command": f"Move-Item '{source}' '{secret}' -Force"})

    def test_calls_with_nothing_to_keep(self):
        for tool, tool_input in (
            ("Write", {}), ("Write", {"file_path": ""}), ("Write", {"file_path": os.path.join("relative", "a.txt")}),
            ("Read", {"file_path": self.p("a.txt")}), ("mcp__jarvis__open_app", {"file_path": self.p("a.txt")}),
            ("PowerShell", {}), ("PowerShell", {"command": ""}), ("PowerShell", {"command": "Get-Date"}), ("Bash", {"command": "ls"}),
        ):
            with self.subTest(tool=tool, tool_input=tool_input):
                self.assert_no_record(tool, tool_input)
        self.assertIsNone(self.store.snapshot("Write", None))

    def test_a_folder_where_the_file_should_be(self):
        folder = self.p("sub")
        os.makedirs(folder)
        self.assert_no_record("Write", {"file_path": folder})

    def test_a_notebook_is_a_file_change_too(self):
        path = self.p("n.ipynb")
        write(path, "old")
        rid = self.store.snapshot("NotebookEdit", {"notebook_path": path}, "t1")
        write(path, "new")
        self.store.finish("t1")
        self.assertEqual(self.meta(rid)["summary"], f"edited {path}")
        self.store.undo()
        self.assertEqual(read(path), "old")


class Lifecycle(Case):
    def test_a_fresh_store_has_nothing(self):
        self.assertEqual(self.store.list_recent(), NONE_SAVED)
        self.assertEqual(self.store.undo(), NOTHING)
        self.assertFalse(os.path.exists(self.root))  # looking does not create the folder

    def test_a_call_that_changed_nothing_leaves_no_record(self):
        path = self.p("a.txt")
        write(path, "same")
        self.change(path, "same")
        self.assertEqual(self.store.list_recent(), NONE_SAVED)

    def test_a_failed_call_drops_its_record_and_only_its_own(self):
        a, b = self.p("a.txt"), self.p("b.txt")
        write(a, "a1")
        write(b, "b1")
        self.change(a, "a2", "t1")
        self.store.snapshot("Write", {"file_path": b}, "t2")
        self.store.finish("t2", ok=False)
        listing = self.store.list_recent()
        self.assertIn(a, listing)
        self.assertNotIn(b, listing)

    def test_finish_for_an_unknown_or_empty_call_changes_nothing(self):
        path = self.p("a.txt")
        write(path, "old")
        self.change(path, "new", "t1")
        before = self.meta(1)
        self.store.finish("")
        self.store.finish("no-such-call")
        self.store.finish("t1")  # already settled
        self.assertEqual(self.meta(1), before)

    def test_the_summary_says_what_happened(self):
        path = self.p("a.txt")
        write(path, "old")
        self.change(path, "new", "t1", tool="Write")
        self.change(path, "newer", "t2", tool="Edit")
        lines = self.store.list_recent().splitlines()
        self.assertEqual(lines[0], "Recent file changes, newest first:")
        self.assertTrue(lines[1].startswith("1. ") and lines[1].endswith(f"edited {path}"))
        self.assertTrue(lines[2].startswith("2. ") and lines[2].endswith(f"created or rewrote {path}"))

    def test_undo_count_is_clamped(self):
        path = self.p("a.txt")
        write(path, "v0")
        store = UndoStore(self.root, self.memory, max_changes=3)
        for index in range(1, 6):
            store.snapshot("Write", {"file_path": path}, f"t{index}")
            write(path, f"v{index}")
            store.finish(f"t{index}")
            store.end_turn()   # plan I8: each change is its own request (one request is kept whole)
        self.assertEqual(len(store.list_recent().splitlines()), 1 + 3)  # only the last three are kept
        store.undo(count=0)       # at least one
        self.assertEqual(read(path), "v4")
        store.undo(count=None)    # no count = one
        self.assertEqual(read(path), "v3")
        store.undo(count=99)      # never more than the store keeps
        self.assertEqual(read(path), "v2")
        self.assertEqual(store.undo(), NOTHING)

    def test_undo_stops_at_the_first_change_it_cannot_undo(self):
        a, b = self.p("a.txt"), self.p("b.txt")
        write(a, "a1")
        write(b, "b1")
        self.change(a, "a2", "t1")
        self.change(b, "b2", "t2")
        write(b, "b3 typed by the user")
        result = self.store.undo(count=2)
        self.assertTrue(result.startswith(f"Not undone: {b} was changed after that change"))
        self.assertIn("force=true", result)
        self.assertEqual(read(a), "a2")  # the older change was not touched either
        forced = self.store.undo(count=2, force=True).splitlines()
        self.assertEqual(len(forced), 2)
        self.assertEqual((read(a), read(b)), ("a1", "b1"))

    def test_a_file_that_became_protected_is_not_restored(self):
        path = self.p("a.txt")
        write(path, "old")
        self.change(path, "new")
        # The same store, now told that this folder is the memory folder.
        later = UndoStore(self.root, self.work)
        self.assertEqual(later.undo(force=True), f"Not undone: {path} is a protected file.")
        self.assertEqual(read(path), "new")

    def test_over_the_size_limit_nothing_is_kept_and_it_says_so(self):
        store = UndoStore(self.root, self.memory, file_cap=10)
        path = self.p("big.txt")
        write(path, "x" * 50)
        rid = store.snapshot("Write", {"file_path": path}, "t1")
        write(path, "y")
        store.finish("t1")
        self.assertEqual([name for name in os.listdir(self.record(rid)) if name.startswith("blob")], [])
        self.assertIn("(cannot be undone: ", store.list_recent())
        self.assertIn("over the 0.0 MB limit", store.list_recent())
        result = store.undo()
        self.assertTrue(result.startswith(f"Could not undo: created or rewrote {path}"))
        self.assertEqual(read(path), "y")
        self.assertEqual(store.undo(), NOTHING)

    def test_a_failed_call_over_the_limit_leaves_nothing(self):
        store = UndoStore(self.root, self.memory, file_cap=10)
        path = self.p("big.txt")
        write(path, "x" * 50)
        store.snapshot("Write", {"file_path": path}, "t1")
        store.finish("t1", ok=False)
        self.assertEqual(store.list_recent(), NONE_SAVED)

    def test_other_things_in_the_store_folder_are_left_alone(self):
        os.makedirs(os.path.join(self.root, "notes"))
        write(os.path.join(self.root, "7"), "a file, not a record")
        path = self.p("a.txt")
        write(path, "old")
        rid = self.change(path, "new")
        self.assertEqual(rid, 8)  # numbers go on after the highest one seen
        self.assertIn("back to how it was before", self.store.undo())
        self.assertEqual(read(path), "old")
        self.assertTrue(os.path.isdir(os.path.join(self.root, "notes")))

    def test_a_snapshot_that_fails_half_way_leaves_no_record(self):
        path = self.p("a.txt")
        write(path, "old")
        with mock.patch.object(undo.shutil, "copyfile", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.snapshot("Write", {"file_path": path}, "t1")
        self.assertEqual(os.listdir(self.root), [])


class ShellChanges(Case):
    def run_shell(self, command: str, action, tool_id: str = "t1", tool: str = "PowerShell"):
        rid = self.store.snapshot(tool, {"command": command}, tool_id)
        action()
        self.store.finish(tool_id)
        return rid

    def test_a_move_whose_file_is_gone_cannot_be_moved_back(self):
        source, dest = self.p("a.txt"), self.p("b.txt")
        write(source, "x")
        self.run_shell(f"Move-Item '{source}' '{dest}'", lambda: os.replace(source, dest))
        os.remove(dest)
        result = self.store.undo(force=True)
        self.assertEqual(result, f"Not undone: moved {source} to {dest} — {dest} is no longer there to move back")
        self.assertFalse(os.path.exists(source))

    def test_a_move_over_an_existing_file_restores_both(self):
        source, dest = self.p("a.txt"), self.p("b.txt")
        write(source, "from a")
        write(dest, "was b")
        self.run_shell(f"Move-Item -Path '{source}' -Destination '{dest}' -Force", lambda: os.replace(source, dest))
        self.assertEqual(
            self.store.undo(), f"Undone: moved {dest} back to {source} and restored the file it had replaced."
        )
        self.assertEqual((read(source), read(dest)), ("from a", "was b"))

    def test_a_copy_over_an_existing_file_restores_it(self):
        source, dest = self.p("a.txt"), self.p("b.txt")
        write(source, "from a")
        write(dest, "was b")
        self.run_shell(f"Copy-Item '{source}' '{dest}'", lambda: shutil.copyfile(source, dest))
        self.assertEqual(self.store.undo(), f"Undone: {dest} is back to how it was before.")
        self.assertEqual((read(source), read(dest)), ("from a", "was b"))

    def test_a_delete_through_the_bash_tool_comes_back(self):
        path = self.p("a.txt")
        write(path, "x")
        rid = self.run_shell(f"rm '{path}'", lambda: os.remove(path), tool="Bash")
        self.assertEqual(self.meta(rid)["summary"], f"deleted {path}")
        self.store.undo()
        self.assertEqual(read(path), "x")

    def test_a_restore_recreates_a_missing_folder(self):
        path = self.p("deep", "er", "a.txt")
        write(path, "x")
        self.run_shell(f"Remove-Item '{path}'", lambda: shutil.rmtree(self.p("deep")))
        self.store.undo()
        self.assertEqual(read(path), "x")


class Parsing(Case):
    def setUp(self) -> None:
        super().setUp()
        self.a = self.p("a.txt")
        self.b = self.p("b.txt")
        write(self.a, "x")
        self.sub = self.p("sub")
        os.makedirs(self.sub)

    def test_simple_single_file_changes(self):
        a, b, sub = self.a, self.b, self.sub
        for command, expected in (
            (f"Remove-Item '{a}'", ShellChange("delete", a)),
            (f'REMOVE-ITEM -LiteralPath "{a}" -Force -Confirm:$false', ShellChange("delete", a)),
            (f"del '{a}' -ErrorAction SilentlyContinue", ShellChange("delete", a)),
            (f"erase -- '{a}'", ShellChange("delete", a)),
            (f"Move-Item '{a}' '{b}'", ShellChange("move", a, b)),
            (f"mv -Destination '{b}' -Path '{a}'", ShellChange("move", a, b)),
            (f"Move-Item '{a}' '{sub}'", ShellChange("move", a, os.path.join(sub, "a.txt"))),
            (f"Move-Item '{a}' '{sub + os.sep}'", ShellChange("move", a, os.path.join(sub, "a.txt"))),
            (f"Copy-Item '{a}' '{b}' -PassThru -Verbose", ShellChange("copy", a, b)),
            (f"cp '{a}' '{self.p('new-folder') + os.sep}'", ShellChange("copy", a, os.path.join(self.p("new-folder"), "a.txt"))),
            (f"Rename-Item '{a}' 'c.txt'", ShellChange("move", a, self.p("c.txt"))),
            (f"ren -Path '{a}' -NewName c.txt", ShellChange("move", a, self.p("c.txt"))),
            (f"  Remove-Item   '{a}'  ", ShellChange("delete", a)),
            (f"Remove-Item '{os.path.join(self.work, 'sub', '..', 'a.txt')}'", ShellChange("delete", a)),
        ):
            with self.subTest(command=command):
                self.assertEqual(parse_powershell(command), expected)

    def test_anything_more_than_one_plain_statement_is_not_parsed(self):
        a, b = self.a, self.b
        for command in (
            f"Remove-Item '{a}'; Get-Date", f"Get-Item '{a}' | Remove-Item", f"Remove-Item '{a}' && echo ok", f"Remove-Item '{a}' > out.txt",
            f"Remove-Item (Get-Item '{a}')", f"& {{ Remove-Item '{a}' }}", f"Remove-Item @('{a}')", f"Remove-Item '{a}'\nGet-Date",
            f"Remove-Item `'{a}'", f"cmd /c del '{a}'", f"sudo rm '{a}'", f"Get-Content '{a}'", "", "   ", None,
        ):
            with self.subTest(command=command):
                self.assertIsNone(parse_powershell(command))

    def test_flags_that_make_it_more_than_one_file(self):
        a, b = self.a, self.b
        for command in (
            f"Remove-Item '{a}' -Recurse", f"Remove-Item '{a}' -Include *.txt", f"Remove-Item '{a}' -WhatIf", f"rm -rf '{a}'",
            f"Remove-Item -Path", f"Remove-Item -Path '{a}' -Path '{b}'", f"Move-Item '{a}' '{b}' '{b}2'", f"Remove-Item '{a}','{b}'",
            f"Remove-Item {a},{b}", f"Copy-Item '{a}' -Destination", f"Move-Item '{a}' -Destination '{b}' -Destination '{b}'",
        ):
            with self.subTest(command=command):
                self.assertIsNone(parse_powershell(command))

    def test_sources_that_cannot_be_pinned_down(self):
        a = self.a
        for command in (
            "Remove-Item a.txt", "Remove-Item .\\a.txt", f"Remove-Item '{self.p('*.txt')}'", f"Remove-Item '{self.p('a?.txt')}'",
            f"Remove-Item '{self.p('[a].txt')}'", f"Remove-Item '{self.p('missing.txt')}'", f"Remove-Item '{self.sub}'",
            "Remove-Item $path", 'Remove-Item "$dir\\a.txt"', "Remove-Item $env:COV_UNDO_NOT_SET\\a.txt", "Remove-Item ${env:COV_UNDO_NOT_SET}\\a.txt",
            "Remove-Item", "Remove-Item ''",
        ):
            with self.subTest(command=command):
                os.environ.pop("COV_UNDO_NOT_SET", None)
                self.assertIsNone(parse_powershell(command))
        # Single quotes are literal in PowerShell: '$env:X\a.txt' is not a path that exists.
        with mock.patch.dict(os.environ, {"COV_UNDO_DIR": self.work}):
            self.assertIsNone(parse_powershell("Remove-Item '$env:COV_UNDO_DIR" + os.sep + "a.txt'"))
            self.assertEqual(parse_powershell('Remove-Item "$env:COV_UNDO_DIR' + os.sep + 'a.txt"'), ShellChange("delete", a))
            # Braces are on the "not a simple command" list, so the ${env:X} spelling is never parsed.
            self.assertIsNone(parse_powershell("Remove-Item ${env:COV_UNDO_DIR}" + os.sep + "a.txt"))

    def test_destinations_that_cannot_be_pinned_down(self):
        a, b = self.a, self.b
        os.makedirs(os.path.join(self.sub, "a.txt"))  # a FOLDER named like the file, inside the destination
        for command in (
            f"Move-Item '{a}'", f"Move-Item '{a}' b.txt", f"Move-Item '{a}' '{self.p('*.txt')}'", f"Move-Item '{a}' '{b},{b}'",
            f"Move-Item '{a}' $dest", f"Move-Item '{a}' '{a}'", f"Copy-Item '{a}' '{a}'", f"Move-Item '{a}' '{self.sub}'",
            f"Copy-Item '{a}' '{os.path.join(self.work, 'sub', '..', 'a.txt')}'",
            f"Remove-Item '{a}' '{b}'", f"Remove-Item '{a}' -Destination '{b}'", f"Remove-Item '{a}' -NewName c.txt",
        ):
            with self.subTest(command=command):
                self.assertIsNone(parse_powershell(command))

    def test_new_names_that_are_not_plain_names(self):
        a = self.a
        for name in ("sub\\c.txt", "sub/c.txt", "..", ".", "c*.txt", "c?.txt", "C:c.txt", "[c].txt", "$new", "''", "a.txt"):
            with self.subTest(name=name):
                self.assertIsNone(parse_powershell(f"Rename-Item '{a}' {name}"))
        self.assertIsNone(parse_powershell(f"Rename-Item '{a}'"))


class DefaultRoot(unittest.TestCase):
    def test_where_the_store_lives(self):
        with tempfile.TemporaryDirectory() as tmp:
            override, home, appdata = (os.path.join(tmp, name) for name in ("override", "agent-home", "appdata"))
            with mock.patch.dict(os.environ, {"JARVIS_VOICE_UNDO_DIR": override, "JARVIS_VOICE_AGENT_HOME": home, "APPDATA": appdata}):
                self.assertEqual(undo.default_root(), override)
            with mock.patch.dict(os.environ, {"JARVIS_VOICE_UNDO_DIR": "  ", "JARVIS_VOICE_AGENT_HOME": home, "APPDATA": appdata}):
                self.assertEqual(undo.default_root(), os.path.join(home, "undo"))
            with mock.patch.dict(os.environ, {"JARVIS_VOICE_UNDO_DIR": "", "JARVIS_VOICE_AGENT_HOME": "", "APPDATA": appdata}):
                self.assertEqual(undo.default_root(), os.path.join(appdata, "Jarvis", "undo"))
            with mock.patch.dict(os.environ, {"JARVIS_VOICE_UNDO_DIR": "", "JARVIS_VOICE_AGENT_HOME": "", "APPDATA": ""}):
                self.assertEqual(undo.default_root(), os.path.join(os.path.expanduser("~"), "Jarvis", "undo"))


if __name__ == "__main__":
    unittest.main()
