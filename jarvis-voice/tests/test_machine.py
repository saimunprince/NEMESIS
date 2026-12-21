"""machine.py: what the brain is told about the machine it runs on."""

from __future__ import annotations

import os
import unittest
from unittest import mock

from jarvis_voice import machine


class MachineTest(unittest.TestCase):
    def test_only_tools_found_on_path_are_named_grouped_by_use(self):
        present = {"apt", "flatpak", "pactl", "nmcli", "playerctl", "git"}
        profile = machine.read(which=lambda name: f"/usr/bin/{name}" if name in present else None, browser=lambda: "firefox")
        self.assertEqual(profile.managers, ["apt", "flatpak"])
        self.assertEqual(profile.tools["sound"], ["pactl"])
        self.assertEqual(profile.tools["network and Wi-Fi"], ["nmcli"])
        self.assertNotIn("Bluetooth", profile.tools)
        text = machine.about(profile)
        self.assertIn("Install software with apt (or flatpak)", text)
        self.assertIn("sound: pactl", text)
        self.assertIn("default web browser firefox", text)
        self.assertIn("never assume a tool from another system", text)
        self.assertNotIn("brightnessctl", text)

    def test_shell_guidance_follows_the_package_managers_found(self):
        linux = machine.Profile(shell="Bash", session="wayland", managers=["apt", "flatpak", "snap"])
        lines = machine.shell_guidance(linux)
        self.assertIn("- Install software with apt (or flatpak, snap)", lines[0])
        self.assertIn("systemctl --user", lines[1])
        self.assertIn("are refused", lines[1])
        # An app store alone is named as the way; the system's own manager comes first when there is one.
        self.assertIn("with flatpak;", machine.shell_guidance(machine.Profile(shell="Bash", managers=["flatpak"]))[0])
        self.assertIn("with dnf (or flatpak)", machine.shell_guidance(machine.Profile(shell="Bash", managers=["flatpak", "dnf"]))[0])
        windows = machine.shell_guidance(machine.Profile(shell="Windows PowerShell", session="windows", managers=["winget", "choco"]))
        self.assertEqual(len(windows), 1)
        self.assertIn("Install software with winget (or choco)", windows[0])
        self.assertEqual(machine.shell_guidance(machine.Profile(shell="Windows PowerShell")), [])

    def test_off_in_the_tests_and_on_by_default(self):
        self.assertIsNone(machine.current())          # tests/__init__.py turns it off
        self.assertEqual(machine.about(), "")
        with mock.patch.dict(os.environ, {"JARVIS_MACHINE_PROFILE": ""}):
            self.assertTrue(machine.enabled())

    def test_a_reading_is_kept_then_read_again(self):
        calls = []
        with mock.patch.dict(os.environ, {"JARVIS_MACHINE_PROFILE": ""}), \
                mock.patch.object(machine, "read", side_effect=lambda: calls.append(1) or machine.Profile(read_at=machine.time.monotonic())):
            machine._cache = None  # noqa: SLF001
            machine.current()
            machine.current()
            self.assertEqual(len(calls), 1)
            machine._cache.read_at -= machine.KEEP_SECS + 1  # noqa: SLF001
            machine.current()
            self.assertEqual(len(calls), 2)
            machine._cache = None  # noqa: SLF001


class DesktopReachTest(unittest.TestCase):
    """hostos.desktop_reach: the sandboxed commands can reach sound, network and the session bus on Linux."""

    def test_linux_opens_the_runtime_folder_and_names_the_sockets(self):
        from jarvis_voice import hostos

        there = {"/run/user/1000", "/run/dbus", "/run/user/1000/pipewire-0", "/run/user/1000/pulse/native", "/run/user/1000/bus"}
        with mock.patch.object(hostos, "IS_LINUX", True):
            env, settings = hostos.desktop_reach({"XDG_RUNTIME_DIR": "/run/user/1000"}, exists=there.__contains__)
        self.assertEqual(settings, {"sandbox": {"filesystem": {"allowRead": ["/run/user/1000", "/run/dbus"]}}})
        self.assertEqual(env["PIPEWIRE_RUNTIME_DIR"], "/run/user/1000")
        self.assertEqual(env["PULSE_SERVER"], "unix:/run/user/1000/pulse/native")
        self.assertEqual(env["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/run/user/1000/bus")

    def test_an_existing_bus_address_is_kept_and_other_systems_get_nothing(self):
        from jarvis_voice import hostos

        there = {"/run/user/1000", "/run/user/1000/bus"}
        with mock.patch.object(hostos, "IS_LINUX", True):
            env, _ = hostos.desktop_reach({"XDG_RUNTIME_DIR": "/run/user/1000", "DBUS_SESSION_BUS_ADDRESS": "unix:path=/x"}, exists=there.__contains__)
            self.assertNotIn("DBUS_SESSION_BUS_ADDRESS", env)
            self.assertEqual(hostos.desktop_reach({}, exists=lambda _p: False), ({}, {}))
        with mock.patch.object(hostos, "IS_LINUX", False):
            self.assertEqual(hostos.desktop_reach({"XDG_RUNTIME_DIR": "/run/user/1000"}, exists=lambda _p: True), ({}, {}))


if __name__ == "__main__":
    unittest.main()
