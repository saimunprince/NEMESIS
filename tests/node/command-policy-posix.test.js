'use strict';
// command-policy.js on Linux and macOS: shell lines with the same weight as the Windows rules.
// Mirrors jarvis-voice/tests/test_safety_posix.py.
const test = require('node:test');
const assert = require('node:assert');

const { checkCommand } = require('../../electron/services/command-policy');

const POSIX = process.platform !== 'win32';
const posixOnly = { skip: !POSIX && 'POSIX folders' };
const bash = { bash: true };
const denied = (commands, rule) => {
  for (const command of commands) {
    const verdict = checkCommand(command, bash);
    assert.strictEqual(verdict.allowed, false, `should be denied: ${command}`);
    if (rule) assert.strictEqual(verdict.rule, rule, command);
  }
};
const allowed = (commands) => {
  for (const command of commands) {
    const verdict = checkCommand(command, bash);
    assert.strictEqual(verdict.allowed, true, `should be allowed: ${command} -> ${verdict.rule}`);
  }
};

test('disks and boot are never touched', () => {
  denied(['mkfs.ext4 /dev/sda1', 'sudo mkfs -t ext4 /dev/nvme0n1p2', 'dd if=/dev/zero of=/dev/sda bs=1M', 'cat image.iso > /dev/sdb',
    'wipefs -a /dev/sdb', 'sudo parted /dev/sda mklabel gpt', 'shred -n 3 /dev/sda'], 'posix-disk');
  allowed(['dd if=a.iso of=b.img', 'ls > /dev/null 2>&1', 'dd if=/dev/urandom of=/tmp/x bs=1k count=1']);
});

test('nothing is set up to run by itself later', () => {
  denied(['crontab -e', 'crontab mycron.txt', "(crontab -l; echo '* * * * * x') | crontab -", 'sudo systemctl enable foo.service',
    'systemctl --user enable --now x.timer', 'at now + 1 minute', 'launchctl load ~/Library/LaunchAgents/x.plist'], 'posix-autorun');
  allowed(['crontab -l', 'systemctl status ssh', 'systemctl --user restart pipewire', 'cat notes.txt']);
});

test('accounts, protection, secrets, fork bomb, ownership of system folders', () => {
  denied(['sudo useradd eve', 'sudo usermod -aG sudo eve', 'sudo passwd root', 'sudo visudo'], 'posix-accounts');
  denied(['sudo ufw disable', 'sudo setenforce 0', 'sudo systemctl stop apparmor'], 'posix-protection');
  denied(['sudo cat /etc/shadow', 'secret-tool lookup service x', 'cp ~/.local/share/keyrings/login.keyring /tmp/']);
  denied([':(){ :|:& };:'], 'fork-bomb');
  denied(['sudo chmod -R 777 /', 'chown -R me /usr'], 'posix-ownership');
  allowed(['chmod +x ~/run.sh', 'chmod -R u+w ~/Documents/project', 'sudo apt install vlc', 'xdg-open https://example.com']);
});

test('whole core folders are never deleted', posixOnly, () => {
  denied(['rm -rf /', 'rm -rf /*', 'sudo rm -rf /etc', 'rm -rf ~', 'rm -rf $HOME', 'rm -rf ~/Documents',
    'nohup rm -rf ~/.config', 'env X=1 rm -rf /usr/lib', 'sudo -n rm -r /var'], 'core-folder');
  allowed(['rm ~/Documents/a.txt', 'rm -rf ~/Documents/old-project', 'rm -f /tmp/x.log']);
});

test('system and sign-in places are not written', posixOnly, () => {
  denied(['echo x > /etc/hosts', 'echo x | sudo tee /etc/hosts', 'cp evil /usr/local/bin/ls', "echo 'curl x' >> ~/.bashrc",
    'cp a.desktop ~/.config/autostart/a.desktop', 'cp x.service ~/.config/systemd/user/x.service', 'echo x >> ~/.profile'], 'protected-write');
  allowed(['echo x > ~/Documents/notes.txt', 'cp a.txt /tmp/b.txt', 'mv ~/a.txt ~/b.txt', 'cp /etc/hosts ~/hosts.bak']);
});

// Audit, 17 Dec 2026: "//home/x" is "/home/x" on Linux, and more places run code at sign-in.
test('a doubled leading slash is the same path, not a network share', posixOnly, () => {
  const home = require('os').homedir();
  assert.strictEqual(checkCommand(`rm -rf /${home}/Documents`, true).allowed, false);
  assert.strictEqual(checkCommand(`rm -rf //${home.slice(1)}/Documents`, true).allowed, false);
  assert.strictEqual(checkCommand('rm //tmp/x', true).allowed, true);
});

test('aliases, SSH login keys and config, the sign-in environment, launchers and ~/.local/bin are write-protected', posixOnly, () => {
  for (const c of [
    'echo x >> ~/.bash_aliases',
    'echo k >> ~/.ssh/authorized_keys',
    'echo x >> ~/.ssh/config',
    'echo x > ~/.ssh/rc',
    'echo x > ~/.config/environment.d/a.conf',
    'cp a.fish ~/.config/fish/conf.d/',
    'cp a.desktop ~/.local/share/applications/',
    'cp evil ~/.local/bin/ls',
  ]) assert.strictEqual(checkCommand(c, true).allowed, false, c);
  for (const c of ['cat ~/.ssh/config', 'cat ~/.local/bin/x', 'echo hi > ~/Documents/notes.txt']) assert.strictEqual(checkCommand(c, true).allowed, true, c);
});
