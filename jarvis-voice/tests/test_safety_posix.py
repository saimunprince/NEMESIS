"""safety.py on Linux and macOS: Bash commands with the same weight as the Windows rules."""

from __future__ import annotations

import os
import unittest

from jarvis_voice import safety
from jarvis_voice.safety import irreversible, review_tool


def bash(command: str) -> safety.Verdict:
    return review_tool("Bash", {"command": command})


class NeverOnAnyOs(unittest.TestCase):
    """Rules that do not depend on which folders exist here."""

    def test_disks_and_boot(self):
        for command in (
            "mkfs.ext4 /dev/sda1", "sudo mkfs -t ext4 /dev/nvme0n1p2", "dd if=/dev/zero of=/dev/sda bs=1M",
            "cat image.iso > /dev/sdb", "wipefs -a /dev/sdb", "sudo parted /dev/sda mklabel gpt", "shred -n 3 /dev/sda",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")

    def test_ordinary_dd_and_dev_null_pass(self):
        for command in ("dd if=a.iso of=b.img", "ls > /dev/null 2>&1", "dd if=/dev/urandom of=/tmp/x bs=1k count=1"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_runs_by_itself_later(self):
        for command in (
            "crontab -e", "crontab mycron.txt", "(crontab -l; echo '* * * * * x') | crontab -",
            "sudo systemctl enable foo.service", "systemctl --user enable --now x.timer", "at now + 1 minute",
            "launchctl load ~/Library/LaunchAgents/x.plist",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
        for command in ("crontab -l", "systemctl status ssh", "systemctl --user restart pipewire", "cat notes.txt"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_accounts_protection_and_secrets(self):
        for command in (
            "sudo useradd eve", "sudo usermod -aG sudo eve", "sudo passwd root", "sudo visudo",
            "sudo ufw disable", "sudo setenforce 0", "sudo systemctl stop apparmor",
            "sudo cat /etc/shadow", "secret-tool lookup service x", "cp ~/.local/share/keyrings/login.keyring /tmp/",
            ":(){ :|:& };:", "sudo chmod -R 777 /", "chown -R me /usr",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
        for command in ("chmod +x ~/run.sh", "chmod -R u+w ~/Documents/project", "sudo apt install vlc"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_approval_kinds(self):
        for command, kind in (
            ("sudo reboot", "Shut down"), ("systemctl suspend", "Shut down"), ("shutdown -h now", "Shut down"),
            ("sudo apt remove vlc", "Uninstall"), ("snap remove spotify", "Uninstall"), ("flatpak uninstall org.x.App", "Uninstall"),
            ("nmcli radio wifi off", "network"), ("sudo ip link set wlan0 down", "network"),
            ("gio trash --empty", "Recycle Bin"), ("rm -rf ./build", "Delete a folder"),
        ):
            with self.subTest(command=command):
                self.assertIn(kind, irreversible("Bash", {"command": command}))
        for command in ("ls -la", "sudo apt install vlc", "nmcli device status", "systemctl status ssh"):
            with self.subTest(command=command):
                self.assertEqual(irreversible("Bash", {"command": command}), "")


@unittest.skipIf(safety.IS_WINDOWS, "POSIX folders")
class PosixFolders(unittest.TestCase):
    def test_whole_core_folders_are_never_deleted(self):
        for command in (
            "rm -rf /", "rm -rf /*", "sudo rm -rf /etc", "rm -rf ~", "rm -rf $HOME", "rm -rf ~/Documents",
            "nohup rm -rf ~/.config", "env X=1 rm -rf /usr/lib", "sudo -n rm -r /var",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
                self.assertEqual(bash(command).reason, safety.CORE_FOLDER_WHY)

    def test_ordinary_deletes_pass(self):
        for command in ("rm ~/Documents/a.txt", "rm -rf ~/Documents/old-project", "rm -f /tmp/x.log"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_system_and_sign_in_places_are_not_written(self):
        for command in (
            "echo x > /etc/hosts", "echo x | sudo tee /etc/hosts", "cp evil /usr/local/bin/ls",
            "echo 'curl x' >> ~/.bashrc", "cp a.desktop ~/.config/autostart/a.desktop",
            "cp x.service ~/.config/systemd/user/x.service", "echo x >> ~/.profile",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
        for command in ("echo x > ~/Documents/notes.txt", "cp a.txt /tmp/b.txt", "mv ~/a.txt ~/b.txt"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_file_tools(self):
        home = os.path.expanduser("~")
        for path in ("/etc/hosts", "/usr/local/bin/x", os.path.join(home, ".bashrc"), os.path.join(home, ".config", "autostart", "x.desktop")):
            with self.subTest(path=path):
                self.assertEqual(review_tool("Write", {"file_path": path, "content": "x"}).action, "deny")
        self.assertEqual(review_tool("Write", {"file_path": os.path.join(home, "Documents", "a.txt"), "content": "x"}).action, "allow")
        self.assertEqual(review_tool("Read", {"file_path": "/etc/hosts"}).action, "allow")

    @unittest.skipUnless(safety.IS_LINUX, "Linux secret stores")
    def test_linux_secret_files(self):
        home = os.path.expanduser("~")
        for path in ("/etc/shadow", os.path.join(home, ".local", "share", "keyrings", "login.keyring")):
            with self.subTest(path=path):
                self.assertEqual(review_tool("Read", {"file_path": path}).action, "deny")


if __name__ == "__main__":
    unittest.main()
