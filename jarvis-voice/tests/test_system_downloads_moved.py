"""The system Downloads folder moved in the OS while the engine runs is picked up without a restart.

The app tells the engine its download folders once, at start (JARVIS_DOWNLOAD_FOLDERS, from
electron/services/download-folders.js). The engine now asks the OS itself where Downloads is (a cheap
look, at most once every few seconds, before a taint check) and ADDS a new place: the old folder
still holds downloaded files, so it stays outside content for the session.

Run (from jarvis-voice/):  python -m unittest tests.test_system_downloads_moved -v
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import taint  # noqa: E402


class SystemDownloadsMoved(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="jarvis-dl-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.first = os.path.join(self.root, "Downloads")
        self.second = os.path.join(self.root, "D-drive", "Incoming")
        self.where = self.first
        self.looks = 0
        self.now = 1000.0
        saved = taint.download_folders()
        self.addCleanup(taint.set_download_folders, saved)

        def system():
            self.looks += 1
            return self.where

        for patch in (mock.patch.object(taint, "_system_downloads", system),
                      mock.patch.object(taint.time, "monotonic", lambda: self.now),
                      mock.patch.dict(os.environ, {"JARVIS_VOICE_AGENT_HOME": ""})):
            patch.start()
            self.addCleanup(patch.stop)
        taint.set_download_folders([self.first])   # what the app passed at start; also the first look

    def test_a_moved_folder_is_added_and_the_old_one_stays(self):
        inside_new = os.path.join(self.second, "invoice.pdf")
        self.assertFalse(taint.from_outside(inside_new))
        self.where = self.second
        self.now += taint.SYSTEM_LOOK_SECS + 1
        self.assertTrue(taint.from_outside(inside_new))
        self.assertTrue(taint.from_outside(os.path.join(self.first, "old.pdf")))
        self.assertEqual(taint.download_folders(), (os.path.normcase(self.first), os.path.normcase(self.second)))

    def test_a_shell_command_naming_the_new_folder_counts_too(self):
        self.where = self.second
        self.now += taint.SYSTEM_LOOK_SECS + 1
        self.assertTrue(taint._names_download_folder(f'Get-Content "{os.path.join(self.second, "a.txt")}"'))

    def test_the_os_is_asked_at_most_once_in_a_while(self):
        before = self.looks
        for _ in range(50):
            taint.refresh_download_folders()
        self.assertEqual(self.looks, before)            # the look at start is still fresh
        self.now += taint.SYSTEM_LOOK_SECS + 1
        for _ in range(50):
            taint.refresh_download_folders()
        self.assertEqual(self.looks, before + 1)

    def test_an_unchanged_or_unknown_folder_adds_nothing(self):
        for where in (self.first, "", None, "relative", os.path.expanduser("~"), os.path.abspath(os.sep)):
            self.where = where
            self.now += taint.SYSTEM_LOOK_SECS + 1
            self.assertEqual(taint.refresh_download_folders(), (os.path.normcase(self.first),))

    def test_a_fault_while_asking_changes_nothing_and_is_asked_again(self):
        with mock.patch.object(taint, "_system_downloads", side_effect=OSError("x")):
            self.now += taint.SYSTEM_LOOK_SECS + 1
            self.assertEqual(taint.refresh_download_folders(), (os.path.normcase(self.first),))
        self.where = self.second
        self.now += taint.SYSTEM_LOOK_SECS + 1
        self.assertIn(os.path.normcase(self.second), taint.refresh_download_folders())

    def test_the_folder_at_start_is_not_added_when_the_app_did_not_name_it(self):
        # Only a MOVE while running adds a folder: what counts at start is the app's list.
        taint.set_download_folders([])
        self.now += taint.SYSTEM_LOOK_SECS + 1
        self.assertEqual(taint.refresh_download_folders(), ())


class WhereTheOsKeepsIt(unittest.TestCase):
    def test_the_xdg_file_is_read_with_home_filled_in(self):
        folder = tempfile.mkdtemp(prefix="jarvis-xdg-")
        self.addCleanup(shutil.rmtree, folder, True)
        file = os.path.join(folder, "user-dirs.dirs")
        with open(file, "w", encoding="utf-8") as handle:
            handle.write('# comment\nXDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOWNLOAD_DIR="$HOME/Téléchargements"\n')
        self.assertEqual(taint._xdg_downloads(file, "/home/mina"), "/home/mina/Téléchargements")
        with open(file, "w", encoding="utf-8") as handle:
            handle.write('XDG_DOWNLOAD_DIR="/mnt/data/Incoming"\n')
        self.assertEqual(taint._xdg_downloads(file, "/home/mina"), "/mnt/data/Incoming")
        with open(file, "w", encoding="utf-8") as handle:
            handle.write('XDG_DOWNLOAD_DIR="$HOME/"\nXDG_MUSIC_DIR="$HOME/Music"\n')
        self.assertEqual(taint._xdg_downloads(file, "/home/mina"), "")   # set to the home folder itself: no folder
        self.assertEqual(taint._xdg_downloads(os.path.join(folder, "missing"), "/home/mina"), "")

    def test_asking_this_os_never_raises(self):
        found = taint._system_downloads()
        self.assertIsInstance(found, str)
        self.assertTrue(found == "" or os.path.isabs(found))


if __name__ == "__main__":
    unittest.main()
