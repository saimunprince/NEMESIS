"""Plan F3: one hard-deny list (jarvis_voice/command_rules.json) for the engine and the app.

The same cases run in tests/node/command-rules.test.js against the app's command-policy.js;
a command the two judge differently fails one of the two tests.
"""
import json
import os
import re
import unittest

from jarvis_voice import hostos, safety

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "command_rule_cases.json"), encoding="utf-8") as _fh:
    CASES = json.load(_fh)
with open(safety._RULES_FILE, encoding="utf-8") as _fh:
    RULES = json.load(_fh)["rules"]


class CommandRulesFileTest(unittest.TestCase):
    def test_every_rule_loads_with_known_flags_and_unique_id(self):
        ids = [rule["id"] for rule in RULES]
        self.assertEqual(len(ids), len(set(ids)))
        for rule in RULES:
            self.assertTrue(set(rule.get("flags", "")) <= set("ims"), rule["id"])
            re.compile(rule["pattern"])
            self.assertTrue(rule["why"])
        self.assertEqual(len(safety._NEVER), len(RULES))

    def test_named_reasons_are_worded_per_os(self):
        whys = {why for _, why in safety._NEVER}
        self.assertNotIn("@core-folder", whys)
        self.assertNotIn("@face-prints", whys)
        self.assertIn(safety.CORE_FOLDER_WHY, whys)

    def test_every_rule_has_a_deny_case(self):
        covered = {case["rule"] for case in CASES["deny"]}
        self.assertEqual(covered, {rule["id"] for rule in RULES})


class SharedCasesTest(unittest.TestCase):
    def test_deny_cases_are_denied(self):
        for case in CASES["deny"]:
            with self.subTest(case=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertEqual(verdict.action, "deny")

    def test_allow_cases_are_allowed(self):
        for case in CASES["allow"]:
            with self.subTest(case=case["command"]):
                verdict = safety.review_powershell(case["command"], bash=case["bash"])
                self.assertNotEqual(verdict.action, "deny", verdict.reason)

    def test_a_missing_rules_file_fails_loudly(self):
        with self.assertRaises(OSError):
            safety._load_rules(os.path.join(HERE, "no-such-rules.json"))

    def test_an_unknown_format_version_is_refused(self):
        import tempfile
        with open(safety._RULES_FILE, encoding="utf-8") as handle:
            real = json.load(handle)
        self.assertEqual(real["version"], safety._RULES_FORMAT_VERSION)
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "command_rules.json")
            for version in (2, "1", None, True):
                with self.subTest(version=version):
                    with open(path, "w", encoding="utf-8") as handle:
                        json.dump({**real, "version": version}, handle)
                    with self.assertRaises(ValueError):
                        safety._load_rules(path)

    def test_macos_keychain_reads_are_refused(self):
        for command in ("security find-generic-password -s x -w", "security find-internet-password -s x", "security dump-keychain"):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command, bash=True), safety.Verdict("deny", safety.SECRET_SHELL_WHY))


@unittest.skipUnless(hostos.on_linux(), "the home and system folders checked here are Linux ones")
class LinuxDangerousFormsTest(unittest.TestCase):
    """Dangerous Linux forms are refused as text (never run): the shared rules and the core-folder check."""

    def test_whole_home_and_root_deletes_are_refused(self):
        for command in ("rm -rf ~", "rm -rf ~/", "rm -rf ~/*", 'rm -rf "$HOME"', "rm -rf $HOME/", "sudo rm -rf --no-preserve-root /",
                        "rm -rf /*", "pkexec rm -rf /usr"):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command, bash=True).action, "deny")

    def test_everyday_linux_commands_still_run(self):
        for command in ("rm -rf ~/Downloads/old-build", "apt install vlc", "systemctl --user restart pipewire",
                        "wpctl set-volume @DEFAULT_AUDIO_SINK@ 50%", "flatpak install flathub org.gimp.GIMP"):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command, bash=True).action, "allow")


if __name__ == "__main__":
    unittest.main()
