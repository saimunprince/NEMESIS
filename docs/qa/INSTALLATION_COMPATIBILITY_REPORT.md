# Installation and Compatibility Report

Final QA, phase 10. Written 22 Dec 2026 on branch `final-qa` (from `main` at `123d69d`). Evidence: [TEST_EVIDENCE/install-license-release-2026-12-22.md](TEST_EVIDENCE/install-license-release-2026-12-22.md) (E1 to E12).

Nothing was built or installed for this report, and no packaged app was run. It is a reading of the build configuration and the code, plus the run records already in the repository. Every result is labelled:

| Label | Meaning here |
|---|---|
| PASS | Checked on this branch and it does what it should. |
| FAIL | Checked on this branch and it is wrong or missing. |
| BLOCKED | Needs a person, a device, a second PC or a decision before it can be checked. |
| SIMULATED | Only checked with tests, fakes or a dry run. |
| N/A | Does not apply. |

## 1. In one paragraph

The app can be packaged for Windows (an NSIS installer), Linux (a `.deb` and a `.tar.gz`), Arch (a pacman package) and macOS (dmg and zip). Only two packaged builds have ever been run, and neither was from the current code: a Windows build on the development PC on 2 Dec 2026, and a Linux build on a Pop!_OS 26.04 PC on 16 Dec 2026. No installer has ever been tried on a clean PC, and no upgrade or uninstall has ever been tried. The installer carries everything the app needs (Python, the voice engine, the speech models), so the first start downloads nothing large. Uninstalling leaves the user's data on the PC on purpose, and also leaves a few things behind that nobody chose (section 6).

## 2. What the installer contains

Read from `electron-builder.yml` and `package.json`.

| Part | Where it ends up | Notes |
|---|---|---|
| The app (Electron 45.6.0) | `app.asar` | Code from `electron/`, the built interface `dist/`, the phone page `phone/`. Electron fuses are on (no "run as Node", no inspector, asar integrity check). |
| Voice engine code | `resources/jarvis-voice` | Shipped without its `tests/` folder, `.pytest_cache` and requirement files since the cleanup of 22 Dec 2026 (INS-10, fixed). When this audit was written they shipped (E9). |
| Screen helper code | `resources/jarvis-computer` | The screen helper scripts only; the old Agent S3 sidecar, its tests and requirement files left with the cleanup of 22 Dec 2026 (INS-10, fixed). |
| Python 3.11 | `resources/python-runtime` | Copied by `tools/prepare-dist.js` from the build PC's Python. |
| Three Python environments | `resources/voice-runtime`, `computer-runtime`, `wake-runtime` | Built by `pnpm engines:setup` on the build PC. The voice one also holds Anthropic's `claude.exe` (342 MB). |
| Offline speech models | `resources/voice-runtime/models/offline` | Whisper base and small, Silero VAD, the English and Bangla voices, the wake-word model. The two People models (speaker print, meeting segmentation) are filtered out (`tests/node/people-models-not-shipped.test.js`, PASS in E4). |
| Chrome extension | `resources/jarvis-chrome` | The user loads it by hand in `chrome://extensions` (developer mode). |
| GNOME wallpaper extension | `resources/gnome-wallpaper` | Copied into the user's home folder when used. |
| Wake word script | `resources/` | The six unused videos listed here when this audit was written were removed from the repository and from `extraResources` in the cleanup of 22 Dec 2026 (PROV-09). |

Size: the last Windows installer measured was 893 MB (3 Dec 2026, `docs/history/OPEN_QUESTIONS.md` item 5). The current size is not known; no installer was built from the current code.

## 3. What the first start downloads

**Result: PASS (from code).** No code was found that downloads a runtime, a Python package or a model at first start. A search of `electron/` and `jarvis-voice/jarvis_voice/` for Hugging Face, GitHub release downloads, `pip install`, `uv pip` and `ollama pull` found only the deny-list patterns of the safety code.

What a customer still has to get on their own:

| Thing | Why | Who gets it |
|---|---|---|
| A Google account and internet at first start | Sign-in is required before the main screen (owner decision, 9 Dec 2026; `electron/main.js` line 1348). The Google sign-in app is in "Testing" mode, so only listed test users can sign in (`docs/history/PARITY.md` line 13). | Owner must publish the Google sign-in app (needs a home page and a privacy policy). |
| A model key (Gemini, Claude, OpenRouter, Groq) or a local Ollama | The assistant brings no model of its own. | The customer. |
| Ollama and its models (optional) | For local-only use. | The customer installs Ollama and pulls models. |
| The People speaker model | Not in the installer until the owner and a lawyer decide (LIC-16 to LIC-22). | Today only a developer, with `tools/fetch-offline-models.js --speaker`. |
| A MapTiler key (optional) | For the map panel (`electron/services/geo/maptiler.js`). | The customer. |
| Linux system packages | Listed as `deb` dependencies (GTK, NSS, Python 3 with GObject, AT-SPI, bubblewrap, socat and more). | The package manager, when the `.deb` is installed. The `.tar.gz` installs nothing, so the user must have them already. |

## 4. Which systems have had a real run

Only what a dated record in the repository shows. "From source" means `pnpm start` in a developer checkout, which is not what a customer gets.

| System | From source | Packaged app | Installer on a clean PC | Upgrade | Uninstall | Record |
|---|---|---|---|---|---|---|
| Windows 11 (the owner's development PC) | PASS (many runs; last smoke runs 8-9 Dec and later work) | PASS on 2 Dec 2026 for that build only (`docs/history/PRODUCTION_READINESS.md`, "Packaged app starts"). Not repeated for any later code. | BLOCKED (never done, CA-03) | BLOCKED (never done) | BLOCKED (never done, CA-15) | `docs/history/PRODUCTION_READINESS.md`, `PLATFORM_COMPATIBILITY_MATRIX.md` row "Installer / package" |
| Windows 10 | BLOCKED (no record) | BLOCKED | BLOCKED | BLOCKED | BLOCKED | none |
| Ubuntu 26.04, GNOME on Wayland (office test PC) | PASS for the runs of 3 Dec and 13 Dec 2026, at old commits (`docs/CROSS_PLATFORM_TESTING.md` section 9) | BLOCKED (no record) | BLOCKED | BLOCKED | BLOCKED | `CROSS_PLATFORM_TESTING.md` section 9 |
| Pop!_OS 26.04, COSMIC on Wayland (home PC) | PASS (16 Dec 2026, branch `linux-production`) | PASS for the built `.deb` / `.tar.gz` contents: the packaged app ran idle and the read-only resources worked (`docs/LINUX_SUPPORT.md` section 10) | SIMULATED: `apt-get install --simulate` only; the `.deb` was not installed | BLOCKED | BLOCKED | `LINUX_SUPPORT.md` section 10 |
| Arch Linux | BLOCKED (never run) | BLOCKED (pacman package never built) | BLOCKED | BLOCKED | BLOCKED | none |
| macOS (Apple Silicon or Intel) | BLOCKED (never run) | BLOCKED (never built; icon too small, PKG-05) | BLOCKED | BLOCKED | BLOCKED | `docs/MACOS_SUPPORT.md` |

**No operating system may be called "supported" or "verified" for customers today.** The nearest is Windows 11, and even there the installer from current code has never been built or started.

## 5. Install, upgrade and uninstall: what the configuration says

### 5.1 Windows

| Point | Setting / code | Result |
|---|---|---|
| Installer type | NSIS, x64 only, not one-click; the user can pick the folder; per-user install (no admin) | PASS (config read) |
| Shortcuts | Desktop and Start menu, named from `productName` | PASS (config read) |
| Signing | None configured; no certificate exists. Windows SmartScreen will warn "unknown publisher". | FAIL for a release (owner must buy a certificate) |
| Upgrade | No updater (`publish: null`; `RELEASE_KEYS` empty, every update refused, `tests/node/update-signature.test.js` PASS in E4). A customer upgrades by running a newer installer over the old one. That path was never tried. | BLOCKED |
| Profile kept on upgrade | The profile is outside the install folder (`%APPDATA%\jarvis`), so a reinstall should keep it. Memory database migrations have unit tests and a backup before migrating. | SIMULATED (tests only) |
| Uninstall | `deleteAppDataOnUninstall: false`, and there is no custom uninstall script (`build/` has no `installer.nsh`). | BLOCKED (never tried) |

### 5.2 Linux

| Point | Setting / code | Result |
|---|---|---|
| `.deb` | Installs in `/opt/Jarvis`, adds the launcher entry; depends on 16 system packages | SIMULATED (`apt-get install --simulate`, Pop!_OS, 16 Dec) |
| `.tar.gz` | Unpack and run `./jarvis`; nothing is installed | PASS for the package contents on Pop!_OS, 16 Dec |
| Python on a read-only install | The app makes a stand-in venv in `$XDG_STATE_HOME/jarvis/venvs` | PASS on Pop!_OS, 16 Dec (`LINUX_SUPPORT.md` section 10) |
| Arch package | Same name (`jarvis-desktop`) by two routes; tests keep the dependency lists equal (`tests/node/platform-packaging.test.js`, PASS in E4) | SIMULATED (never built) |
| Signing | None (no repository, no signed `.deb`) | N/A while private |

### 5.3 macOS

Configured, never built (`electron-builder.yml` comments; `docs/MACOS_SUPPORT.md`). Known blockers: the 256 px icon (PKG-05), `prepare-dist` unchecked on a Mac (PKG-02), no Intel voice runtime (PY-05). Minimum macOS 14. Signing and notarisation read only environment variables; none are set. **Result: BLOCKED.**

## 6. What stays on the PC after uninstall

Read from code (E9). Never seen on a real uninstall.

| What | Where (Windows; Linux in brackets) | Chosen? |
|---|---|---|
| The whole profile: settings, encrypted keys, memory database, chats, logs, the brain's own home (`voice-beta-agent`), caches | `%APPDATA%\jarvis` (`~/.config/jarvis`) | Yes, on purpose (`deleteAppDataOnUninstall: false`). The customer is not told, and has no "remove my data" choice. |
| File memory notes | `%APPDATA%\Jarvis\Memory` (the same folder as the profile on Windows; on Linux a second folder, `~/.config/Jarvis/Memory`) | Same as above |
| The user's documents area: `SOUL.md`, `MEMORY.md`, skills, research, task folders, usage logs | `Documents\Jarvis Data` | Probably on purpose (it is the user's own folder), but not written down anywhere |
| The pre-rename profile | `%APPDATA%\axe`: copied to the new place once; since 23 Dec 2026 removed after the copy is verified (every file present with the same size), via a rename to `axe.migrated-<date>` and a delete; any failure keeps it (`electron/main/bootstrap/legacy-profile.js`). | Yes, once the copy is verified (INS-04 fixed) |
| Reminders that fire while the app is closed | Task Scheduler folder `\Jarvis\reminder-*` (`~/.config/systemd/user/jarvis-reminder-*`). After an uninstall each one tries to start a program that is gone, until it expires (7 days at most). | No (finding INS-03) |
| Start with Windows | `HKCU\...\Run` value (`~/.config/autostart/jarvis.desktop`), if the user turned it on. After an uninstall Windows tries to start a missing program at each sign-in. | No (finding INS-03) |
| The brain's reminder file | `<home>\.claude\scheduled_tasks.json` (the brain's harness writes it in the user's home folder, `electron/services/voice-reminders.js` line 25). This is the same folder a developer's own Claude Code uses. Settings > Account > Delete all my data empties its reminder list. | No (finding INS-05, kept by decision) |
| GNOME wallpaper extension | `~/.local/share/gnome-shell/extensions/...` (Linux only) | No |
| Linux stand-in venvs | `$XDG_STATE_HOME/jarvis/venvs` | No |
| Chrome extension | Stays loaded in Chrome until the user removes it | No (normal for an unpacked extension) |

## 7. Findings

| ID | Severity | Finding | Evidence | Fix | Owner decision? |
|---|---|---|---|---|---|
| INS-01 | High (release) | **22 Dec 2026:** an installer is now built from the current code (4d64a21, `pnpm run dist`, 897 MB, unsigned) and `tools/check-package.js` passes. Before that, no installer had been built from the current code, and none has ever been tried on a clean PC, upgraded or uninstalled. The last packaged Windows run was 2 Dec 2026. | E11; `docs/history/PRODUCTION_READINESS.md`; `docs/history/CUSTOMER_AUDIT.md` CA-03, CA-15 | Build `pnpm dist` from a clean checkout, run `pnpm package:check`, then install, upgrade and uninstall on a second PC or a fresh Windows user, and write the record. | No (needs a second PC and a person) |
| INS-02 | High (release) | A customer cannot get past the first screen: sign-in is required, and the Google sign-in app is in Testing mode, so only listed test users can sign in. | `electron/main.js` line 1348; `docs/history/PARITY.md` line 13 | Owner publishes the Google sign-in app (home page and privacy policy needed), or decides sign-in is optional for customers. | Yes |
| INS-03 | Medium | Uninstall leaves scheduled reminder tasks and the "start with Windows" value pointing at a program that is gone. | E9; `os-reminders.js`; `launch-at-login.js`; no `installer.nsh` | Add an uninstall step (NSIS `customUnInstall`) that removes `\Jarvis\reminder-*` and the Run value; Linux `.deb` `postrm` cannot reach user folders, so document it. | No |
| INS-04 | Low | **Fixed 23 Dec 2026.** The old `%APPDATA%\axe` profile was copied, not moved, so a second copy of the settings and the encrypted keys stayed on the PC for ever. Now `electron/main/bootstrap/legacy-profile.js` copies it, verifies every file is in the new profile with the same size, then renames the old folder to `axe.migrated-<date>` and deletes it; a failed copy, a failed check or a failed rename keeps the old folder untouched, and a renamed leftover is deleted at the next start. Not behind a flag: it only removes a verified duplicate (a data-protection change). `tests/node/data-wipe.test.js` (INS-04 cases). | `electron/main.js` (userData pin) | Done | No |
| INS-05 | Low | **Kept by decision (23 Dec 2026).** The brain's reminders live in `<home>\.claude\scheduled_tasks.json`, the folder a developer's own Claude Code uses, and outside the app's profile, so they survive an uninstall and could mix with the user's own tool. Checked: the harness writes the file in its working folder (`<cwd>/.claude/`, `jarvis_voice/schedules.py` `FILE_PARTS`), not in its config home (`CLAUDE_CONFIG_DIR` = `voice-beta-agent`), and has no setting for the path. The working folder is the user's home on purpose (`config.py` `agent_workspace`: "make a file on the Desktop" works as said, and relative paths the user speaks start there); moving it would change every file request and the safety rules written for it. So the file stays, the privacy policy names it, and Delete all my data empties its reminder list (`electron/services/data-wipe.js`). | `voice-reminders.js` line 25; `schedules.py`; `config.py` `agent_workspace` | Revisit if a later harness version takes a path for durable tasks | No |
| INS-06 | Medium | On the build PC, `tools/setup-runtimes.js` links the bundled Python to whatever `uv python find 3.11` answers. On 19 Dec 2026 that answer was a development venv. The link was not remade only because one already existed. On a fresh build PC with a venv active, the installer could ship a venv's `Scripts` folder in place of a full Python, and `prepare-dist` would not notice (it only checks that `python.exe` exists). | E10; `tools/setup-runtimes.js` lines 127-145; `tools/prepare-dist.js` line 20 | Ask uv for a managed interpreter only (`--managed-python` or `--system`), or check that the linked folder has `Lib/` and no `pyvenv.cfg`. | No |
| INS-07 | Medium | The computer-control runtime is installed from `jarvis-computer/requirements.txt`, which has 14 open `>=` ranges, not from its lock file. A runtime rebuilt on another day can differ from what was tested and from the SBOM. | `tools/setup-runtimes.js` line 169; `grep -c ">=" jarvis-computer/requirements.txt` = 14 | Install from `requirements.lock.txt` (with hashes). | No |
| INS-08 | Low | **Fixed (cleanup, 22 Dec 2026).** `electron-updater` shipped in the app but no code loaded it. It was removed from `package.json` (`docs/qa/CODE_CLEANUP_REPORT.md` SHIP-05). | E8 | Done. A future updater must go through `electron/update-signature.js`. | No |
| INS-09 | Low | The Linux `.tar.gz` declares no dependencies, so on a PC without them the app starts and features fail with no clear message (the `diag:linux` tool exists but is a developer command). | `electron-builder.yml` `linux.target` | Point to `pnpm diag:linux` (or an in-app check) in the customer docs. | No |
| INS-10 | Low | **Fixed (cleanup, 22 Dec 2026).** Engine test folders, and on the build PC a `.pytest_cache`, shipped inside the installer. The two `extraResources` filters now leave out `tests/**`, `**/.pytest_cache/**` and `requirements*.txt` (no runtime code reads them), and `tools/check-package.js` now fails a build that ships them (`tests/node/ci-config.test.js`). | `electron-builder.yml` `extraResources` filters; `tools/check-package.js`; E9 | Done. Confirm with `pnpm package:check` on the first real build (INS-01). | No |
| INS-11 | Low | The Windows installer is unsigned; SmartScreen will warn. | `docs/history/PRODUCTION_READINESS.md` "Code signing" | Buy a code-signing certificate (an EV or OV certificate, or Azure Trusted Signing). | Yes (cost) |

## 8. What was not done

- No installer, `.deb`, `.tar.gz`, pacman or dmg was built. No packaged app was started.
- No install, upgrade or uninstall on any PC.
- Nothing was run on Linux or macOS for this report.
- Install size and first-start time were not measured.
