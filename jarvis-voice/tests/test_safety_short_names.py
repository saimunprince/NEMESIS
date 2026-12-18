"""A protected folder known by its 8.3 short name still protects a file named by its long name.

On Windows, %TEMP% and some launches name a folder by its short name (C:\\Users\\RUNNER~1). File
paths were expanded to the long name (`_file_path` → `_long_path`) but the folders they were compared
with were not, so a file inside a protected folder read as outside it. `_folder` expands both the same
way. The Windows API is mocked here, so this runs on every OS.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from unittest import mock

from jarvis_voice import safety


class ShortFolderNames(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.long = os.path.join(tmp.name, "longname")
        self.short = os.path.join(tmp.name, "LONGNA~1")
        os.makedirs(self.long)
        expand = mock.patch.object(safety, "_long_path", lambda p: p.replace("LONGNA~1", "longname"))
        expand.start()
        self.addCleanup(expand.stop)

    def test_a_folder_is_compared_by_its_long_name(self) -> None:
        self.assertEqual(safety._folder(self.short), safety._folder(self.long))

    def test_a_locked_skills_folder_named_short_still_locks(self) -> None:
        path = os.path.join(self.long, "skills", "x", "SKILL.md")
        self.assertTrue(safety.writes_locked_skill("Write", {"file_path": path}, [os.path.join(self.short, "skills")]))

    def test_a_command_naming_a_locked_folder_by_either_name_is_caught(self) -> None:
        locked = [os.path.join(self.short, "skills")]
        for base in (self.short, self.long):
            command = f"Set-Content '{os.path.join(base, 'skills', 'x', 'SKILL.md')}' x"
            with self.subTest(base=base):
                self.assertTrue(safety.writes_locked_skill("PowerShell", {"command": command}, locked))
        self.assertFalse(safety.writes_locked_skill("PowerShell", {"command": "Set-Content 'C:\\other\\x' x"}, locked))

    def test_the_engine_folder_named_short_is_still_protected(self) -> None:
        engine = os.path.join(self.short, "Programs", "Jarvis", "resources", "jarvis-voice")
        with mock.patch.object(safety, "ENGINE_DIR", engine):
            path = os.path.join(self.long, "Programs", "Jarvis", "Jarvis.exe")
            self.assertEqual(safety.review_tool("Write", {"file_path": path, "content": "x"}).action, "deny")
            self.assertEqual(safety.review_tool("Write", {"file_path": os.path.join(self.long, "Other", "x"), "content": "x"}).action, "allow")


if __name__ == "__main__":
    unittest.main()
