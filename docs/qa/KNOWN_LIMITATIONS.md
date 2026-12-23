# Known Limitations

Final QA. Written 22 Dec 2026 on branch `final-qa` (from `main` at `123d69d`). Updated the same day by the final audit, so that it agrees with [FINAL_QA_REPORT.md](FINAL_QA_REPORT.md) (verdict: **NOT READY**). This is the engineering list. A customer version should be written from it in plain words (release checklist item C4).

Each line says what the limit is and where the record is. "Not verified" means nobody has seen it work on a real device; it does not mean it is broken.

## 1. Installing and running

1. **No current installer.** The last installer was built on 3 Dec 2026; nothing built from the current code has been started (INSTALLATION_COMPATIBILITY_REPORT INS-01).
2. **Never installed on a clean PC, never upgraded, never uninstalled** (CA-03, CA-15).
3. **Unsigned.** Windows SmartScreen will warn when the installer runs (PRODUCTION_READINESS, "Code signing").
4. **Large download.** The last installer was 893 MB; it carries Python, three Python environments, speech models and a 342 MB Claude Code program.
5. **No automatic updates.** A customer stays on the version they installed until they run a newer installer by hand. The signed-update gate refuses every update until a release key exists.
6. **Sign-in is required, with a Google account and internet**, before the main screen. While the Google sign-in app is in Testing mode only listed test users can sign in.
7. **No built-in model.** The customer needs their own key (Gemini, Claude, OpenRouter, Groq) or a local Ollama.
8. **Uninstall keeps the customer's data** (`%APPDATA%\jarvis`, `Documents\Jarvis Data`). To remove it, use Settings > Account > Delete all my data before uninstalling (added 23 Dec 2026; the privacy policy says so). It used to leave the scheduled reminders and the "start with Windows" entry behind (INS-03). **Fixed (qa-followup):** the Windows uninstaller now removes the `\Jarvis\reminder-*` tasks and the start-with-Windows value on a real uninstall, not on an update (`build/installer.nsh`; test `tests/node/installer-uninstall.test.js`). On Linux a package removal cannot reach the user's folders; the cleanup commands are in `README.md`, "Uninstall". Not seen on a real uninstall (INS-01).
9. **The Chrome extension is loaded by hand** in Chrome's developer mode; it is not in the Chrome Web Store.
10. **The build could bundle a venv's Python** when a virtual environment was active on the build PC (INS-06). **Fixed (qa-followup):** the setup asks uv for its own CPython with venvs skipped, and the setup and `prepare-dist` refuse a folder that is part of a venv or has no standard library (test `tests/node/python-home.test.js`). No installer has been built with the fix yet (INS-01).
11. **The computer-control runtime was installed from open version ranges** (INS-07), so a rebuild on another day could differ from what was tested. **Fixed (qa-followup):** `tools/setup-runtimes.js` installs the hashed lock `jarvis-computer/requirements.lock.txt` with `--require-hashes` and stops when the lock is out of date (test `tests/node/computer-runtime-lock.test.js`). The runtime was not rebuilt with it; the lock was checked against the installed runtime (same 46 packages and versions).

## 2. Operating systems

From [PLATFORM_COMPATIBILITY_MATRIX.md](../PLATFORM_COMPATIBILITY_MATRIX.md), the only place support is claimed.

1. **Windows 11** is the only system the app is developed and run on. Windows 10 has never been run.
2. **Linux** was run from source on Ubuntu 26.04 GNOME (3 and 13 Dec, old commits) and as a built package on Pop!_OS 26.04 COSMIC (16 Dec). No Linux cell is "Verified" at the current commit.
   - The brain's screen hands work on Wayland through the RemoteDesktop portal (the desktop asks once); X11 sessions and wlroots desktops have no route for them yet (`electron/platform/capabilities.js`, `README.md` Linux). Not checked by hand at the current commit.
   - On COSMIC the screen lock is not seen, so features that wait for unlock may not notice it (`LINUX_SUPPORT.md` section 10).
   - Face Lock and People need a keyring that really protects secrets; with the "basic" password store Face Lock refuses to save.
   - The `.tar.gz` installs no system packages; missing ones show up as features that fail.
3. **Arch Linux:** packages configured, never built or run.
4. **macOS:** configured, never built or run. Intel Macs cannot install the voice engine (PY-05); Apple Silicon needs macOS 14 or newer.

## 3. Features not seen working on real hardware

These are BLOCKED for this QA (no camera or microphone may be used) and have no earlier real-device record unless noted:

1. A voice conversation on a real microphone, cloud or offline (open since 2 Dec).
2. Face Lock, gestures, camera tools, and People's face and voice recognition (People is off by default and its speaker model is not in the installer).
3. Wake word on a real microphone.
4. The phone companion page: device revoke and the task card on a real phone.
5. Meeting notes recording.
6. Boards on USB (Arduino): no real board recorded in this QA.
7. The fixes made in final QA that need a real device or an installed build. Each is checked in code and unit tests only:
   - the whole-PC push-to-talk key (QA-INV-03);
   - the wake word staying offline under Local-only (QA-INV-01);
   - DevTools being off in the small side windows of an installed build (QA-SEC-07);
   - the renamed brand word on the setup and sign-in screens (UI-02).

## 3a. Safety limits that are still open

From [SECURITY_PRIVACY_AUDIT.md](SECURITY_PRIVACY_AUDIT.md), [HUMAN_SIMULATION_TESTS.md](HUMAN_SIMULATION_TESTS.md) and the final report, section 5.

1. **Full trust (the default) does not ask before a send off the PC in a turn that read no outside content** (QA-INV-02 / HS-05). The owner must decide this.
2. **Files in the user's own folders** (Documents, Desktop, USB drives, project folders) do not count as outside content. Downloads, mail and chat folders and cloned repositories do (QA-SEC-02).
3. **Data hidden inside a web address or a DNS name** is not seen by the upload check (QA-SEC-03 residual).
4. **People** guards keys, payments, the phone link and the Self page. Mail, safety switches, approval settings, connectors and the chat list are open to anyone at the keyboard (QA-SEC-06). Quick commands can open a terminal (HS-06).
5. **Approval answers come from the app page**, not from a native dialog (QA-SEC-08, SA-05).
6. **Meeting notes:** the screen grant has no gesture check unless `JARVIS_MEETING_REQUIRE_GESTURE=1` is set (QA-SEC-10).
7. **The default app menu is unchanged.** Its "Toggle Developer Tools" item does nothing in an installed build now, because DevTools are off there (QA-SEC-07).
8. **Shutdown runs with no question in Full trust** (HS-09). **Typed PINs stay in the chat history file** in plain text (HS-11).
9. **"Ways that worked"** (learned procedures) is off by default. The app has no switch for it yet (QA-INV-04).
10. **The quick matcher missed some Bangla forms**, for example "gaan ta thamao", "গানটা থামাও" and "জার্ভিস, প্লিজ ইউটিউব খোলো" (HS-08). **Fixed in the engine:** a spoken line, and a typed line that reaches the engine, now works as a quick command (tests `test_hs08_*` in `jarvis-voice/tests/test_quick_commands.py`). The app's own matcher (`src/renderer/services/quickCommands.ts`) knows them too since 22 Dec 2026 (HS-08 tests in `quickCommands.test.ts`). Fixed.

## 4. Behaviour limits

1. **People's speaker and meeting models do not ship** until the owner and a lawyer decide (LIC-16 to LIC-22).
2. **Reminders while the app is closed** run through Windows Task Scheduler (and systemd timers on Linux in the code); the full packaged path is NOT_VERIFIED (`docs/history/MASTER_IMPLEMENTATION_STATUS.md` gap #28). The compatibility matrix row says "Pending" for Linux although code exists; one of the two is out of date.
3. **Map routing:** with MapTiler there is no routing service, so the map draws a straight line and says so (`electron/services/geo/maptiler.js`).
4. **The memory database upgrade from v3 to v4** has unit tests but was never run on a real long-used memory file.
5. **The English offline voice (Piper Lessac) may not be sold** under its data terms; it must be replaced before a paid build (LIC-05).
6. **Memory use at rest is 375-570 MB**, above the 350 MB goal. **CPU use is about 2.4-6.8 % of the PC while the orb is on screen**, by the owner's rule that the orb always moves (PERFORMANCE_REPORT PS-06).
7. **Chat history** keeps the newest 500 chats (at most 5 MB) in `chats.json`; older chats move to `chats-archive.jsonl` beside it and are not shown under "Earlier" (PS-02, fixed 23 Dec 2026). A damaged memory database is set aside and the newest good backup restored, with a notice (PS-03, fixed 23 Dec 2026).
8. **Leaving the World page early did not cancel that day's automatic brief** (UI-03). **Fixed (qa-followup):** a stop that comes while the brief is still starting is remembered and the brief never starts; it is not counted as the day's try or as a failure (tests `tests/node/world-stop-early.test.js` and "UI-03: a brief closed before main started it is neither a try nor a failure" in `world.test.tsx`). Not re-checked in a live run.
9. **Opening Settings > Phone starts the phone page server** on the local network (UI-04).

## 5. Release and legal

1. The project is private; nothing may be released (owner decision, 19 Dec 2026).
2. Reference-derived code and media are still in the product (LICENSE_AND_DISTRIBUTION_AUDIT P-2).
3. No licence texts or notices are in the installer (LIC-03), except one: freefall's MIT notice now ships as `resources/licenses/freefall-MIT.txt` (LIC-FREEFALL, **fixed in qa-followup**; test `tests/node/licence-notices-shipped.test.js`).
4. The name "Jarvis" needs a trademark lawyer's view before any sale (audit section 6).
5. There is no privacy policy, terms of service or EULA yet (release checklist D1, D2, L4).
