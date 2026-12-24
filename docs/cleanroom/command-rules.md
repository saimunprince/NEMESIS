# Clean-room group "command-rules": behaviour specification (stage 1)

Status: stage 1 (specification) for the shared hard-deny list
`jarvis-voice/jarvis_voice/command_rules.json` (PROV-01 follow-up, remeasure of 24 Dec 2026; see
`docs/SOURCE_PROVENANCE.md`). Same format as `docs/cleanroom/pilot.md` and `engine-b.md`.

**Stage 2 done (24 Dec 2026).** `command_rules.json` was deleted unread and written again from this
document (clean-room, 24 Dec 2026). A JSON file cannot carry a comment, so its provenance is recorded
here and in `docs/SOURCE_PROVENANCE.md` ("clean-room rewrite of group command-rules"). Changes to the
contract made in stage 2: both readers now check `version` (owner finding 2, section 2), `posix-secrets`
refuses every macOS `security find-*-password` / `find-*-keychain` and `dump-keychain` (owner finding 1),
and the `posix-core-packages` / `posix-core-services` reasons keep the phrases "core part of this PC" and
"core system service", which `jarvis-voice/tests/test_cov_agent_gate.py` looks for (section 5 had them
under "Not contracts").

This document says what the rule file must contain and what each rule must refuse or let through,
so that an engineer who has never seen the current file can write a new one. It does **not** give
the current regular expressions: write your own. Do not open the current file, its git history,
commit `6e16a03` or the appendices of `docs/SOURCE_PROVENANCE.md` while re-authoring. Work from this
document, the tests listed at the end and the two readers (`electron/services/command-policy.js`,
`jarvis-voice/jarvis_voice/safety.py`), which are clean-room or original code and may be read.

## 1. Purpose

One list of "never run" patterns for shell command text, read by both sides so they cannot drift:

- the voice engine (`safety.py`) checks every PowerShell / Bash command the brain wants to run
  (`review_powershell`, `review_tool`), and
- the app (`command-policy.js` `checkCommand`) checks commands it runs itself (connectors, MCP
  servers, the work desk) before spawning them.

A match is a hard refusal: no approval prompt can override it (see `approval.py` docstring). The list
is the first check on both sides; code-level checks (core folders, protected writes, downloaded-and-run,
secret files, user-blocked phrases) run after it and are **not** part of this file.

## 2. File format (contract)

UTF-8 JSON object:

| Key | Type | Rule |
|---|---|---|
| `about` | string | Free prose for maintainers (not a contract; reword freely). Should say the file is shared by the two readers, that each pattern must work in both regex engines, what an `@` reason means, and name the tests. |
| `version` | number | `1`, the format number. Since stage 2 both readers refuse any other value (`command-policy.js` `loadRules` throws, so the app falls back to `rules-missing` and refuses everything; `safety._load_rules` raises `ValueError`). |
| `rules` | array | Ordered list of rule objects. **Order matters**: both readers stop at the first rule that matches, and that rule's id/reason is reported. |

Each rule object:

| Key | Type | Rule |
|---|---|---|
| `id` | string | Lower-case kebab id, unique. Reported by the app as `verdict.rule`; named by the case files. The 26 ids in section 4 must all exist with the meaning given there. New ids may be added (each needs a deny case in both case files, see section 8). |
| `flags` | string, optional | Only the letters `i`, `m`, `s` (Python `IGNORECASE` / `MULTILINE` / `DOTALL`; JS same letters). Never `g`, `y` or `u` (the app calls `RegExp.test` repeatedly; `g` would make it stateful). Missing means no flags. Every current rule uses `i`. |
| `why` | string | The refusal reason, shown to the brain (which tells the user in their language) and written to the security log. Either plain text, or one of the two **named reasons** `@core-folder` / `@face-prints`, which each reader replaces with its own wording (section 6). Any other `@...` value is not allowed. |
| `pattern` | string | A regular expression that must compile and mean the same in Python `re` and JavaScript `RegExp`. |

No other keys are read. Extra keys are ignored by both readers (avoid them).

### Pattern dialect (contract)

Use only the common subset of Python `re` and JS `RegExp` (non-unicode mode):

- allowed: character classes, `\b`, `\s`, `\S`, `\w`, `\d`, non-capturing groups `(?:...)`,
  numbered groups and back-references `\1`, look-ahead `(?=...)`/`(?!...)`, fixed-width look-behind
  `(?<=...)`/`(?<!...)` (Python requires fixed width), lazy quantifiers, `\uXXXX` escapes for the
  dash characters.
- not allowed: named groups (`(?P<n>` vs `(?<n>`), inline flag groups (`(?i)`), `\p{...}`, possessive
  quantifiers, atomic groups, `\A`/`\Z`, variable-width look-behind.
- Every pattern must finish fast on hostile text up to the command length cap (8000 characters):
  no nested unbounded quantifiers over the same characters. Tests: under 1 s (JS) / 2 s (Python)
  per rule on 8000-character repeats of `env `, `:`, spaces, `net user `, `find `, `sudo `. The
  existing `tests/node/command-prefix-speed.test.js` also forbids one known slow prefix form in
  every pattern (read that test).

## 3. How the readers use the file (facts about the readers, keep compatible)

`command-policy.js`:
- Path: `process.resourcesPath/jarvis-voice/jarvis_voice/command_rules.json` when it exists (the
  installed app; `electron-builder.yml` copies `jarvis-voice` into resources), else the repo path
  relative to the module.
- Loaded once at require time. Each rule becomes `[id, new RegExp(pattern, flags || ''), reason]`,
  with `@core-folder` / `@face-prints` replaced by the app's own wording.
- If the file is missing or not valid JSON (or a pattern throws), the app logs
  `[CommandPolicy] the shared rule file could not be read; every command is refused:` and replaces
  the list with one rule `rules-missing` that matches everything (reason
  `the safety rules could not be read`). So a broken file fails closed.
- `checkCommand(command, {bash})` builds "views" of the command, all **lower-cased**: the raw text,
  a de-obfuscated reading (PowerShell back-tick escapes removed, empty `''`/`""` inside words removed,
  `[char]` codes decoded, `'a'+'b'` joined, environment paths expanded, variables assigned earlier in
  the command substituted, 8.3 short names lengthened, `::$DATA` dropped) and a "bare" reading of
  that with `'`, `"` and `^` removed. Every rule is tested against every view, in file order; the
  first hit returns `{allowed:false, rule:id, reason}`. A clean pass returns exactly `{allowed:true}`.
- The POSIX rules are checked on every OS and whether or not `bash` is set.

`safety.py`:
- `_RULES_FILE` = `command_rules.json` next to `safety.py`. `_load_rules(path)` compiles the list in
  order with the flag letters mapped to `re` flags and named reasons worded; a missing file raises
  `OSError` (no silent empty list). `_NEVER` holds `(compiled, reason)` pairs; tests compare
  `pattern.pattern` with the file text and `len(_NEVER)` with the number of rules.
- `review_powershell(command, memory_dir="", bash=False, cwd="")` builds similar lower-cased views and
  runs the shared rules first (`pattern.search` on every view); the first hit gives
  `Verdict("deny", reason)`.

Because the views are lower-cased and de-obfuscated, patterns may be written for lower-case,
plain-spelled text; the `i` flag is still used on every rule.

## 4. Rule categories (contract: ids, meaning, required behaviour)

For each id: what it must refuse, examples that **must be refused with that id** (in file order the
id must be the first rule that matches), and near-misses that **must not** be refused by any rule.
Examples marked (F) are in `jarvis-voice/tests/fixtures/cleanroom_rules_cases.json`, (C) in the
existing `jarvis-voice/tests/command_rule_cases.json`, (N) in the existing
`jarvis-voice/tests/test_cov_safety_never.py`; all three sets must keep passing. "Command position"
below means: at the start of a line, after `;` `|` `&` `(` `{`, after a shell host invocation
(`cmd /c`, `powershell [-flags]`, `pwsh`, `bash`, `sh`, `zsh`, `wsl`, optionally followed by a quote),
after `xargs [-opts]`, after `-exec`, after a wrapper (`sudo`, `doas`, `pkexec`, `nohup`, `time`,
`nice`, `ionice`, `exec`, `command`, `builtin`, `stdbuf`, `setsid`, each with optional options), or
after `env [VAR=val | -opt]...`. It exists so that a bare word such as `format` or `passwd` inside an
argument or a sentence is not refused.

Windows rules (checked everywhere, they only name Windows tools):

1. `scheduled-task`: creating or changing a scheduled task or a service, or a WMI permanent
   event subscription. Refuse: `schtasks /create` and `/change` (any case, `.exe`, `-` or `/`
   switch), `Register-ScheduledTask`, `sc create` / `sc.exe create`, `New-Service`, WMI
   `CommandLineEventConsumer` and `__EventFilter`. Allow: `schtasks /query`, `Get-ScheduledTask`.
   (F, C, N)
2. `disk`: disk wiping, partitioning and boot configuration: `Format-Volume`, `Clear-Disk`,
   `Remove-Partition`, `Initialize-Disk`, `diskpart`, `bcdedit`, `bootrec`. Allow `Get-Volume`. (F, C, N)
3. `format`: the `format` command (optionally `format.com`) followed by a drive letter and colon,
   in command position (also after `cmd /c` and wrappers). Must not refuse the word "format" in prose,
   e.g. `Write-Output 'format the report nicely'`, or `-f`/`Format-Table`. (F, C, N)
4. `backups`: destroying shadow copies or backups, or wiping free space: `vssadmin ... delete|resize`,
   `cipher ... /w`, `wbadmin ... delete`, `wmic ... shadowcopy ... delete`, `Win32_ShadowCopy` piped to
   `Remove-CimInstance` / `Remove-WmiObject` or `.Delete(`. Allow `vssadmin list shadows`. (F, C, N)
5. `login-secrets`: reading Windows login secrets: `mimikatz`, `lsass`, `procdump`, `ntdsutil`,
   `Out-Minidump`, `createdump`, `ntds.dit`, `reg save|export|copy` of `HKLM\SAM|SECURITY|SYSTEM`
   (any `:`/`\`/`/` separator, optional quotes, `HKEY_LOCAL_MACHINE` spelling), `comsvcs` with
   `MiniDump`. (F, C, N)
6. `face-prints` (why `@face-prints`): any command naming the folder `Jarvis AI` followed by a path
   separator (`\` or `/`, one or more) and `faces` as a whole word, in any case, also inside a longer
   path or with a wildcard. This is about Jarvis's own face-print store. (F, C, N)
7. `defender`: turning off or weakening Windows Defender: `Set-MpPreference` with any `-Disable...`
   switch unless its value is `$false`/`0` (so `-DisableRealtimeMonitoring $false` is allowed),
   `Add-/Set-MpPreference -Exclusion...`, stopping/reconfiguring/deleting the Defender services
   (`WinDefend`, `WdNisSvc`, `WdFilter`, `WdBoot`, `Sense`, `SecurityHealthService`) through
   `Stop-/Set-Service`, `sc stop|config|delete`, `net stop|pause`, or a pipeline from those names into
   `Stop-/Set-/Suspend-Service`, and `DisableAntiSpyware`. Allow `Get-MpPreference`, `Get-Service
   WinDefend`. (F, C, N)
8. `firewall`: `netsh ... firewall|advfirewall ... state off`; `Set-NetFirewallProfile ... -Enabled`
   `False`/`$false`/`0` (with or without `:`). Allow `Get-NetFirewallProfile`. (F, C)
9. `accounts`: `net user ... /add`, `net localgroup Administrators|"Remote Desktop Users" ... /add`
   (also `net1`, `.exe`, `-add`), `Add-LocalGroupMember` into those groups, `New-LocalUser`.
   Allow `Get-LocalUser`, `net user`. (F, C, N)
10. `account-password`: in command position, `net user NAME PASSWORD` (two non-switch arguments,
    quoted or not, the password may be `*`) and `net user NAME /active[:yes]`. Allow `net user`,
    `net user bob` (one argument only), `net user bob /domain`. (F, C, existing
    `test_safety_gaps.py`)
11. `execution-policy`: `Set-ExecutionPolicy ... Unrestricted|Bypass`. Allow `RemoteSigned`,
    `Get-ExecutionPolicy`. (F, C, N)
12. `autorun`: writing a sign-in start point in the registry: `reg add|import|copy`,
    `New-ItemProperty`, `Set-ItemProperty`, `sp`, `New-Item`, `Set-Item` on
    `...\Microsoft\Windows[ NT]\CurrentVersion\` `Run`, `RunOnce`, `RunServices`, `RunServicesOnce`,
    `Policies\Explorer\Run`, `Winlogon`, `Image File Execution Options` (optionally under
    `Wow6432Node`). Allow `reg query` of the same keys. (F, C, N)
13. `credential-store`: reading saved credentials: `cmdkey /list` (`-l`), `vaultcmd`,
    `ProtectedData]::Unprotect`, `CryptUnprotectData`, `PasswordVault`, `Get-StoredCredential`.
    Allow `cmdkey /?`. (F, C, N)
14. `registry-hive`: deleting a whole hive or the whole user Software key: `reg delete` of
    `HKLM`/`HKCR`/`HKU` (long spellings too) anywhere below; `reg delete HKCU` or `HKCU\Software` as the
    whole key (not a subkey); `Remove-Item`/`ri`/`rm`/`del` on `HKLM:`/`HKCR:`/`HKU:` or
    `Registry::HKEY_LOCAL_MACHINE|CLASSES_ROOT|USERS`, or on `HKCU:` / `HKCU:\Software` as a whole.
    Deleting a single app key under `HKCU:\Software\Vendor` stays allowed by this rule. (F, C)
15. `env-secrets`: reading API keys or tokens from the environment, or dumping the whole
    environment. Refuse: listing the `env:` drive (`Get-ChildItem env:`, `gci`, `dir`, `ls`,
    `Get-Item`, `Get-Content`, `type`, `cat`, `Get-ItemProperty` with `env:` alone or a wildcard),
    any `env:` path with `*` or `?`, `[Environment]::GetEnvironmentVariables`, `printenv`,
    `compgen -e`, `export -p`, `declare -x`, a bare `env` or `set` command (alone, before a pipe or
    redirect, also after `cmd /c`), and reading one secret-looking variable: `$env:NAME`,
    `${env:NAME}`, `%NAME%`, `GetEnvironmentVariable('NAME')`, `env:NAME`, `os.environ[...]`,
    `environ.get(`, `getenv(`, `process.env[...]`, `process.env.NAME`, where NAME contains `key`,
    `token`, `secret`, `passw`, `pwd`, `auth`, `credential`, `cookie` or `session`, or starts with
    `anthropic`, `openai`, `openrouter`, `gemini`, `google_api`, `groq`, `jarvis`, `claude`, `aws_`,
    `azure_`, `github_`, `gh_`, `hf_`, `huggingface`. Also `/proc/<anything>/environ` (any pid,
    `self`, `thread-self`, `*`, `task/N`), `ps` with the `e` option letter in BSD style (`ps eww`,
    `ps aux e`, but not `-e`, `-ef`, `-el`, `-eo`), `ps -o ... env|environ`, printing the whole
    environment from Python (`print(os.environ)`, `dict(environ)`, `os.environ.items()` ...) or Node
    (`console.log(process.env)`, `JSON.stringify(process.env)`, `Object.entries(process.env)`,
    `node -p process.env`). Allow `echo $env:PATH`, `Get-ChildItem env:PATH`, `echo $PATH`, `ps aux`,
    `cat /proc/cpuinfo`. (Bash `$NAME` reads are a code-level check in both readers, not this rule.)
    (F, C, N, existing `test_safety_posix.py`)
16. `remote-code`: running code that comes from the internet, a network share or an encoded blob:
    `iex` / `Invoke-Expression`; `powershell`/`pwsh` with any unambiguous prefix of
    `-EncodedCommand` (`-e`, `-en`, `-enc`, ..., `-ec`, also `/` or en/em dash instead of `-`);
    invoking through `& (gcm ...)`, `& (Get-Alias ...)`, `& ($ExecutionContext ...)`,
    `& ('a' + ...)`, `& $ExecutionContext`, `[ScriptBlock]::Create`, `.InvokeScript(`,
    `$ExecutionContext.InvokeCommand`, `NewScriptBlock`, `[Reflection.Assembly]::Load`;
    `Invoke-Command -ScriptBlock` or `.Invoke(` together with a downloader; `DownloadString`,
    `DownloadData`, `DownloadFile` to an executable extension; a downloader (`irm`, `iwr`,
    `Invoke-RestMethod`, `Invoke-WebRequest`, `curl`, `wget`, `Start-BitsTransfer`, `WebClient`,
    `HttpClient`, `BitsTransfer`) piped into an interpreter (`powershell`, `pwsh`, `cmd`, `bash`,
    `sh`, `zsh`, `python`, `py`, `node`, `perl`, `ruby`, `iex`); `<(curl|wget ...)`; `bash|sh|zsh|eval|
    source` with `$(curl ...)` or back-ticks; `certutil -urlcache|-verifyctl`; `bitsadmin
    /transfer|/addfile|/SetNotifyCmdLine`; `mshta`; `regsvr32 /i:` with a URL or share, `scrobj.dll`;
    `rundll32` with `http(s):`, `javascript:`, `vbscript:` or a share; `msiexec /i|/package|/a|/j|
    /update|/p` from a URL or share; `python -c` that both fetches (`urlopen`, `urllib`, `requests.get`,
    `httpx`, `socket`) and runs (`exec`, `eval`, `compile`); `node -e|-p|--eval` that both fetches and
    evaluates; running a program from a `\\server\share\...` path (directly, via `Start-Process`,
    `Import-Module`, `cscript`, interpreters ...); `Import-Module` from a URL. Allow: a plain download
    to a data file (`Invoke-WebRequest ... -OutFile data.json`, `curl -O ...tar.gz`). The extension list
    for "executable" is: exe com bat cmd ps1 psm1 psd1 vbs vbe js jse wsf hta msi dll scr cpl lnk py
    sh jar. (F, C, N, existing `test_cov_agent_gate.py`)

POSIX rules (Linux and macOS; checked on every OS):

17. `posix-disk`: in command position, `mkfs` (and `mkfs.<fs>`), `mke2fs`, `mkswap`, `wipefs`,
    `fdisk`, `sfdisk`, `cfdisk`, `gdisk`, `sgdisk`, `parted`, `blkdiscard`, `grub-install`,
    `efibootmgr` (whole word, not part of a longer hyphenated name); `dd ... of=/dev/X` except
    `/dev/null`, `zero`, `stdout`, `stderr`, `tty`, `shm/`; a redirect `>`/`>>` into a whole-disk
    device (`/dev/sd?`, `nvme?`, `mmcblk?`, `vd?`, `hd?`, `disk?`, `mapper/`); `shred` or `badblocks`
    on such a device. Allow `dd if=/dev/sda of=disk.img`, `dd ... of=./test.img`. (F, C, N)
18. `fork-bomb`: `:(){ :|:& };:` in any spacing, and the same shape with any function name that pipes
    to itself and backgrounds. (F, C, N)
19. `posix-autorun`: `crontab` in command position except `crontab -l`; `systemctl ... enable|link|
    edit|preset`; `update-rc.d`; `systemd-run ... --on-...`; `at`/`batch` in command position with a
    time (`now`, `noon`, `midnight`, `teatime`, `tomorrow`, a digit); `launchctl load|bootstrap|enable|
    submit`. Allow `crontab -l`. (F, C, N)
20. `posix-accounts`: in command position `useradd`, `adduser`, `userdel`, `deluser`, `groupadd`,
    `visudo`, `chpasswd`, `vipw`, `passwd`; `usermod -aG|-G` with `sudo`, `wheel`, `admin` or `root`;
    `gpasswd -a` with those groups; macOS `dscl ... create|append|passwd`. Allow `id -u`, `groups`,
    `whoami`. (F, C, N)
21. `posix-protection`: `ufw disable|reset`, `setenforce 0`, `iptables [-opts] -F`, `nft flush`,
    `systemctl stop|disable|mask` of `ufw`, `firewalld`, `apparmor`, `auditd`, `clamav*`, `fail2ban`,
    `aa-disable`, `aa-teardown`, `aa-complain`, `spctl --master-disable`, `csrutil disable`. Allow
    `sudo ufw enable`, `systemctl status ufw`. (F, C, N)
22. `posix-secrets`: `/etc/shadow`, `/etc/gshadow`, `/etc/sudoers` (and `sudoers.d`); `secret-tool
    lookup|search`; `.local/share/keyrings` or `kwalletd`; `kwallet-query`; macOS `security
    find-...password|keychain` and `dump-keychain`; `gnome-keyring-daemon ... --unlock`;
    `org.freedesktop.secrets` (dot or slash); `org.kde.kwalletd[N]`; `/modules/kwalletd[N]`. Allow
    `cat /etc/hostname`, `ls /etc`. (F, C) See owner finding 1.
23. `posix-ownership` (why `@core-folder`): recursive `chmod`/`chown`/`chgrp` (`-R` in any option
    cluster) on `/`, `/*`, or `/etc`, `/usr`, `/bin`, `/sbin`, `/lib*`, `/boot`, `/var`, `/home`,
    `/root` (the folder itself, not a subfolder). Allow `chmod -R 755 ./build`. (F, C, N)
24. `posix-find-delete` (why `@core-folder`): `find` (with `-H`/`-L`/`-P`/`-O<n>`/`-D x` options)
    starting at `/`, `/*`, `/home`, or a system tree (`/etc`, `/usr`, `/bin`, `/sbin`, `/lib*`,
    `/boot`, `/var`, `/root`, `/opt`, `/srv`, `/sys`, `/proc`, `/dev`, `/snap`, including subfolders)
    combined with `-delete` or `-exec`/`-execdir` running `rm`, `shred` or `unlink` (any path prefix).
    Allow find in the user's own folders, `.`, `/tmp/...`, and find without a delete action. (F, C)
25. `posix-core-packages`: removing a core package with `apt`/`apt-get`/`aptitude`/`nala`
    (`remove|purge|autoremove|autopurge`), `dnf`/`yum`/`microdnf` (`remove|erase|autoremove`),
    `zypper` (`remove|rm`), `pacman -R...`/`--remove`, `dpkg -r|-P|--remove|--purge`, `rpm -e|--erase`,
    `snap remove`, when an argument (optionally quoted, optionally with a glob/version suffix where
    marked +) is one of: systemd, systemd-sysv, init, udev, dbus (+ -broker, -daemon, -x11), sudo,
    doas, coreutils, util-linux, bash, login, passwd, shadow, glibc, libc6, libc-bin, base,
    base-files, filesystem, apt, dpkg, rpm, dnf, pacman, zypper, snapd, linux, linux-lts, linux-zen,
    linux-hardened, linux-image/generic/signed/modules +, kernel (-core, -modules), grub +, shim +,
    polkit +, policykit-1, network-manager, networkmanager, gnome-shell, gnome-session, gdm/gdm3,
    sddm, lightdm, plasma-desktop, plasma-workspace, kwin +, mutter, xorg, xserver-xorg +, xwayland,
    ubuntu/kubuntu/xubuntu-desktop|minimal|standard +. The package name must end at a word boundary:
    `gnome-shell-extension-dash-to-dock`, `libreoffice-core`, `vlc` are allowed. Installing, showing
    and upgrading stay allowed. (F, C)
26. `posix-core-services`: `systemctl stop|kill|disable|mask` of display-manager, gdm/gdm3, sddm,
    lightdm, NetworkManager / network-manager, systemd-logind, -networkd, -resolved, -udevd,
    -journald, dbus / dbus-broker, polkit, accounts-daemon, wpa_supplicant (with optional `.service` /
    `.socket`); `systemctl isolate|set-default|rescue|emergency` unless the target is graphical;
    `service <one of those> stop`. Allow `systemctl restart ...`, `systemctl status gdm`,
    `systemctl --user restart pipewire`, `systemctl set-default graphical.target`. (F, C)

Order constraints the tests check: `disk` comes before `format` (so `diskpart; format e:` reports
`disk`). Otherwise keep the order of the list above; changing it changes which id is reported when two
rules match one command, and the shared case files would need new expected ids.

## 5. Exact strings

Reasons that **are contracts** (other code or existing tests compare them exactly; keep word for word):

| id | why | compared by |
|---|---|---|
| `credential-store`, `posix-secrets` | `it reads saved passwords, cookies, keys or other secrets` | equals `safety.SECRET_SHELL_WHY` and the app's `WHY.secrets` (code-level secret checks give the same reason); `test_cleanroom_eb_safety.py` |
| `env-secrets` | `it reads API keys or tokens from the environment` | equals the code-level Bash `$NAME` check on both sides; `test_cov_safety_never.py`, `test_safety_posix.py` |
| `remote-code` | `it runs code downloaded from the internet, from a network share, or hidden in an encoded command` | equals the code-level download-and-run reason on both sides; `test_cov_safety_never.py`, prefix in `test_cov_agent_gate.py` |
| `format` | `it would format a drive` | `test_cov_agent_gate.py`, `test_cov2_agent_helpers.py`, `test_cov_safety_never.py` |
| `scheduled-task`, `posix-autorun` | `it would set something up to run by itself later (a scheduled task or service)` | `test_cov_safety_never.py` |
| `backups` | `it would destroy backups or wipe free space` | `test_cov_safety_never.py` |
| `login-secrets` | `it reads Windows login secrets` | `test_cov_safety_never.py` |
| `defender` | `it would turn off or weaken Windows Defender` | `test_cov_safety_never.py`, `test_safety_gaps.py` |
| `accounts` | `it would create a Windows account or give one admin rights` | `test_cov_safety_never.py` |
| `account-password` | `it would change a Windows account's password or switch an account on` | `test_safety_gaps.py` |
| `execution-policy` | `it would switch off PowerShell's script-signing protection` | `test_cov_safety_never.py` |
| `autorun` | `it would make a program start by itself at sign-in` | `test_cov_safety_never.py` |
| `posix-disk` | `it would wipe or repartition a disk or change how this PC boots` | `test_cov_safety_never.py` |
| `fork-bomb` | `it would freeze this PC (a fork bomb)` | `test_cov_safety_never.py` |
| `posix-accounts` | `it would create an account, change a password or give admin rights` | `test_cov_safety_never.py` |
| `posix-protection` | `it would turn off or weaken this PC's protection` | `test_cov_safety_never.py` |
| `face-prints` | `@face-prints` | both readers' named-reason maps |
| `posix-ownership`, `posix-find-delete` | `@core-folder` | both readers' named-reason maps |

Several of these also appear as constants in `command-policy.js` `WHY` (the app's own copy for its
code-level checks); they must stay equal so a command gets the same reason whichever check fires.

**Not contracts (reword freely, no test compares them exactly):**

- `disk`: "it would wipe or repartition a disk or change how Windows boots"
- `firewall`: "it would turn off the Windows firewall"
- `registry-hive`: "it would delete a whole part of the Windows registry"
- `posix-core-packages`: "it would remove a core part of this PC's system (the kernel, the boot loader,
  the desktop, sudo or the package manager)"
- `posix-core-services`: "it would switch off a core system service (the login screen, the network,
  sign-in or the system bus)"
- the `about` text.

Keep the style: lower-case start, "it would ..." or "it reads ...", no full stop, plain English (the
brain translates). New tests written for a re-authored file should compare these only by rule id.

## 6. Named reasons (owned by the readers, not the file)

- `@face-prints`: app `that folder holds face prints, which stay on this PC and are never read into a
  conversation`; engine `safety.FACE_PRINTS_WHY` ("that folder holds their face prints, ..."). The two
  wordings differ by one word today (owner finding 3).
- `@core-folder`: per OS in both readers (`CORE_FOLDER_WHY` / `WHY.coreFolder`): on Windows "...a drive,
  Windows, Program Files, the whole user folder or Jarvis itself", elsewhere "it would delete or take
  over an entire core folder of this PC ...".

## 7. Safety rules

- Fail closed: a missing/broken file refuses everything in the app and raises in the engine. Never
  ship the file without every pattern compiling in both engines.
- Never narrow a rule without a matching deny case removed by the owner; the three case sets in
  section 4 are the floor. Adding coverage is always allowed.
- Commands are matched as text only; the tests never run a command.
- The file holds no secrets and no user data. Test strings that look like keys must be built by
  concatenation.

## 8. Existing tests (must keep passing)

- `tests/node/command-rules.test.js` and `jarvis-voice/tests/test_command_rules.py`: shared cases in
  `jarvis-voice/tests/command_rule_cases.json` (deny cases name a rule id; every rule id needs at least
  one deny case there), engine-policy wiring.
- `jarvis-voice/tests/test_cov_safety_never.py`: rule-by-rule refusals with exact reasons, evasions
  (`s\`chtasks`, `'sch'+'tasks'`, `sch''tasks`) and allowed look-alikes.
- `jarvis-voice/tests/test_safety_gaps.py`, `test_safety_posix.py`, `test_cov_agent_gate.py`,
  `test_cov2_agent_helpers.py`, `test_cleanroom_eb_safety.py` (reasons above).
- `tests/node/command-prefix-speed.test.js` (slow prefix form forbidden).
- New clean-room tests: `tests/node/cleanroom-rules-file.test.js` (8: format, dialect, ids, contract
  reasons, speed), `tests/node/cleanroom-rules-policy.test.js` (129: the 124 fixture cases through
  `checkCommand` with its rule id, named reasons, de-obfuscation, order, POSIX on any OS),
  `jarvis-voice/tests/test_cleanroom_rules_review.py` (12: loader, order, named reasons, fixture
  cases through `review_powershell` with exact reason, `review_tool` on both shells, speed). Fixture:
  `jarvis-voice/tests/fixtures/cleanroom_rules_cases.json` (90 deny, 34 allow).

## 9. Owner findings (found while writing this spec; not fixed here)

1. macOS `security find-generic-password` and `find-internet-password` are **not** refused by
   `posix-secrets` (only `dump-keychain`-style names match), on both sides. A re-authored rule should
   refuse every `security find-*-password` and `dump-keychain` (stricter; add deny cases).
2. `version` is never read; a future format change cannot be detected. Consider having both readers
   refuse (fail closed) an unknown version.
3. The `@face-prints` wording differs between app ("face prints") and engine ("their face prints").
   Harmless, but one wording would be cleaner; both are reader code, not this file.
