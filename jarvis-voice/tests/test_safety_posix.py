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


@unittest.skipIf(safety.IS_WINDOWS, "POSIX paths")
class AuditFixesDec2026(unittest.TestCase):
    """Bypasses an audit (17 Dec 2026) found by calling review_tool directly."""

    def setUp(self):
        import tempfile

        self.tmp = tempfile.mkdtemp()
        self.addCleanup(__import__("shutil").rmtree, self.tmp, True)

    def test_doubled_leading_slashes_are_the_same_folder_not_a_share(self):
        home = os.path.expanduser("~")
        engine_file = os.path.join(safety.ENGINE_DIR, "jarvis_voice", "safety.py")
        for command in (
            f"rm -rf /{home}/Documents", f"rm -rf //{home}", f"rm -rf ///{home.lstrip('/')}",
            f"echo x > /{engine_file}", f"echo x > //{engine_file}", f"cp /tmp/a /{engine_file}",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
        for path in (f"/{home}/.claude/settings.json", f"//{home}/.claude/settings.json", f"/{home}/.bashrc", f"/{engine_file}"):
            with self.subTest(path=path):
                self.assertEqual(review_tool("Write", {"file_path": path, "content": "x"}).action, "deny")
        self.assertEqual(review_tool("Read", {"file_path": f"/{home}/.ssh/id_rsa"}).action, "deny")
        self.assertEqual(review_tool("Write", {"file_path": "//tmp/notes.txt", "content": "x"}).action, "allow")
        self.assertEqual(bash("rm -rf //tmp/build").action, "allow")

    def test_process_environment_files_are_never_read(self):
        for command in (
            "cat /proc/self/environ", "cat /proc/$PPID/environ", "tr '\\0' '\\n' < /proc/$PPID/environ",
            "cat /proc/${PPID}/environ", "strings /proc/1234/environ", "xxd /proc/thread-self/environ",
            "cat /proc/1/task/1/environ", "for f in /proc/*/environ; do cat $f; done", "cat //proc/self/environ",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command), safety.Verdict("deny", "it reads API keys or tokens from the environment"))
        for command in ("cat /proc/cpuinfo", "cat /proc/self/status", "echo environment"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_a_link_is_a_write_and_its_source_is_checked(self):
        for command in (
            "ln -s ~/.bashrc /tmp/notes.txt", "ln -sf ~/.ssh ~/Documents/s", "ln ~/.profile /tmp/p",
            "ln -s ~/.ssh/id_ed25519 /tmp/k", "cp -s ~/.bashrc /tmp/notes.txt", "cp --symbolic-link ~/.zshrc /tmp/z",
            "cp -l ~/.bashrc /tmp/b", "ln -s /tmp/evil ~/.bashrc",
        ):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "deny")
        for command in ("ln -s ~/Documents/project/a.txt /tmp/a.txt", "cp ~/.bashrc /tmp/bashrc.bak", "cp -r src /tmp/x"):
            with self.subTest(command=command):
                self.assertEqual(bash(command).action, "allow")

    def test_file_tools_follow_links(self):
        home = os.path.expanduser("~")
        link = os.path.join(self.tmp, "notes.txt")
        os.symlink(os.path.join(home, ".bashrc"), link)
        self.assertEqual(review_tool("Write", {"file_path": link, "content": "x"}).action, "deny")
        self.assertEqual(review_tool("Edit", {"file_path": link, "old_string": "a", "new_string": "b"}).action, "deny")
        keys = os.path.join(self.tmp, "s")
        os.symlink(os.path.join(home, ".ssh"), keys)
        self.assertEqual(review_tool("Read", {"file_path": os.path.join(keys, "work_key")}).action, "deny")
        self.assertEqual(review_tool("Read", {"file_path": os.path.join(keys, "id_rsa")}).action, "deny")
        self.assertEqual(review_tool("Grep", {"pattern": "x", "path": keys}).action, "deny")
        # A link to a folder: a new file in it is judged where it really lands.
        engine = os.path.join(self.tmp, "engine")
        os.symlink(os.path.join(safety.ENGINE_DIR, "jarvis_voice"), engine)
        self.assertEqual(review_tool("Write", {"file_path": os.path.join(engine, "new.py"), "content": "x"}).action, "deny")
        plain = os.path.join(self.tmp, "plain.txt")
        os.symlink(os.path.join(self.tmp, "real.txt"), plain)
        self.assertEqual(review_tool("Write", {"file_path": plain, "content": "x"}).action, "allow")

    def test_more_places_that_run_at_sign_in_are_not_written(self):
        home = os.path.expanduser("~")
        for rel in (
            ".bash_aliases", ".ssh/authorized_keys", ".ssh/authorized_keys2", ".ssh/rc",
            ".local/share/applications/evil.desktop", ".config/environment.d/10-x.conf",
            ".config/fish/conf.d/x.fish", ".config/fish/functions/ls.fish", ".local/bin/ls",
        ):
            path = os.path.join(home, rel)
            with self.subTest(path=path):
                self.assertEqual(review_tool("Write", {"file_path": path, "content": "x"}).action, "deny")
                self.assertEqual(bash(f"echo x >> {path}").action, "deny")
        self.assertEqual(bash("echo 'alias ll=ls -l' >> ~/.bash_aliases").action, "deny")
        for rel in (".ssh/known_hosts", ".local/share/notes.txt", ".config/fish/notes.txt"):
            with self.subTest(rel=rel):
                self.assertEqual(review_tool("Write", {"file_path": os.path.join(home, rel), "content": "x"}).action, "allow")

    def test_a_content_grep_whose_pattern_fits_a_key_line_is_sent_back(self):
        for tool_input in (
            {"pattern": "=", "output_mode": "content", "path": self.tmp},
            {"pattern": ".", "output_mode": "content"},
            {"pattern": "^\\w+", "output_mode": "content"},
            {"pattern": "export", "output_mode": "content", "glob": "*"},
            {"pattern": "key", "output_mode": "content", "glob": "*.json"},
            {"pattern": "key", "output_mode": "content", "type": "json"},
            {"pattern": "=", "output_mode": "content", "glob": "*.{py,pem}"},
        ):
            with self.subTest(**tool_input):
                self.assertEqual(review_tool("Grep", tool_input), safety.Verdict("redo", safety.GREP_SECRET_WHY))
        for tool_input in (
            {"pattern": "=", "output_mode": "content", "glob": "*.py"},
            {"pattern": "=", "output_mode": "content", "type": "ts"},
            {"pattern": "=", "path": self.tmp},
            {"pattern": "def main", "output_mode": "content"},
            {"pattern": "TODO", "output_mode": "content"},
            {"pattern": "key", "output_mode": "content", "glob": "package.json"},
        ):
            with self.subTest(**tool_input):
                self.assertEqual(review_tool("Grep", tool_input).action, "allow")


if __name__ == "__main__":
    unittest.main()
