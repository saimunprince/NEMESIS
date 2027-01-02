# Installation and distribution final report (production readiness, mission 8)

Date: 26 Dec 2026. Branch: `production-readiness-final` (base 7ea39b6). Read: `electron-builder.yml`,
`build/installer.nsh`, `tools/prepare-dist.js`, `tools/check-package.js`, `tools/setup-runtimes.js`,
`tools/fetch-offline-models.js`, `tools/build-linux.js`, `tools/build-mac.js`,
`electron/services/addons/*`, `electron/services/update-signature.js`, README "Uninstall".
No installer was built for this report.

## Verdict

Packaging is well-structured and guarded (content check, licence check, fuses, asar integrity,
consent-gated downloads, a signed-update gate). It is **not ready for public distribution**: every
build is **unsigned**, there is **no updater**, and **no clean-machine install has been run** on any
system.

## 1. Targets

| System | Target | Built here | Clean-machine run |
|---|---|---|---|
| Windows 10/11 x64 | NSIS, per-user, choose folder, desktop + Start menu shortcuts, EULA page | Yes, by hand on the Windows 11 dev PC (last: `Jarvis-Setup-1.0.0.exe`, 23 Dec) | **Not run** (dev PC only) |
| Ubuntu / Debian x64 | `.deb` (xz) and `.tar.gz` | CI `package` job builds the unpacked folder only | **Not run** |
| Pop!_OS | same `.deb` | earlier hand builds (16 Dec) | **Not run** for this branch |
| Arch | `pacman` target (`pnpm dist:arch`) and `packaging/arch/PKGBUILD` | Never built | **Not run** |
| macOS 13+ Apple Silicon | `.dmg` arm64 (`pnpm dist:mac`, on a Mac only) | Never built | **Not run** |

AppImage is deliberately not offered (needs libfuse2, missing on current Ubuntu).

## 2. Runtimes and models

- **Bundled in the installer**: Electron; a real copy of CPython 3.11 (`prepare-dist.js` stages it and
  refuses a venv link, INS-06); the voice, computer and wake venvs; the Chrome and GNOME extensions;
  legal texts and generated third-party notices. Linux venv `bin/python` links are left out; the app
  builds its own stand-in venvs under `~/.local/state/jarvis/venvs`.
- **Not bundled, fetched only on consent**: the Claude Code CLI (brain), the offline speech pack
  (sherpa-onnx and the voices / wake-word model) and the larger Whisper ears. `addons:install`
  refuses without `consent: true` from the card that shows the terms; Local-only mode refuses every
  download; downloads are https-only to an allow-list of hosts and checked against pinned sha256 /
  sha512 (CLI `INTEGRITY` for version 2.1.318; model hashes after extraction). The installer filter
  removes `models/**`, sherpa-onnx and the SDK's `_bundled/` CLI, and `check-package.js` fails a
  package that still holds any of them.
- `tools/fetch-offline-models.js` is a developer tool (pinned hashes, `--verify`); it is not in the
  package.

## 3. Uninstall

- **Windows**: `build/installer.nsh` `customUnInstall` removes the `\Jarvis\reminder-*` scheduled
  tasks and the start-with-Windows Run / StartupApproved values, and skips that on an update
  (`--updated`). `deleteAppDataOnUninstall: false`: user data (`%APPDATA%\jarvis`, which also holds
  downloaded add-ons, and `Documents\Jarvis Data`) is kept. There is **no option in the uninstaller
  to remove data**; README tells the user which folders to delete by hand. Not checked on a real
  uninstall (INS-01 open).
- **Linux / macOS**: the package manager cannot reach the home folder; README lists the manual
  commands (systemd user timers, autostart entry, GNOME extension, helper venvs). Not run.

## 4. Upgrade path

- No auto-update (`publish: null`, no `autoUpdater`). Upgrading means running a newer installer over
  the old one. NSIS runs the old uninstaller with `--updated`, which keeps reminders, startup entry
  and data. The data folder name is fixed (`jarvis`, `USER_DATA_NAME` in `electron/main.js`) and a
  legacy-profile migration runs at start, so data survives a rename of the product.
- Same app id (`com.jarvis.desktop`) across builds. Version is `1.0.0`; there has been no second
  release to test an upgrade from. **Upgrade over an older install: not run.**

## 5. Signing

- **Windows: unsigned.** No certificate, no signing config. Checked: `Get-AuthenticodeSignature` on
  the 23 Dec `Jarvis-Setup-1.0.0.exe` and `win-unpacked\Jarvis.exe` returns `NotSigned`. SmartScreen
  will warn every user.
- **macOS: unsigned** unless `CSC_LINK`/`CSC_NAME` and the Apple notarisation variables are set on
  the build Mac; `tools/build-mac.js` prints "UNSIGNED build" and signs ad hoc. No certificate exists.
- **Linux: unsigned** `.deb` / `.tar.gz`, no repository or GPG key.
- Electron fuses are set (`runAsNode` off, asar integrity validation, only load from asar, no
  NODE_OPTIONS / inspect).

## 6. Update security

`electron/services/update-signature.js` is the gate any future updater must pass: Ed25519 signature
over a manifest, key built into the app, file name + size + SHA-512 checked on a private copy, no
downgrade. `RELEASE_KEYS` is empty, so every update is refused (`no_key`) until the owner makes a
release key. With no updater wired in, this is a verifier only. Owner decision: certificate and
release key.

## 7. Package check

`node tools/check-package.js C:\ai-agent\NEMESIS\release\win-unpacked` (the 23 Dec Windows build
from the main checkout, not a build of this branch): "no development tools and no licence problems
found in the package", 3321 asar entries. The tool's own tests (`tests/node/ci-config.test.js`) pass.
CI runs the same check on a Linux unpacked build each push (`package` job, green).

## 8. Not verified

- Any install, first start, upgrade or uninstall on a clean machine: Windows 11 (only the dev PC,
  which has the developer's runtimes and profile), Ubuntu, Pop!_OS, Arch and macOS are **not run**.
- The NSIS uninstall step (tasks and Run value removal) on a real uninstall.
- Add-on downloads from the real publishers in a packaged build on a clean profile.
- A build of this branch: the installer is to be built by the coordinator.

---

## Round 3 update, 30 December 2026

What is new is evidence from clean machines that are not the dev PC: GitHub's hosted runners. No
installer was run or installed anywhere; that stays a hand test.

| Platform | What actually happened | Evidence | Status |
|---|---|---|---|
| Windows (hosted runner, clean) | `pnpm install --frozen-lockfile`, the four Python runtimes built, `pnpm dist --publish never` built the NSIS installer, `tools/check-package.js release/win-unpacked` passed | CI run 52690990314, job "Windows installer build check" | Builds on a clean machine. Unsigned. Not installed, not started |
| Windows 11 (dev PC) | Fresh clone on another drive: install with and without scripts, native-module check under Electron, full Node suite, new Python runtimes, voice suite | CI_CD_FINAL_REPORT.md, round 3 | Dev build verified from a clean checkout |
| Ubuntu (hosted runner) | Unpacked package built and checked; the app started once under a virtual display (smoke run, screenshot kept); all suites | same run, jobs "Package build check", "Electron smoke run", "Linux" | Starts and builds. No `.deb`/AppImage installed; no real desktop session |
| Arch (container) | Build and all suites as an ordinary user | same run, job "Arch Linux" | Builds and tests. Not installed, not started |
| Pop!_OS, Debian | Nothing run in this round | - | Not verified (Pop!_OS: the owner's own run of 27 to 30 December is in the earlier sections) |
| macOS | Nothing run; the workflow is manual and was never started | - | Not verified |

On the dev PC the installer was rebuilt from this branch at `e411cc81` (`pnpm dist --publish never`,
then `node tools/check-package.js release/win-unpacked`): `release/Jarvis-Setup-1.0.0.exe`,
373 205 355 bytes, SHA-256 `6af0eb437c9a4067faf5042c4d6d49e8573a9bb74df9ebbcbaa8f36f9c7989e0`, unsigned,
3374 asar entries, no development tools, no licence problems, the interface and the cockpit inside.
It was not run and not installed (the packaged app would use the real profile on this PC).

Fixed this round, install side: the install step no longer needs a C++ compiler on Windows
(`better-sqlite3` was being rebuilt from source although its prebuilt binary is what loads).

Unchanged and still open: code signing (no certificate), the update mechanism (no updater; unsigned
updates are refused), clean-machine install, upgrade over an older version, uninstall with and
without keeping user data, and first start on a PC that never had the Python runtimes. None of these
can be closed without a certificate or a second machine.

## Round 4 update, 2 January 2027

Detail: ROUND_4_FINAL_VALIDATION.md, section 5.

- **Rebuilt** at `884dd333`: `release/Jarvis-Setup-1.0.0.exe`, 373,244,824 bytes, SHA-256 `06daa2300fa051dc1104dbe4679b0b67c151f9425b6585d7e6b286f0ba16d177`, unsigned. Package check passed (3376 archive entries). GitHub's Windows installer job built it on the same commit.
- **Checked without installing:** the packaged Python engine was copied to another drive, its environment pointed there as the app does on first start, and its modules loaded with the packaged Python 3.11.16; the packaged database binding opened, wrote and read a new database; the packaged engine settings have the outbound guard and the screen-picture question on; the uninstaller keeps user data (`deleteAppDataOnUninstall: false`) and removes only the app's reminder tasks and its start-with-Windows entry.
- **Still not done, and why:** install, first start, upgrade and uninstall on a clean Windows. This PC has no Windows Sandbox, no hypervisor, no virtual machine tool, and installing here would put the app beside the owner's real profile. No clean-machine installation is claimed for any platform. Upgrade cannot be tested at all yet: there is no update channel and no second version.
- **New in what gets installed:** the phone link's private key is kept in the OS secure store (`phone-key.json`); a profile from an earlier build moves its key there the first time the phone link starts, keeping the same certificate.
