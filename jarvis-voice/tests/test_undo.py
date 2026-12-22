"""Tests for jarvis_voice/undo.py (roadmap W5). Run from jarvis-voice/: python -m unittest discover -s tests"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import undo  # noqa: E402
from jarvis_voice.undo import UndoStore, parse_powershell  # noqa: E402


def _write(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def _read(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


class UndoTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = os.path.realpath(self._tmp.name)
        self.work = os.path.join(self.base, "work")
        self.memory = os.path.join(self.base, "memory")
        os.makedirs(self.work)
        os.makedirs(self.memory)
        self.store = UndoStore(os.path.join(self.base, "store"), self.memory)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def p(self, *parts: str) -> str:
        return os.path.join(self.work, *parts)

    def change(self, tool: str, args: dict, run, tool_id: str = "t1", ok: bool = True):
        rid = self.store.snapshot(tool, args, tool_id)
        run()
        self.store.finish(tool_id, ok)
        return rid


class WriteEditTests(UndoTestCase):
    def test_new_file_undo_deletes(self) -> None:
        path = self.p("new.txt")
        rid = self.change("Write", {"file_path": path, "content": "hi"}, lambda: _write(path, "hi"))
        self.assertIsNotNone(rid)
        result = self.store.undo()
        self.assertIn("did not exist before", result)
        self.assertFalse(os.path.exists(path))
        self.assertIn("no recent file change", self.store.undo().lower())

    def test_edit_restores_previous_content(self) -> None:
        path = self.p("a.txt")
        _write(path, "old")
        self.change("Edit", {"file_path": path, "old_string": "old", "new_string": "new"}, lambda: _write(path, "new"))
        self.assertIn("1.", self.store.list_recent())
        self.assertIn("back to how it was", self.store.undo())
        self.assertEqual(_read(path), "old")

    def test_two_changes_undo_count_two(self) -> None:
        path = self.p("a.txt")
        _write(path, "v1")
        self.change("Write", {"file_path": path}, lambda: _write(path, "v2"), "t1")
        self.change("Write", {"file_path": path}, lambda: _write(path, "v3"), "t2")
        self.store.undo(count=2)
        self.assertEqual(_read(path), "v1")

    def test_changed_since_refuses_unless_force(self) -> None:
        path = self.p("a.txt")
        _write(path, "old")
        self.change("Write", {"file_path": path}, lambda: _write(path, "new"))
        _write(path, "user typed more")
        result = self.store.undo()
        self.assertIn("Not undone", result)
        self.assertIn("force=true", result)
        self.assertEqual(_read(path), "user typed more")
        self.store.undo(force=True)
        self.assertEqual(_read(path), "old")

    def test_failed_call_leaves_no_record(self) -> None:
        path = self.p("a.txt")
        self.change("Write", {"file_path": path}, lambda: None, ok=False)
        self.assertIn("No recent", self.store.list_recent())

    def test_call_without_post_hook_is_settled_lazily(self) -> None:
        path = self.p("a.txt")
        _write(path, "old")
        self.store.snapshot("Write", {"file_path": path}, None)
        _write(path, "new")
        self.store.undo()
        self.assertEqual(_read(path), "old")

    def test_memory_dir_excluded(self) -> None:
        path = os.path.join(self.memory, "note.md")
        self.assertIsNone(self.store.snapshot("Write", {"file_path": path}, "t1"))
        self.assertIsNone(self.store.snapshot("Edit", {"file_path": os.path.join(self.memory, "MEMORY.md")}, "t2"))

    def test_secret_file_excluded(self) -> None:
        path = self.p(".env")
        _write(path, "KEY=1")
        self.assertIsNone(self.store.snapshot("Edit", {"file_path": path}, "t1"))
        self.assertIsNone(self.store.snapshot("Write", {"file_path": self.p("cert.pem")}, "t2"))

    def test_relative_path_not_snapshotted(self) -> None:
        self.assertIsNone(self.store.snapshot("Write", {"file_path": "a.txt"}, "t1"))

    def test_store_keeps_the_last_changes_of_separate_requests(self) -> None:
        # Plan I8: the cap counts changes across requests (a single request is kept whole: test_undo_turns.py).
        path = self.p("a.txt")
        _write(path, "v0")
        for i in range(1, undo.MAX_CHANGES + 3):
            self.change("Write", {"file_path": path}, lambda i=i: _write(path, f"v{i}"), f"t{i}")
            self.store.end_turn()
        self.assertGreater(undo.MAX_CHANGES, 10)
        self.assertEqual(len(self.store._ids()), undo.MAX_CHANGES)


class CapTests(UndoTestCase):
    def test_file_over_cap_is_skipped_with_note(self) -> None:
        store = UndoStore(os.path.join(self.base, "capped"), self.memory, file_cap=100)
        path = self.p("big.bin")
        with open(path, "wb") as handle:
            handle.write(b"x" * 500)
        rid = store.snapshot("Write", {"file_path": path}, "t1")
        self.assertIsNotNone(rid)
        with open(path, "wb") as handle:
            handle.write(b"y")
        store.finish("t1")
        self.assertIn("cannot be undone", store.list_recent())
        result = store.undo()
        self.assertIn("Could not undo", result)
        with open(path, "rb") as handle:
            self.assertEqual(handle.read(), b"y")

    def test_total_cap_drops_oldest(self) -> None:
        store = UndoStore(os.path.join(self.base, "capped"), self.memory, file_cap=1000, total_cap=2500)  # each record: 600-byte blob + ~400-byte meta.json
        for i in range(3):
            path = self.p(f"f{i}.bin")
            with open(path, "wb") as handle:
                handle.write(b"x" * 600)
            store.snapshot("Write", {"file_path": path}, f"t{i}")
            with open(path, "wb") as handle:
                handle.write(b"z")
            store.finish(f"t{i}")
        self.assertEqual(len(store._ids()), 2)


class ShellTests(UndoTestCase):
    def ps(self, command: str, run, tool_id: str = "t1"):
        return self.change("PowerShell", {"command": command}, run, tool_id)

    def test_move_goes_back(self) -> None:
        src, dest = self.p("a.txt"), self.p("sub", "b.txt")
        _write(src, "data")
        os.makedirs(os.path.dirname(dest))
        rid = self.ps(f"Move-Item -LiteralPath '{src}' -Destination '{dest}'", lambda: os.replace(src, dest))
        self.assertIsNotNone(rid)
        self.assertIn("moved", self.store.undo())
        self.assertEqual(_read(src), "data")
        self.assertFalse(os.path.exists(dest))

    def test_move_into_folder_and_overwrite(self) -> None:
        src, folder = self.p("a.txt"), self.p("dest")
        _write(src, "new")
        _write(os.path.join(folder, "a.txt"), "was here")
        self.ps(f'Move-Item "{src}" "{folder}" -Force', lambda: os.replace(src, os.path.join(folder, "a.txt")))
        self.store.undo()
        self.assertEqual(_read(src), "new")
        self.assertEqual(_read(os.path.join(folder, "a.txt")), "was here")

    def test_rename_goes_back(self) -> None:
        src = self.p("a.txt")
        _write(src, "data")
        self.ps(f"Rename-Item -Path '{src}' -NewName 'b.txt'", lambda: os.replace(src, self.p("b.txt")))
        self.store.undo()
        self.assertTrue(os.path.exists(src))
        self.assertFalse(os.path.exists(self.p("b.txt")))

    def test_remove_comes_back(self) -> None:
        path = self.p("a.txt")
        _write(path, "keep me")
        self.ps(f"Remove-Item -LiteralPath '{path}' -Force", lambda: os.remove(path))
        self.store.undo()
        self.assertEqual(_read(path), "keep me")

    def test_copy_undo_deletes_new_copy(self) -> None:
        import shutil

        src, dest = self.p("a.txt"), self.p("b.txt")
        _write(src, "data")
        self.ps(f"Copy-Item '{src}' '{dest}'", lambda: shutil.copyfile(src, dest))
        self.store.undo()
        self.assertTrue(os.path.exists(src))
        self.assertFalse(os.path.exists(dest))

    def test_moved_file_changed_since_refuses(self) -> None:
        src, dest = self.p("a.txt"), self.p("b.txt")
        _write(src, "data")
        self.ps(f"mv '{src}' '{dest}'", lambda: os.replace(src, dest))
        _write(dest, "edited after")
        self.assertIn("Not undone", self.store.undo())
        self.assertFalse(os.path.exists(src))


class ParseTests(UndoTestCase):
    def test_accepted_shapes(self) -> None:
        a, b = self.p("a.txt"), self.p("b.txt")
        _write(a, "x")
        os.makedirs(self.p("dir"))
        cases = {
            f"Remove-Item -LiteralPath '{a}' -Force": ("delete", a, ""),
            f'del "{a}"': ("delete", a, ""),
            f"Remove-Item '{a}' -Confirm:$false -ErrorAction Stop": ("delete", a, ""),
            f"Move-Item '{a}' '{b}'": ("move", a, b),
            f"Move-Item -Path '{a}' -Destination '{self.p('dir')}'": ("move", a, self.p("dir", "a.txt")),
            f"Rename-Item '{a}' 'c.txt'": ("move", a, self.p("c.txt")),
            f"Copy-Item -LiteralPath '{a}' -Destination '{b}' -Force": ("copy", a, b),
        }
        for command, (verb, source, dest) in cases.items():
            change = parse_powershell(command)
            self.assertIsNotNone(change, command)
            self.assertEqual((change.verb, change.source, change.dest), (verb, source, dest), command)

    def test_env_expansion(self) -> None:
        a = self.p("a.txt")
        _write(a, "x")
        os.environ["JARVIS_UNDO_TEST_DIR"] = self.work
        try:
            change = parse_powershell("Remove-Item \"$env:JARVIS_UNDO_TEST_DIR" + os.sep + "a.txt\"")
        finally:
            del os.environ["JARVIS_UNDO_TEST_DIR"]
        self.assertIsNotNone(change)
        self.assertEqual(change.source, a)

    def test_rejected_shapes(self) -> None:
        a, b = self.p("a.txt"), self.p("b.txt")
        _write(a, "x")
        _write(b, "y")
        rejected = [
            "",
            "Get-ChildItem",
            "Remove-Item a.txt",  # relative
            f"Remove-Item '{self.p('*.txt')}'",  # wildcard
            f"Remove-Item '{a}','{b}'",  # several files
            f"Remove-Item '{a}' -Recurse",
            f"Remove-Item '{self.p('missing.txt')}'",  # not there
            f"Remove-Item '{self.p('nodir')}'",
            f"Remove-Item $path",  # variable
            f"Remove-Item '{a}'; Remove-Item '{b}'",  # two statements
            f"Get-Item '{a}' | Remove-Item",  # pipe
            f"Remove-Item (Join-Path '{self.work}' 'a.txt')",
            f"Move-Item '{a}'",  # no destination
            f"Move-Item '{a}' '{a}'",  # same place
            f"Rename-Item '{a}' '..\\x.txt'",  # name with a path
            f"Copy-Item '{a}' '{b}' -WhatIf",
            f"Copy-Item '{self.work}' '{self.p('copy')}' -Recurse",
            f"Remove-Item `\n'{a}'",
        ]
        for command in rejected:
            self.assertIsNone(parse_powershell(command), command)

    def test_unparsed_shell_is_never_snapshotted(self) -> None:
        self.assertIsNone(self.store.snapshot("PowerShell", {"command": "Get-Process | Stop-Process"}, "t1"))
        self.assertIsNone(self.store.snapshot("Bash", {"command": "rm -rf /tmp/x"}, "t2"))


class RootTests(unittest.TestCase):
    def test_default_root_prefers_agent_home(self) -> None:
        saved = {key: os.environ.get(key) for key in ("JARVIS_VOICE_UNDO_DIR", "JARVIS_VOICE_AGENT_HOME")}
        try:
            os.environ.pop("JARVIS_VOICE_UNDO_DIR", None)
            os.environ["JARVIS_VOICE_AGENT_HOME"] = os.path.join("X:", os.sep, "ud", "voice-beta-agent")
            self.assertEqual(undo.default_root(), os.path.join("X:", os.sep, "ud", "voice-beta-agent", "undo"))
            os.environ.pop("JARVIS_VOICE_AGENT_HOME")
            self.assertTrue(undo.default_root().endswith(os.path.join("Jarvis", "undo")))
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value


if __name__ == "__main__":
    unittest.main()
