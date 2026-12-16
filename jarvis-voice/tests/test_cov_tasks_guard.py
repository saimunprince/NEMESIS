"""tasks/guard.py: what a background task agent may do, tool call by tool call.

Folders are made under a temporary directory; nothing outside it is written. Name lookups are
answered by a table in the test (guard.resolve is the hook for that), so no network is used.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from jarvis_voice.tasks import guard

HOME = os.path.expanduser("~")
ALLOWED = ("Read", "Glob", "Grep", "WebFetch", "WebSearch", "write_file")
OUTSIDE = "can be read."

ADDRESSES = {
    "pub.example.com": ["93.184.216.34"],
    "v6.example.com": ["2606:2800:220:1:248:1893:25c8:1946"],
    "mixed.example.com": ["93.184.216.34", "10.0.0.1"],   # one private address is enough to refuse
    "lo.example.com": ["127.0.0.1"],
    "v6lo.example.com": ["::1"],
    "empty.example.com": [],
    "junk.example.com": ["not-an-ip"],
    "0x7f.0.0.1": ["127.0.0.1"],
    "127.1": ["127.0.0.1"],
    "127.0.0.1.nip.io": ["127.0.0.1"],
}


class Folders(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(os.path.realpath(tmp.name))
        self.folder = self.tmp / "tasks" / "t1"
        (self.folder / "files").mkdir(parents=True)
        self.workspace = self.tmp / "ws"
        (self.workspace / "src").mkdir(parents=True)
        self.other = self.tmp / "other"
        self.other.mkdir()

    def check(self, name, args=None, allowed=ALLOWED, workspace=None):
        return guard.check(name, args, self.folder, allowed, workspace)

    def ok(self, name, args=None, **kw):
        self.assertEqual(self.check(name, args, **kw), (True, ""))

    def refused(self, name, args=None, why: str = "", **kw):
        allowed, reason = self.check(name, args, **kw)
        self.assertFalse(allowed)
        self.assertIn(why, reason)
        self.assertTrue(reason)  # a refusal always says why


class ToolList(Folders):
    def test_never_available_whatever_the_agent_lists(self):
        everything = (*guard.BLOCKED_TOOLS, *ALLOWED)
        for name in guard.BLOCKED_TOOLS:
            with self.subTest(name=name):
                expected = guard.NO_DELEGATION if name in ("Task", "Agent") else f"{name} is not available to background tasks."
                self.assertEqual(self.check(name, {"command": "ls", "file_path": "files/a"}, allowed=everything), (False, expected))

    def test_the_brains_task_tools_are_never_reachable(self):
        for name in ("mcp__tasks__start_task", "mcp__tasks__steer_task", "mcp__tasks__stop_task", "mcp__tasks__task_status", "mcp__tasks__"):
            with self.subTest(name=name):
                self.assertEqual(self.check(name, {}, allowed=(name, *ALLOWED)), (False, guard.NO_DELEGATION))

    def test_a_tool_not_on_the_agents_list_is_refused(self):
        self.refused("WebFetch", {"url": "https://93.184.216.34/"}, "WebFetch is not available", allowed=("Read",))
        self.refused("WebSearch", {"query": "x"}, "WebSearch is not available", allowed=("Read",))
        self.refused("Read", {"file_path": "files/a"}, "Read is not available", allowed=())
        for name in ("mcp__jarvis__open_app", "mcp__computer__click", "NotebookRead", "", "read", "READ", "Read "):
            with self.subTest(name=name):
                self.refused(name, {"file_path": "files/a"}, "is not available to background tasks")
        # Listed, but not a tool the guard knows how to bound: still refused.
        self.refused("NotebookRead", {}, "NotebookRead is not available", allowed=("NotebookRead",))

    def test_the_tasks_own_record_tools(self):
        for bare in guard.CORE_TASK_TOOLS:
            with self.subTest(bare=bare):
                self.ok(guard.TASK_PREFIX + bare, {}, allowed=())  # always there, even with an empty list
        self.ok(guard.TASK_PREFIX + "write_file", {"name": "a.md"})
        self.assertEqual(self.check(guard.TASK_PREFIX + "write_file", {}, allowed=("Read",)), (False, "write_file is not on this agent's tool list."))
        self.refused(guard.TASK_PREFIX + "other", {}, "is not available")
        self.refused(guard.TASK_PREFIX, {}, "is not available")

    def test_web_search_needs_no_bounds(self):
        self.ok("WebSearch", {"query": "anything"})
        self.ok("WebSearch", None)


class ReadingFiles(Folders):
    def test_inside_the_task_folder(self):
        for path in (str(self.folder / "files" / "a.md"), "files/a.md", "a.md", str(self.folder / ".." / "t1" / "files" / "a"), str(self.folder)):
            with self.subTest(path=path):
                self.ok("Read", {"file_path": path})

    @unittest.skipUnless(os.name == "nt", "file names are case-insensitive on Windows")
    def test_case_does_not_matter_on_windows(self):
        self.ok("Read", {"file_path": str(self.folder / "files" / "a.md").upper()})

    def test_outside_the_task_folder(self):
        for path in (
            str(self.other / "x"), "../x", "files/../../../x", str(self.folder) + "2" + os.sep + "x", "~/x", "~",
            str(self.tmp), str(self.folder.parent), os.path.join(HOME, "notes.txt"),
        ):
            with self.subTest(path=path):
                self.refused("Read", {"file_path": path}, OUTSIDE)

    @unittest.skipUnless(os.name == "nt", "Windows path forms")
    def test_windows_path_forms_outside(self):
        for path in (r"%SystemRoot%\win.ini", r"\\localhost\c$\Windows\win.ini", r"Q:\x", r"\Windows\win.ini", "NUL", r"C:\Windows\win.ini"):
            with self.subTest(path=path):
                self.refused("Read", {"file_path": path}, OUTSIDE)

    @unittest.skipIf(os.name == "nt", "POSIX path forms")
    def test_posix_path_forms_outside(self):
        for path in ("/etc/passwd", "$HOME/x", "/", "/proc/self/environ"):
            with self.subTest(path=path):
                self.refused("Read", {"file_path": path}, OUTSIDE)

    def test_read_needs_a_path(self):
        for args in ({}, {"file_path": ""}, {"file_path": None}, {"path": str(self.folder / "a")}, None):
            with self.subTest(args=args):
                self.assertEqual(self.check("Read", args), (False, "Read needs a file_path inside the task folder."))

    def test_a_link_out_of_the_folder_does_not_work(self):
        secret = self.other / "secret.txt"
        secret.write_text("x", encoding="utf-8")
        link = self.folder / "files" / "link.txt"
        try:
            os.symlink(secret, link)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"cannot make a symbolic link here: {error}")
        self.refused("Read", {"file_path": str(link)}, OUTSIDE)
        self.refused("Read", {"file_path": "files/link.txt"}, OUTSIDE)

    def test_grep_and_glob_paths(self):
        self.ok("Grep", {"pattern": "x"})
        self.ok("Grep", {"pattern": "x", "path": ""})
        self.ok("Grep", {"pattern": "x", "path": "files"})
        self.ok("Glob", {"pattern": "**/*.md", "path": str(self.folder / "files")})
        for name in ("Grep", "Glob"):
            for path in (str(self.other), HOME, "..", str(self.folder.parent)):
                with self.subTest(name=name, path=path):
                    self.refused(name, {"pattern": "*", "path": path}, OUTSIDE)

    def test_glob_patterns_stay_inside(self):
        for pattern in ("**/*.md", "a..b/*.md", "files/*.txt", "", None, "*"):
            with self.subTest(pattern=pattern):
                self.ok("Glob", {"pattern": pattern})
        self.ok("Glob", {})
        for pattern in ("../**", "a/../../b", "..\\..\\x", "/etc/*", "~/x", "C:/x", "C:\\x", "x:", "$HOME/*", "%APPDATA%/*", "\\\\server\\share\\*", "files/${X}"):
            with self.subTest(pattern=pattern):
                self.assertEqual(
                    self.check("Glob", {"pattern": pattern}),
                    (False, "Glob patterns must stay inside the task folder (no absolute paths or '..')."),
                )

    def test_greps_file_filter_stays_inside(self):
        self.ok("Grep", {"pattern": "x", "glob": "*.md"})
        # Grep's `pattern` is the search text, not a path: it may say anything.
        self.ok("Grep", {"pattern": "../../etc/passwd"})
        for glob in ("../*", "C:\\*", "/etc/*", "~/*", "a/../../*"):
            with self.subTest(glob=glob):
                self.assertEqual(
                    self.check("Grep", {"pattern": "x", "glob": glob}),
                    (False, "Grep's glob must stay inside the task folder (no absolute paths or '..')."),
                )


class Workspace(Folders):
    def test_a_workspace_is_readable_only_when_the_task_has_one(self):
        path = str(self.workspace / "src" / "a.py")
        self.ok("Read", {"file_path": path}, workspace=self.workspace)
        self.ok("Grep", {"pattern": "x", "path": str(self.workspace)}, workspace=self.workspace)
        self.ok("Glob", {"pattern": "**/*.py", "path": str(self.workspace / "src")}, workspace=self.workspace)
        self.refused("Read", {"file_path": path}, OUTSIDE)
        self.refused("Read", {"file_path": path}, OUTSIDE, workspace="")

    def test_printing_lines_from_a_whole_workspace_needs_a_file_filter(self):
        why = "would show its secret files"
        ws = str(self.workspace)
        (self.workspace / ".env").write_text("OPENAI_API_KEY=sk-x\n")
        (self.workspace / "src" / "a.py").write_text("x = 1\n")
        for args in (
            {"pattern": "=", "path": ws, "output_mode": "content"},
            {"pattern": "x", "path": ws, "output_mode": "content", "glob": "*"},
            {"pattern": "x", "path": ws, "output_mode": "content", "glob": "*.json"},
            {"pattern": "x", "path": ws, "output_mode": "content", "glob": "**/*.{py,json}"},
            {"pattern": "x", "path": ws, "output_mode": "content", "glob": "!*.md"},
            {"pattern": "x", "path": ws, "output_mode": "content", "type": "json"},
            {"pattern": "x", "path": str(self.workspace / "src"), "output_mode": "content"},
        ):
            with self.subTest(**args):
                self.refused("Grep", args, why, workspace=self.workspace)
        for args in (
            {"pattern": "=", "path": ws},
            {"pattern": "=", "path": ws, "output_mode": "files_with_matches"},
            {"pattern": "=", "path": ws, "output_mode": "count"},
            {"pattern": "=", "path": ws, "output_mode": "content", "glob": "*.py"},
            {"pattern": "=", "path": ws, "output_mode": "content", "glob": "**/*.{ts,tsx}"},
            {"pattern": "=", "path": ws, "output_mode": "content", "type": "py"},
            {"pattern": "=", "path": ws, "output_mode": "content", "glob": "*", "type": "py"},
            {"pattern": "=", "path": str(self.workspace / "src" / "a.py"), "output_mode": "content"},
        ):
            with self.subTest(**args):
                self.ok("Grep", args, workspace=self.workspace)
        # The task's own folder holds only what the task wrote.
        self.ok("Grep", {"pattern": "=", "output_mode": "content"}, workspace=self.workspace)

    def test_the_refusal_names_both_places(self):
        allowed, reason = self.check("Read", {"file_path": str(self.other / "x")}, workspace=self.workspace)
        self.assertFalse(allowed)
        self.assertEqual(reason, f"Only files inside the task folder ({self.folder}) or the workspace ({self.workspace}) can be read.")

    def test_leaving_the_workspace(self):
        for path in (str(self.workspace) + "2" + os.sep + "a", str(self.workspace / ".." / "other" / "x"), str(self.other / "x"), str(self.tmp)):
            with self.subTest(path=path):
                self.refused("Read", {"file_path": path}, OUTSIDE, workspace=self.workspace)

    def test_secret_looking_files_in_a_workspace_are_not_read(self):
        why = "That file looks like it holds secrets; background tasks do not read it."
        for name in (
            ".env", ".ENV", ".env.local", ".env.production", "prod.env", "id_rsa", "id_ed25519", "id_ecdsa", "server.pem", "tls.KEY",
            "cert.pfx", "cert.p12", "vault.kdbx", "credentials", "credentials.json", "Credentials.JSON", ".npmrc", ".pypirc", ".netrc",
            "secrets.json", "keys.json", "auth.json",
        ):
            for where in (self.workspace, self.workspace / "src", self.workspace / "src" / ".." / "deep"):
                with self.subTest(name=name, where=where):
                    self.assertEqual(self.check("Read", {"file_path": str(where / name)}, workspace=self.workspace), (False, why))

    def test_ordinary_workspace_files_are_read(self):
        for name in ("notes.txt", "main.py", "env.md", "keys.md", "id_rsa.pub", "pem-notes.txt", "environment.yml"):
            with self.subTest(name=name):
                self.ok("Read", {"file_path": str(self.workspace / name)}, workspace=self.workspace)

    def test_the_tasks_own_files_are_its_own_whatever_their_name(self):
        self.ok("Read", {"file_path": str(self.folder / "files" / ".env")}, workspace=self.workspace)
        self.ok("Read", {"file_path": str(self.folder / "files" / "auth.json")})

    def test_secret_file_names(self):
        for path, secret in (
            ("/ws/.env", True), (r"C:\ws\sub\id_rsa", os.name == "nt"), ("x.PEM", True), ("/ws/sub/.env.local", True),
            (".env.", True), ("a/b/prod.env", True), ("notes.txt", False), ("env", False), ("id_rsa.pub", False), ("", False),
        ):
            with self.subTest(path=path):
                self.assertIs(guard.secret_file(path), secret)
        self.assertTrue(guard.secret_file(Path("ws") / "sub" / "id_rsa"))


class ChoosingAWorkspace(Folders):
    def test_a_project_folder_is_accepted_and_normalised(self):
        project = self.tmp / "proj"
        project.mkdir()
        for raw in (str(project), str(project) + os.sep, "  " + str(project) + "  ", str(project / ".." / "proj")):
            with self.subTest(raw=raw):
                self.assertEqual(guard.workspace_ok(raw), (str(project), ""))

    def test_no_workspace_is_not_an_error(self):
        for raw in ("", None, "   "):
            with self.subTest(raw=raw):
                self.assertEqual(guard.workspace_ok(raw), ("", ""))

    def test_unusable_folders(self):
        (self.tmp / "f.txt").write_text("x", encoding="utf-8")
        self.assertEqual(guard.workspace_ok(os.path.join("relative", "dir")), ("", "The workspace must be a full folder path."))
        self.assertEqual(guard.workspace_ok(str(self.tmp / "missing")), ("", "The workspace folder does not exist."))
        self.assertEqual(guard.workspace_ok(str(self.tmp / "f.txt")), ("", "The workspace folder does not exist."))

    def test_a_whole_drive_or_the_home_folder_is_refused(self):
        why = "The workspace must be a project folder, not a whole drive or the home folder."
        root = os.path.splitdrive(HOME)[0] + os.sep
        for raw in (HOME, "~", os.path.dirname(HOME), root):
            with self.subTest(raw=raw):
                self.assertEqual(guard.workspace_ok(raw), ("", why))

    def test_key_folders_are_off_limits_wherever_they_are(self):
        why = "That folder is off limits for background tasks."
        for name in (".ssh", ".SSH", ".gnupg", ".aws", ".azure", ".kube"):
            folder = self.tmp / "home" / name / "project"
            folder.mkdir(parents=True, exist_ok=True)  # ".ssh" and ".SSH" are one folder on Windows
            with self.subTest(name=name):
                self.assertEqual(guard.workspace_ok(str(folder)), ("", why))
                self.assertEqual(guard.workspace_ok(str(folder.parent)), ("", why))

    @unittest.skipUnless(os.name == "nt", "Windows system folders")
    def test_windows_and_program_folders_are_off_limits(self):
        why = "That folder is off limits for background tasks."
        for name in ("SystemRoot", "ProgramFiles"):
            root = os.environ.get(name, "")
            if not root or not os.path.isdir(root):
                continue
            with self.subTest(name=name):
                self.assertEqual(guard.workspace_ok(root), ("", why))
        system32 = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")
        if os.path.isdir(system32):
            self.assertEqual(guard.workspace_ok(system32), ("", why))

    @unittest.skipIf(os.name == "nt", "Linux and macOS system folders")
    def test_posix_system_folders_are_off_limits(self):
        why = "That folder is off limits for background tasks."
        for root in ("/usr", "/etc", "/usr/lib"):
            if os.path.isdir(root):
                with self.subTest(root=root):
                    self.assertEqual(guard.workspace_ok(root), ("", why))


class WebAddresses(unittest.TestCase):
    def setUp(self):
        self.lookups: list[tuple[str, int]] = []

        def resolve(host: str, port: int) -> list[str]:
            self.lookups.append((host, port))
            if host == "boom.example.com":
                raise OSError("lookup failed")
            return ADDRESSES[host]  # an unknown name raises KeyError: a failed lookup

        patcher = mock.patch.object(guard, "resolve", resolve)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_only_http_and_https(self):
        for url in ("", None, "   ", "ftp://pub.example.com", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x",
                    "//pub.example.com", "pub.example.com", "http://", "https://", "http:///path", "gopher://pub.example.com"):
            with self.subTest(url=url):
                self.assertFalse(guard.public_url(url))
        self.assertEqual(self.lookups, [])  # none of these is worth a lookup

    def test_this_pc_and_local_names(self):
        for url in (
            "http://localhost", "http://LOCALHOST:8080", "http://localhost.", "http://x.localhost", "http://printer.local",
            "http://svc.internal", "http://metadata.google.internal", "http://nas.lan", "http://x.home.arpa", "http://intranet",
            "http://router", "http://2130706433", "http://017700000001",
        ):
            with self.subTest(url=url):
                self.assertFalse(guard.public_url(url))
        self.assertEqual(self.lookups, [])

    def test_private_address_literals(self):
        for url in (
            "http://127.0.0.1", "http://127.0.0.1:8080/x", "http://10.0.0.5", "http://172.16.0.1", "http://192.168.1.1",
            "http://169.254.169.254/latest/meta-data", "http://0.0.0.0", "http://100.64.0.1", "http://224.0.0.1",
            "http://[::1]/", "http://[::]", "http://[fe80::1]", "http://[fc00::1]", "http://[::ffff:127.0.0.1]",
            "http://[64:ff9b::a00:1]", "http://[2002:7f00:1::]", "http://user@127.0.0.1", "http://pub.example.com@127.0.0.1/",
            "http://127.0.0.1#@pub.example.com", "http://[::1",
        ):
            with self.subTest(url=url):
                self.assertFalse(guard.public_url(url))

    def test_public_address_literals(self):
        for url in ("http://93.184.216.34/", "https://93.184.216.34:8443/x?y=1", "https://[2606:2800:220:1:248:1893:25c8:1946]/"):
            with self.subTest(url=url):
                self.assertTrue(guard.public_url(url))
        self.assertEqual(self.lookups, [])

    def test_a_name_is_looked_up_and_every_address_must_be_public(self):
        for url in ("http://pub.example.com", "https://pub.example.com/x?y=1", "HTTPS://PUB.EXAMPLE.COM", "https://pub.example.com.",
                    "  https://pub.example.com  ", "http://v6.example.com", "http://pub.example.com#@127.0.0.1"):
            with self.subTest(url=url):
                self.assertTrue(guard.public_url(url))
        for url in (
            "http://mixed.example.com", "http://lo.example.com", "http://v6lo.example.com", "http://empty.example.com",
            "http://junk.example.com", "http://boom.example.com", "http://unknown.example.com",
            "http://0x7f.0.0.1", "http://127.1", "http://127.0.0.1.nip.io",   # names that are this PC in disguise
        ):
            with self.subTest(url=url):
                self.assertFalse(guard.public_url(url))

    def test_the_lookup_uses_the_port_of_the_address(self):
        guard.public_url("http://pub.example.com/x")
        guard.public_url("https://pub.example.com/x")
        guard.public_url("https://pub.example.com:8443/x")
        self.assertEqual(self.lookups, [("pub.example.com", 80), ("pub.example.com", 443), ("pub.example.com", 8443)])

    def test_a_port_that_is_no_port_is_refused(self):
        self.assertFalse(guard.public_url("http://pub.example.com:99999"))
        self.assertFalse(guard.public_url("http://pub.example.com:abc"))

    def test_webfetch_through_the_gate(self):
        folder = tempfile.gettempdir()
        self.assertEqual(guard.check("WebFetch", {"url": "https://pub.example.com/a"}, folder, ALLOWED), (True, ""))
        for args in ({"url": "http://localhost/"}, {"url": "http://lo.example.com/"}, {"url": "file:///x"}, {}, None, {"URL": "https://pub.example.com"}):
            with self.subTest(args=args):
                self.assertEqual(guard.check("WebFetch", args, folder, ALLOWED), (False, "Only public http(s) web addresses can be fetched."))


class FileNames(unittest.TestCase):
    def test_plain_names(self):
        for name in ("notes.md", "a b.txt", "a.tar.gz", "résumé.md", "a..b", "CONSOLE.txt", "COM0", "x" * guard.MAX_FILE_NAME):
            with self.subTest(name=name):
                self.assertEqual(guard.safe_file_name(name), name)
        self.assertEqual(guard.safe_file_name("  notes.md  "), "notes.md")
        self.assertEqual(guard.safe_file_name(123), "123")

    def test_folders_and_tricks_are_refused(self):
        for name in (
            "", None, "   ", ".", "..", ".hidden", "..txt", "a/b", "a\\b", "../a", "C:x", "a:stream", "a*b", "a?b", 'a"b', "a<b", "a>b",
            "a|b", "a\nb", "a\tb", "a\x00b", "trail.", "x" * (guard.MAX_FILE_NAME + 1),
        ):
            with self.subTest(name=name):
                self.assertIsNone(guard.safe_file_name(name))

    def test_windows_device_names(self):
        for name in ("CON", "con", "con.txt", "PRN", "AUX", "Aux", "aux.h", "NUL", "nul", "COM1", "COM1.log", "com9.txt", "LPT1", "LPT9"):
            with self.subTest(name=name):
                self.assertIsNone(guard.safe_file_name(name))


if __name__ == "__main__":
    unittest.main()
