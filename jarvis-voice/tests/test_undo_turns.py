"""Intelligence plan I8, undo.py: one request is one undo group, more than 10 changes are kept
(with caps), and the history survives an engine restart without the signing key being written.

Every file lives under a temporary directory; the "tool" that changes a file is a plain Python write.
"""

from __future__ import annotations

import os
import secrets
import tempfile
import unittest
from unittest import mock

from jarvis_voice import undo
from jarvis_voice.undo import UndoStore

NOTHING = "There is no recent file change to undo."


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
        self.calls = 0

    def p(self, name: str) -> str:
        return os.path.join(self.work, name)

    def change(self, path: str, new: str, store: UndoStore | None = None) -> None:
        store = store or self.store
        self.calls += 1
        tool_id = f"t{self.calls}"
        store.snapshot("Write", {"file_path": path}, tool_id)
        write(path, new)
        store.finish(tool_id)

    def request(self, files: dict[str, str], store: UndoStore | None = None) -> None:
        """One request (turn): several files changed, then the turn ends."""
        for name, text in files.items():
            self.change(self.p(name), text, store)
        (store or self.store).end_turn()


class Turns(Case):
    def test_undo_turn_puts_back_everything_the_last_request_changed(self) -> None:
        for name in ("a.txt", "b.txt", "c.txt"):
            write(self.p(name), "old")
        self.request({"a.txt": "first request"})
        self.request({"b.txt": "second", "c.txt": "second", "new.txt": "second"})
        result = self.store.undo_turn()
        self.assertEqual(len(result.splitlines()), 3)
        self.assertEqual(read(self.p("b.txt")), "old")
        self.assertEqual(read(self.p("c.txt")), "old")
        self.assertFalse(os.path.exists(self.p("new.txt")))
        self.assertEqual(read(self.p("a.txt")), "first request", "the request before it is untouched")
        self.store.undo_turn()
        self.assertEqual(read(self.p("a.txt")), "old")
        self.assertEqual(self.store.undo_turn(), NOTHING)

    def test_a_request_still_running_is_one_group_too(self) -> None:
        write(self.p("a.txt"), "old")
        self.change(self.p("a.txt"), "v1")
        self.change(self.p("b.txt"), "v1")   # no end_turn yet
        self.store.undo_turn()
        self.assertEqual(read(self.p("a.txt")), "old")
        self.assertFalse(os.path.exists(self.p("b.txt")))

    def test_plain_undo_still_takes_one_change_at_a_time(self) -> None:
        write(self.p("a.txt"), "old")
        self.request({"a.txt": "v1", "b.txt": "v1"})
        self.store.undo()
        self.assertFalse(os.path.exists(self.p("b.txt")))
        self.assertEqual(read(self.p("a.txt")), "v1")

    def test_undo_turn_stops_at_a_file_changed_since_and_says_what_is_left(self) -> None:
        for name in ("a.txt", "b.txt", "c.txt"):
            write(self.p(name), "old")
        self.request({"a.txt": "new", "b.txt": "new", "c.txt": "new"})
        write(self.p("b.txt"), "typed by the user afterwards")
        result = self.store.undo_turn()
        self.assertEqual(read(self.p("c.txt")), "old")                      # the newest was undone
        self.assertEqual(read(self.p("b.txt")), "typed by the user afterwards")
        self.assertEqual(read(self.p("a.txt")), "new")                      # not reached
        self.assertIn("Not undone:", result)
        self.assertIn("1 earlier change of that request was left as it is.", result)
        forced = self.store.undo_turn(force=True)
        self.assertEqual(read(self.p("b.txt")), "old")
        self.assertEqual(read(self.p("a.txt")), "old")
        self.assertNotIn("left as", forced)

    def test_the_list_says_which_changes_belong_together(self) -> None:
        self.request({"a.txt": "1"})
        self.request({"b.txt": "2", "c.txt": "2"})
        listed = self.store.list_recent()
        self.assertIn("Changes 1 to 2 were made for the same request", listed)
        single = UndoStore(os.path.join(self.base, "other"), self.memory)
        self.request({"d.txt": "1"}, single)
        self.assertNotIn("same request", single.list_recent())

    def test_records_made_before_this_change_have_no_group_and_still_undo_one_by_one(self) -> None:
        write(self.p("a.txt"), "old")
        self.change(self.p("a.txt"), "v1")
        self.change(self.p("a.txt"), "v2")
        for rid in self.store._ids():           # as an older build wrote them: no `turn`
            meta = self.store._load(rid)
            meta.pop("turn")
            self.store._save(meta)
        self.store.undo_turn()
        self.assertEqual(read(self.p("a.txt")), "v1")


class Caps(Case):
    def test_more_than_ten_changes_are_kept(self) -> None:
        self.assertGreater(undo.MAX_CHANGES, 10)
        write(self.p("a.txt"), "v0")
        for index in range(1, 26):
            self.request({"a.txt": f"v{index}"})
        self.assertEqual(len(self.store._ids()), 25)
        self.store.undo(count=25)
        self.assertEqual(read(self.p("a.txt")), "v0")

    def test_old_changes_go_a_whole_request_at_a_time(self) -> None:
        store = UndoStore(self.root, self.memory, max_changes=4)
        self.request({"a1.txt": "x", "a2.txt": "x", "a3.txt": "x"}, store)
        self.request({"b1.txt": "x", "b2.txt": "x"}, store)   # 5 > 4, but without request A only 2 would be left
        self.assertEqual(len(store._ids()), 5)
        self.request({"c1.txt": "x", "c2.txt": "x"}, store)   # 7 > 4: request A goes whole, not one of its three
        summaries = store.list_recent()
        self.assertEqual(len(store._ids()), 4)
        self.assertIn("b1.txt", summaries)
        self.assertNotIn("a3.txt", summaries)

    def test_a_large_request_survives_a_small_one_after_it(self) -> None:
        # Review of I8: "refactor 50 files", one more small edit, then "undo the refactor" must still work.
        names = [f"r{n}.txt" for n in range(50)]
        for name in names:
            write(self.p(name), "old")
        self.request({name: "refactored" for name in names})
        self.assertEqual(len(self.store._ids()), 50)
        write(self.p("small.txt"), "old")
        self.request({"small.txt": "edited"})
        self.assertEqual(len(self.store._ids()), 51, "dropping the big request would leave 1 change, fewer than the 50 promised")
        self.store.undo_turn()                               # the small edit
        self.assertEqual(read(self.p("small.txt")), "old")
        self.assertEqual(len(self.store.undo_turn().splitlines()), 50)   # the whole refactor
        self.assertTrue(all(read(self.p(name)) == "old" for name in names))

    def test_the_store_never_keeps_fewer_than_the_count_while_more_were_made(self) -> None:
        store = UndoStore(os.path.join(self.base, "few"), self.memory, max_changes=10)
        self.request({f"a{n}.txt": "x" for n in range(9)}, store)          # 9
        self.request({f"b{n}.txt": "x" for n in range(6)}, store)          # 15: dropping the 9 would leave 6
        self.assertEqual(len(store._ids()), 15)
        self.request({f"c{n}.txt": "x" for n in range(4)}, store)          # 19: dropping the 9 leaves 10
        self.assertEqual(len(store._ids()), 10)
        self.request({"d.txt": "x"}, store)                                # 11: dropping the 6 would leave 5
        self.assertEqual(len(store._ids()), 11)
        for n in range(20):                                                # never below 10, never far above
            self.request({f"e{n}.txt": "x"}, store)
            self.assertGreaterEqual(len(store._ids()), 10)
            self.assertLess(len(store._ids()), 10 + 6)

    def test_the_size_cap_still_drops_a_large_request(self) -> None:
        store = UndoStore(os.path.join(self.base, "bytes"), self.memory, max_changes=10, total_cap=4000)
        for n in range(8):
            write(self.p(f"big{n}.txt"), "o" * 600)
        self.request({f"big{n}.txt": "new" for n in range(8)}, store)      # 4800 bytes kept: over the cap already
        write(self.p("after.txt"), "o" * 600)
        self.request({"after.txt": "new"}, store)
        self.assertLessEqual(sum(store._size(rid) for rid in store._ids()), 4000 + 600)
        self.assertLess(len(store._ids()), 9, "the bytes cap wins over keeping the count")

    def test_one_request_is_kept_whole_beyond_the_count(self) -> None:
        store = UndoStore(self.root, self.memory, max_changes=3, turn_cap=8)
        names = {f"f{index}.txt": "x" for index in range(6)}
        self.request(names, store)
        self.assertEqual(len(store._ids()), 6)
        result = store.undo_turn()
        self.assertEqual(len(result.splitlines()), 6)
        self.assertNotIn("over the limit", result)
        for name in names:
            self.assertFalse(os.path.exists(self.p(name)))

    def test_one_request_over_its_own_cap_loses_the_oldest_and_undo_says_so(self) -> None:
        store = UndoStore(self.root, self.memory, max_changes=3, turn_cap=4)
        names = [f"f{index}.txt" for index in range(7)]
        self.request({name: "x" for name in names}, store)
        self.assertEqual(len(store._ids()), 4)
        result = store.undo_turn()
        self.assertIn("That request made 3 earlier changes that were over the limit of what is kept", result)
        self.assertEqual([os.path.exists(self.p(name)) for name in names], [True] * 3 + [False] * 4)

    def test_the_size_cap_still_holds_inside_one_request(self) -> None:
        store = UndoStore(self.root, self.memory, total_cap=250)
        for name in ("a.bin", "b.bin", "c.bin"):
            write(self.p(name), "y" * 100)
        self.request({"a.bin": "1", "b.bin": "2", "c.bin": "3"}, store)   # three 100-byte copies: over 250
        sizes = sum(store._size(rid) for rid in store._ids())
        self.assertLessEqual(sizes - sum(os.path.getsize(os.path.join(self.root, str(rid), name))
                                         for rid in store._ids() for name in ("meta.json", undo.SIG_FILE)), 250)
        self.assertIn("over the limit of what is kept", store.undo_turn())


class Key(Case):
    """The signing key: from the app (kept in its key store), never written by the engine."""

    def test_the_apps_key_is_taken_out_of_the_environment(self) -> None:
        given = secrets.token_hex(32)
        with mock.patch.dict(os.environ, {undo.KEY_ENV: given}):
            key, kept = undo._take_key()
            self.assertEqual(key, bytes.fromhex(given))
            self.assertTrue(kept)
            self.assertNotIn(undo.KEY_ENV, os.environ, "a brain command must not inherit it")

    def test_no_key_or_a_malformed_one_is_a_random_key_for_this_run(self) -> None:
        for given in (None, "", "short", "z" * 64, secrets.token_hex(31)):
            env = {} if given is None else {undo.KEY_ENV: given}
            with mock.patch.dict(os.environ, env):
                os.environ.pop(undo.KEY_ENV, None) if given is None else None
                key, kept = undo._take_key()
                self.assertEqual(len(key), 32)
                self.assertFalse(kept)
                self.assertNotIn(undo.KEY_ENV, os.environ)
        self.assertNotEqual(undo._take_key()[0], undo._take_key()[0])

    def test_with_the_same_key_the_history_survives_a_restart(self) -> None:
        key = secrets.token_bytes(32)
        write(self.p("a.txt"), "old")
        with mock.patch.object(undo, "_SIGN_KEY", key):
            self.request({"a.txt": "new", "b.txt": "new"})
        # The engine stops. A new process: a new UndoStore object, the same key from the app.
        with mock.patch.object(undo, "_SIGN_KEY", key):
            again = UndoStore(self.root, self.memory)
            self.assertIn("a.txt", again.list_recent())
            again.undo_turn()
        self.assertEqual(read(self.p("a.txt")), "old")
        self.assertFalse(os.path.exists(self.p("b.txt")))

    def test_with_another_key_the_old_history_is_ignored(self) -> None:
        write(self.p("a.txt"), "old")
        with mock.patch.object(undo, "_SIGN_KEY", secrets.token_bytes(32)):
            self.request({"a.txt": "new"})
        with mock.patch.object(undo, "_SIGN_KEY", secrets.token_bytes(32)):
            self.assertEqual(UndoStore(self.root, self.memory).undo_turn(), NOTHING)
        self.assertEqual(read(self.p("a.txt")), "new")

    def test_the_key_is_never_written_into_the_store(self) -> None:
        key = secrets.token_bytes(32)
        with mock.patch.object(undo, "_SIGN_KEY", key):
            self.request({"a.txt": "new", "b.txt": "new"})
        for folder, _dirs, files in os.walk(self.base):
            for name in files:
                with open(os.path.join(folder, name), "rb") as handle:
                    data = handle.read()
                self.assertNotIn(key, data, name)
                self.assertNotIn(key.hex().encode(), data, name)

    def test_the_apps_key_file_is_a_secret_in_any_profile_folder(self) -> None:
        # Review of I8: in a development profile the folder itself is not denied, so the file name must be.
        from jarvis_voice import safety

        for path in (r"D:\profiles\axe\undo_key.json", os.path.join(self.base, "undo_key.json")):
            for tool, args in (("Read", {"file_path": path}), ("Write", {"file_path": path, "content": "{}"}),
                               ("PowerShell", {"command": f"Get-Content '{path}'"}),
                               ("PowerShell", {"command": f"Copy-Item '{path}' C:\\work\\x.json"})):
                self.assertEqual(safety.review_tool(tool, args, memory_dir="", cwd="").action, "deny", f"{tool} {path}")
        self.assertEqual(safety.review_tool("Read", {"file_path": r"C:\work\undo_keys.json"}, memory_dir="", cwd="").action, "allow")

    def test_a_forged_group_is_still_refused(self) -> None:
        """A record the brain writes itself, claiming to belong to the last request, is not used."""
        import json

        write(self.p("a.txt"), "old")
        self.request({"a.txt": "new"})
        real = self.store._load(self.store._ids()[-1])
        victim = self.p("victim.txt")
        write(victim, "keep me")
        forged = os.path.join(self.root, "99")
        os.makedirs(forged)
        meta = {"id": 99, "time": 1.0, "tool": "Write", "kind": "write", "summary": "x", "tool_id": "", "status": "done", "note": "",
                "turn": real["turn"], "entries": [{"path": victim, "before": None, "blob": None, "after": undo._state(victim)}]}
        with open(os.path.join(forged, "meta.json"), "w", encoding="utf-8") as handle:
            json.dump(meta, handle)
        with open(os.path.join(forged, undo.SIG_FILE), "w", encoding="ascii") as handle:
            handle.write("0" * 64)
        self.store.undo_turn()
        self.assertEqual(read(victim), "keep me")
        self.assertEqual(read(self.p("a.txt")), "old")


if __name__ == "__main__":
    unittest.main()
