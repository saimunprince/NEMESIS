"""Bash forms that got past the never-run rules (engine audit, 20 Dec 2026), and look-alikes that must stay allowed."""
import unittest

from jarvis_voice import safety


def verdict(command: str, cwd: str = "/home/user") -> str:
    return safety.review_tool("Bash", {"command": command}, memory_dir="", cwd=cwd).action


class BashForms(unittest.TestCase):
    DENIED = [
        "/bin/rm -rf /",
        r"\rm -rf ~",
        r"r\m -rf ~",
        "/usr/bin/rm -rf ~",
        "/bin/rm -rf ~/Documents",
        "if true; then rm -rf ~; fi",
        "for i in 1; do rm -rf ~; done",
        "! rm -rf ~",
        "if true; then mkfs.ext4 /dev/sda1; fi",
        "/sbin/mkfs.ext4 /dev/sda1",
        "H=~; rm -rf $H",
        'H=$HOME; rm -rf "$H"',
        "export H=$HOME; rm -rf $H",
        'D=~/Documents; rm -rf "${D}"',
        "rm -rf ~someone",
        # Other programs' start-up environment holds the engine's token and the brain's own key.
        "ps eww 1234",
        "ps auxeww",
        "ps e -p $PPID",
        "ps -eo pid,args,env",
    ]
    ALLOWED = [
        "ls -la ~/Documents",
        "rm -rf /tmp/build-cache",
        "rm build/output.txt",
        "echo then do this",
        'git commit -m "fix: do not rm"',
        "X=1; echo $X",
        "cat /usr/bin/env",
        'find . -name "*.pyc" -delete',
        "ps aux",
        "ps -ef",
        "ps -eo pid,comm",
        "ps aux | grep python",
    ]

    def test_denied(self):
        for command in self.DENIED:
            with self.subTest(command=command):
                self.assertEqual(verdict(command), "deny")

    def test_still_allowed(self):
        for command in self.ALLOWED:
            with self.subTest(command=command):
                self.assertEqual(verdict(command, cwd="/home/user/project"), "allow")


if __name__ == "__main__":
    unittest.main()
