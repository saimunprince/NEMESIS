# Linux Support

What JARVIS does on Linux today, what is missing for Arch-based distributions, and the ordered work to get there. Arch on both X11 and Wayland comes first because the owner's home PC runs it.

> **Honest state, 10 December 2026.** A Linux port exists and was run from the source tree on one PC: Ubuntu 26.04, GNOME on Wayland, at commit `4aaea35` (3 December 2026). Nothing has been run on Arch, on KDE, Hyprland or Sway, or on a plain X11 session. A second run, with a built `.deb` and `.tar.gz`, is recorded in section 10 (Pop!_OS 26.04, COSMIC on Wayland, 16 December 2026). Every other statement below about behaviour on Linux is **predicted from source** unless it says otherwise. Findings such as `EL-01` or `PY-01` are in [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md); per-feature status is in [PLATFORM_COMPATIBILITY_MATRIX.md](PLATFORM_COMPATIBILITY_MATRIX.md).

## 1. What exists today

The user-facing description is already written and is not repeated here:

- How to run it and what differs from Windows: `README.md`, section "Linux".
- What the port changed: `docs/CHANGELOG.md`, "Unreleased (3 December 2026): Linux".
- Profile folder and open items: `docs/history/PLAN.md`, sections "Linux" and "Open".

What an engineer needs on top of that is where the Linux code lives:

| Area | Where | What it does on Linux |
|---|---|---|
| Open an app, window list, portal screenshot | `electron/services/linux-desktop.js` | `.desktop` lookup and launch without a shell; AT-SPI window list through the engine's screen helper in its read-only mode (`linux_screen_helper.py --serve --reads`); Screenshot portal through `portal_screenshot.py`; both on the system Python |
| The one Wayland screen session | `jarvis-voice/jarvis_voice/linux_screen_helper.py` | one RemoteDesktop + ScreenCast session (frames, input, AT-SPI) shared by the engine's hands (`linux_hands.py`) and the app's robot (`electron/services/wayland-robot.js`); see "One screen session on Wayland" below |
| The helper scripts | `jarvis-computer/linux_windows.py`, `jarvis-computer/portal_screenshot.py` | AT-SPI window list for Awareness (`--watch`); one full-screen picture through `org.freedesktop.portal.Screenshot` |
| Killing a process family | `electron/services/process-tree.js` | reads `ps`, signals children before parents |
| Shell tool and prompts | `jarvis-voice/jarvis_voice/hostos.py` | Bash instead of PowerShell; five prompt sentences rewritten |
| Safety rules | `jarvis-voice/jarvis_voice/safety.py` (POSIX deny list), `electron/services/command-policy.js`, `fs-policy.js`, `electron/main/ipc/system-handlers.js` (deny roots), `jarvis_voice/tasks/guard.py` | POSIX rules beside the Windows ones |
| Shell execution from Electron | `electron/main/ipc/system-handlers.js` (`runPosixCommand`) | `child_process.exec` under `/bin/sh` |
| Awareness focus watcher | `electron/services/awareness-manager.js` | runs `linux_windows.py --watch` |
| Media control | `electron/services/media-browser.js` | `playerctl` |
| Start at sign-in | `electron/services/launch-at-login.js` | XDG autostart file, AppImage-aware |
| Wake-word microphone | `wake_word_bg.py` | PyAudio, else a pipe from `pw-record` / `parecord` / `arecord` |
| Runtime setup | `tools/setup-runtimes.js`, `tools/run-py-tests.js` | `bin/python`, directory symlink, PyAudio optional |
| Launcher entry for a dev run | `tools/install-linux-desktop.js` (`pnpm linux:desktop`) | writes `jarvis.desktop` |
| Tests | `tests/node/linux-desktop.test.js`, `tests/node/command-policy-posix.test.js`, `jarvis-voice/tests/test_safety_posix.py`, `test_hostos.py`, `test_lean_open_linux.py` | the POSIX ones are skipped on Windows |
| CI | `.github/workflows/ci.yml`, job `linux` (`ubuntu-latest`) | Node tests, IPC contract, Python runtimes, voice tests; computer tests under `xvfb-run` with `continue-on-error` |

Not available on Linux as the README and changelog said on 3 December: the push-to-talk global shortcut, the living wallpaper outside GNOME (see below), the on-screen HUD during computer control, the voice brain's own screen tools, and an installer. Each has Linux code since: Face Lock and reminders while the app is closed in "Linux catch-up" below; the HUD, push-to-talk and the brain's screen tools in "Computer control on X11, the HUD, Esc and push-to-talk"; a `.deb`, a `.tar.gz` and the pacman target in sections 7 and 10. The cockpit (the second interface) is in "The cockpit on Linux": offered on X11 only.

### One screen session on Wayland (21 December 2026, not manually verified)

On a Wayland desktop every part of Jarvis that sees or drives the screen uses ONE portal session: the engine's screen helper, `jarvis-voice/jarvis_voice/linux_screen_helper.py`, run on the system Python. Before this, the computer sidecar opened its own RemoteDesktop session (`portal_input.py`, removed) with its own restore token, and so did the app's robot; that meant two or three consent dialogs, two sharing indicators, and two programs driving one pointer.

- Every user starts the same command, `/usr/bin/python3 -I linux_screen_helper.py --serve`: the engine (`linux_hands.HelperLink`) and the app (`wayland-robot.js`). (The computer sidecar's `screen_link.ScreenLink` was a third caller until the sidecar was removed on 22 Dec 2026.) The helper decides by itself whether it opens the session or joins the one that is open.
- The first helper takes the owner lock (`flock` on `owner.lock`) in `$XDG_RUNTIME_DIR/jarvis-screen-u<uid>/` (created 0700, refused when it is not the user's own folder or is a link), opens the session (the desktop asks the user once; the answer is the one restore token, `~/.local/state/jarvis/screen-hands.token`), and once it is ready listens on `screen.sock` (0600) beside a fresh random key in `screen.key` (0600).
- A later helper finds the socket and sends the key as its first line; the owner accepts only a peer of the same user (`SO_PEERCRED`) with the right key (compared in constant time). The joining helper then relays its stdin and stdout to the socket, so its caller speaks the same line protocol and gets the same hello (with `"shared": true`). While the owner still waits for the user's answer, a joining helper waits up to 125 s instead of asking a second time; when the owner ends without a session (the user said no), the joining helper reports that and does not ask again.
- Commands of all callers run one at a time. When a caller leaves or is killed, the buttons and keys it still held are let go. The emergency stop reaches the engine's hands itself, through `POST /beta/stop-all` (the latch in `hands.py`).
- The owner ends with its own caller. Joined callers then read end of file; their next action starts the helper again, which opens the session with the restore token (no question). When the desktop ends the sharing, every caller gets `{"event": "closed"}`.
- Frames are written to a private file in the owner's runtime folder and put in place in one step, so two callers never read half a picture. A session without frames (no `gstreamer1.0-pipewire`) still gives input.
- Not changed: the Awareness focus watcher (`linux_windows.py --watch`); the read-only `--reads` helper (AT-SPI only, no portal); `--no-share` opens a private session.
- Tests: `jarvis-voice/tests/test_screen_share.py` (real Unix sockets in a temporary folder, a recording session), `jarvis-computer/tests/test_screen_helper_portal.py` (the portal side with the fake `gi`), `tests/node/wayland-robot.test.js`, `tests/node/linux-desktop.test.js`. No test opens a real portal session.

### Living wallpaper on GNOME (December 2026, not manually verified)

On GNOME an app cannot place its own window behind the desktop icons, so Jarvis ships a small GNOME Shell extension, `extensions/gnome-wallpaper` (uuid `jarvis-wallpaper@nemesis.local`, GNOME 45 to 50). The app side is `electron/platform/gnome-wallpaper.js`; `electron/services/desktop-presence.js` uses it where the Windows helper is not available.

- Offered on Linux when the desktop is GNOME, the session is Wayland or X11 and `gnome-extensions` is on PATH. Elsewhere the switch is off with the reason (not GNOME, tool missing, no graphical session).
- Turning the wallpaper on copies the extension into `~/.local/share/gnome-shell/extensions/<uuid>/` (or under `XDG_DATA_HOME`) and runs `gnome-extensions enable`; a shell that has not loaded the extension yet refuses that, so the uuid is added to `org.gnome.shell enabled-extensions` with `gsettings`. All user level, no sudo.
- GNOME loads a newly installed extension only at the next login. The switch stays on and its status line says "Log out and back in once to finish turning on the living wallpaper"; Jarvis never logs out or restarts the shell. At the next start it finds the extension active and opens the wallpaper.
- The wallpaper window is titled "Jarvis Living Wallpaper" and sized to all screens. The extension shows a live copy of it on every monitor's desktop background (above the picture, under Desktop Icons NG and every window), keeps the real window invisible, below everything, on all workspaces and out of Alt+Tab, the dash and the overview, and writes `$XDG_RUNTIME_DIR/jarvis-wallpaper/state.json` so the app knows it took the window. Turning the extension off restores and minimises the window; the app then closes it.
- On Linux there is no full-screen or covered-desktop pause (no occlusion watch); the page pauses on battery as on Windows.
- Tests: `tests/node/gnome-wallpaper.test.js`, `tests/node/presence-gnome-wallpaper.test.js` (temporary HOME and fake programs only).

### Linux catch-up for features that were "Pending" (23 December 2026, not manually verified)

Each item below exists in the code; none was run on a Linux desktop. Where a backend is missing, the code answers "unavailable: <reason>" and the capability list (Self-check) shows the reason and the fix; nothing pretends to work. Nothing new is on by default: each item runs only under the switch it already had (Awareness, the notification reader, People and its system-prompt switch, Visual Hub's local-drive reads).

| Feature | Where | How it works on Linux | Needs |
|---|---|---|---|
| Tray icon | `electron/main.js` `createTray()` (`electron/platform/tray.js`); probe `tray` in `electron/platform/probes/linux.js` | a StatusNotifierItem (Show / Quit); after it is made, one read-only bus question (`NameHasOwner org.kde.StatusNotifierWatcher`) decides whether Self-check says it can be seen | a StatusNotifier host: KDE's panel; on GNOME the AppIndicator extension; on Hyprland or Sway a bar with a tray |
| Living wallpaper | `electron/platform/gnome-wallpaper.js`, `extensions/gnome-wallpaper` | see "Living wallpaper on GNOME" above | GNOME only; KDE, Hyprland and Sway are not built |
| Read missed notifications | `electron/services/linux-notification-watch.js` | `busctl --user monitor` while the reader is on; memory only, nothing from before | `busctl` (systemd) |
| Reminders while the app is closed | `electron/services/os-reminders.js` | one systemd user timer and service per reminder in `~/.config/systemd/user`; installed build only; no root | a systemd user session (`systemctl --user`) |
| Screen lock and unlock | `electron/services/linux-session-lock.js`; the engine: `floor.py` `linux_signals` | `gdbus monitor` on the GNOME and freedesktop ScreenSaver `ActiveChanged` signal, re-sent as Electron's lock events | `gdbus`; a locker that announces itself on that signal (not swaylock / hyprlock started by hand, not COSMIC) |
| "In a call / busy" | `electron/platform/busy-signals.js`, `electron/platform/adapters/linux/busy-signals.js`, used by `awareness-manager.js`; the engine: `floor.py` | every 4 s while Awareness runs: apps recording from a microphone (`pactl -f json list source-outputs`, else `pw-dump`; paused streams, speaker recordings and the app's own processes left out); "screen kept awake" from GNOME's `IsInhibited` | `pactl` or `pw-dump`; the screen-awake signal only where `org.gnome.SessionManager` answers |
| Meeting notes: the others' audio | `electron/services/linux-system-sound.js`, `src/renderer/services/meetingCapture.ts` | `pw-loopback` publishes the default output as a source while recording | PipeWire; without it only the microphone is recorded and the page says so |
| Drive list for the file policy | `electron/platform/drives.js`, `electron/platform/adapters/linux/drives.js`, `fs-policy.js` `localMounts` | the user's mounts below `/media/<user>`, `/run/media/<user>` and `/mnt` from `/proc/mounts`, local disk file systems only; deny roots, secret files and a mounted Windows partition's system and AppData folders stay refused | a readable `/proc/mounts` |
| Automatic updates | `electron/services/update-signature.js` (the gate only) | not built on any OS (`publish: null`); electron-updater would cover an AppImage only, which is not built; deb, rpm and pacman stay manual | owner decision and a release key |
| Face Lock | `electron/services/facelock-manager.js` | offered only when Electron's safeStorage selected a real keyring; with `basic_text` it is refused; no plaintext fallback | a keyring (section 6) and a camera |
| People: proof by the system's prompt | `electron/platform/os-auth.js`, `electron/platform/adapters/linux/os-auth.js` | a fingerprint through fprintd: `fprintd-list <user>` for enrolment, `fprintd-verify` for the check; only exit 0 with "verify-match (done)" proves; the check starts only from the running app. polkit is not used: its stock actions prove an administrator, not the person signed in | `fprintd`, a supported reader, a finger enrolled for the account |

Tests: `tests/node/platform-linux-busy-drives.test.js`, `tests/node/identity-os-proof.test.js` (fprintd part), `tests/node/platform-probes.test.js` (tray probe), plus the earlier ones named in the matrix rows. All with fake tool output.

### Computer control on X11, the HUD, Esc and push-to-talk (23 December 2026, not manually verified)

This replaces, for these four items, the "not available" sentence above: the voice brain's screen tools now have an X11 desk beside the Wayland one, and the on-screen HUD, Esc-to-stop and the push-to-talk shortcut have Linux code. Nothing of it was run on a Linux desktop; the status of each is in the matrix rows "Accessibility element lists", "The voice brain's own screen tools", "Computer-control on-screen HUD and cursor", "Esc-to-stop during computer control" and "Push-to-talk global shortcut".

- **Which desk** (`jarvis_voice/linux_hands.py` `route()`): decided by the backend that answers, not the distribution. A Wayland session uses the RemoteDesktop portal session (above). An X11 session uses `jarvis_voice/linux_x11_desk.py` when `xdotool` is on PATH. Neither is used on Hyprland or Sway (no RemoteDesktop portal; `ydotool` would need write access to `/dev/uinput`). Without a desk the brain's capability list says `unavailable: <reason>`. Screen control stays behind its own switch (`[screen] aim`, off by default).
- **X11 desk**: `xdotool` for pointer, buttons, wheel and keys; pictures of the X display through Pillow's XCB grab, else ImageMagick `import`, `scrot` or `gnome-screenshot`; monitors from `xrandr --listmonitors`. The pointer is read back (`xdotool getmouselocation`), so the user-took-the-mouse halt and the screen-corner stop work on X11 (they cannot on Wayland). A private window open anywhere makes the whole picture black, as on Wayland. Never used through XWayland: there it would reach X11 windows only and report steps as done that did nothing.
- **Controls by name on X11**: the read helper started as `linux_screen_helper.py --serve --reads --act` also answers `controls`, `act` and `insert` through AT-SPI, with no portal. Password fields (`ROLE_PASSWORD_TEXT`) are flagged and text into them is refused by the helper, the same code as the Wayland session.
- **HUD** (`jarvis-computer/linux_hud.py`, launch from `electron/platform/hud.js`): Tk windows on `/usr/bin/python3`, the same line protocol as the Windows `overlay_hud.py`. A status pill at the top middle, a hollow frame round the next input or the control of a walkthrough step (nothing lies over the control, so its name stays readable and the click reaches it), a red one for a refused input, the "show me how" card under the pill. Restrictions: it shows in screen pictures (Linux has no capture exclusion); it is not input-transparent; on Wayland it is an XWayland window that the compositor may not keep on top; no free drawing and no recording sign (the app offers neither where the HUD is not the Windows one). Without Tk or an X display the helper says `unavailable` once and tasks run without a HUD, as before.
- **Esc-to-stop**: X11 only, inside the HUD process while a task runs or a walkthrough ring shows: `xinput test-xi2 --root` (raw key events, no root), keys from the XTEST device ignored, so the hands' own Esc never stops their task. The real Esc still reaches the app in front (Windows takes it). On Wayland nothing may read the keyboard outside its own window: stop with `Ctrl+Alt+Esc`, the app's window or voice. evdev is not used (root or the input group).
- **Push-to-talk on X11**: `jarvis-computer/x11_shortcut.py` grabs the chosen key combination on the X root window with python-xlib and reports press and the real release (auto-repeat pairs are dropped). Without python-xlib it hands over to the portal helper (`portal_shortcut.py`), which KDE also offers on X11. On Wayland the portal helper is the only route.
- Tests: `jarvis-voice/tests/test_linux_x11_desk.py`, `jarvis-computer/tests/test_linux_hud.py`, `jarvis-computer/tests/test_x11_shortcut.py`, `tests/node/linux-computer-control.test.js`. All with faked tools; none opens an X display.

### The cockpit on Linux (29 December 2026, never run on Linux)

The cockpit (the second interface, `docs/COCKPIT_UI_PLAN.md`) was written and run on Windows. Its Linux side was written on Windows and tested there with a stood-in platform (`tests/node/cockpit-linux.test.js`); **nothing below was seen on a Linux desktop, and none of it is known to work there.** The cockpit's own program was run by its author on COSMIC through XWayland with Electron 34, which is an X11 client by default. This app runs Electron 45, which is a native Wayland client on a Wayland session, so while the cockpit is the chosen interface this app now starts itself as an X11 client too. That is the same arrangement as that run, but with another Electron, and it was not tried.

What a session can give the cockpit's window is decided in one place, `electron/platform/cockpit-window.js`:

| Session | The cockpit | How clicks pass through | Follows the mouse between monitors | Reads the screen's brightness behind its cards |
|---|---|---|---|---|
| X11 | offered | the X server is told the rectangles that take the mouse (the SHAPE extension's input shape, `src/cockpit/shell/shape.ts`) | yes | yes (`desktopCapturer`, no question asked on X11) |
| Wayland (GNOME, KDE, COSMIC, Hyprland, Sway), the cockpit chosen before this start | offered: the app has started as an X11 client under XWayland (`--ozone-platform=x11`, added by the app itself before `ready`) | as on X11 | no (the X pointer goes stale over Wayland windows); "next screen" in the cockpit still moves it | no (an X11 grab shows XWayland windows only) |
| Wayland, the cockpit chosen in this run | the choice is saved and **nothing opens until the app is restarted**: Settings, Interface says so and offers "Restart now" (`cockpit-ui:set` answers `restart: true`, `cockpit-ui:get` `needsRestart: true`) | - | - | - |
| Wayland, the app started by the owner with an `--ozone-platform` switch of their own | `x11`: as the second row. Anything else (`wayland`, `auto`): **not offered**, `cockpit-ui:set` answers `unsupported` with the reason `wayland`; the owner's switch is never overridden | - | - | - |
| No graphical session | not offered (`no-session`) | - | - | - |

**How the app becomes an X11 client.** Before `ready`, `electron/main.js` asks `startSwitches` (`electron/platform/cockpit-window.js`), which reads `cockpit-ui.json` in the profile folder, on Linux only. When it says `on: true`: `enable-transparent-visuals` and `disable-gpu-vsync` on X11 and Wayland alike (as the cockpit's own Linux build starts), and `ozone-platform=x11` on a Wayland session unless the command line already carries an `--ozone-platform` switch. When the cockpit is not chosen, and on Windows and macOS, nothing is added and the file is not opened. "Restart now" starts the app again with `--ozone-platform=x11` on the command line itself (`restartOptions`; from an AppImage through the image's own file), and never in a smoke run.

**The switch has to be on the command line.** Chromium chooses between X11 and Wayland before any of the app's code runs, so a switch appended from `main.js` comes too late for that choice (Electron's own Wayland write-up says the same of its hint switch). A start from the desktop icon therefore starts the app once more with `--ozone-platform=x11` on the command line (`startAgain` in `electron/platform/cockpit-window.js`; once only, marked by `JARVIS_COCKPIT_X11=1`; never in a smoke run; never over the owner's own `--ozone-platform`). "Restart now" does the same. Should the second start still be a Wayland client, the cockpit notices that its window is not an X11 one, closes itself and the present interface comes back. Written and simulated; never run on Linux.

**What the whole app gives up as an X11 client on a Wayland session** (read from the code, not seen): see "Running the whole app under XWayland" below.

- **Its place on X11** is the monitor's work area, not the whole monitor as on Windows: GNOME's window manager takes a bare window as large as the screen for a full-screen one and hides its top bar.
- **A cockpit that cannot be made click-through closes itself.** When the X server refuses the connection, has no SHAPE extension, `DISPLAY` is not a local display (`ssh -X`), or the window is not an X11 window at all, the cockpit closes, the choice goes back to the present interface, and Settings says the cockpit stopped.
- **The rectangles are told again when the window is shown**, and once more half a second later, because the window manager makes the window's frame as it is shown.
- **Pages inside the cockpit** (`electron/services/cockpit-pages.js`: the main window moved into the place the cockpit keeps free) use `setBounds`, `setAlwaysOnTop`, `showInactive` and `moveTop`, which an X11 window manager honours; `setShape` is Windows only. Under XWayland the main window is an X11 window too, so the same calls apply; what each compositor does with them was not seen.
- **The PC side** (`src/cockpit/shell`): readings from `systeminformation`, `/proc` and `/sys`; files with `find` and `du`; sound with `pactl` and `playerctl`; windows from COSMIC itself there, elsewhere with `wmctrl` (X11 windows only); programs from `.desktop` files, started with `gio launch`; power with `loginctl` and `systemctl`; other programs' notices with `busctl`; connections with `ss`; updates with `apt` (Debian's kind only). A missing tool answers "missing" or nothing; none of the Windows helpers (PowerShell, `tasklist`, `netstat`, `taskkill`) is started on Linux (read from the code).
- **Packages**: `pnpm dist:linux` and `pnpm dist:arch` run `pnpm ui:build`, which builds `dist/cockpit` (now with `shell/cosmic.cjs`); `electron-builder.yml` ships `dist/**` and `electron/**` (so `electron/cockpit-preload.js`), and `systeminformation` is a runtime dependency. Not built on Linux since the cockpit came in.

#### COSMIC (Pop!_OS)

COSMIC pays no attention to an X window that asks to stay above the others, and hands no keys to an X11 program that is not in front. The cockpit's own helper for both, `cosmic.ts`, is now brought in with the other shell files (`tools/import-cockpit.js`, `src/cockpit/shell/cosmic.ts`, never edited here) and used by `electron/services/cockpit-ui.js` only when the platform layer says the desktop is COSMIC (`XDG_CURRENT_DESKTOP`), and only once the cockpit has opened as the chosen interface:

- **Above the others**: each time the window is shown, COSMIC is asked through its own Wayland protocol (`zcosmic_toplevel_manager_v1`, "sticky") to keep the window titled "Cockpit overlay" above the rest; asked up to six times, because a window just shown is not known there at once. COSMIC makes the window as large as the screen when it does so; it is then given its place beside the panels back. When the work area changes (panel, scale, monitors) the window is hidden, fitted and shown anew. When COSMIC does not answer, the cockpit stays open and is only not kept above.
- **"Show me how" and reading the screen**: on Wayland a control has no place on the screen, so the walkthrough and `find_on_screen` go by its words, read with `tesseract` on this PC (install the language data for other languages than English). A step counts as done when the focus is on a control of that name or the screen round it changes. The HUD is in every picture, so its strip at the top middle is left out of what is read (at 100% scaling).
- **Windows by voice** (`jarvis-voice/jarvis_voice/cosmic_windows.py`): the engine's window tools list, bring to the front, minimise, maximise, restore and close through the same protocols, with no key presses and no screen sharing question. Left and right halves are not available there. The voice gets list, front, minimise, maximise and restore through its own switch (Settings, Interface, "Let Jarvis switch windows", off by default), without screen control.
- **Keys**: the first time the cockpit opens, its keys (`Ctrl+Alt+V` talk, `X` clear, `P` review, `N` decline, `H` open or close, `K` palette, `Space` type) are **added to the owner's COSMIC custom shortcuts** (`~/.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom`); the list as it was is kept beside it as `custom.before-cockpit`, and a key the owner already uses with Ctrl+Alt is left theirs. Each press writes one word to `$XDG_RUNTIME_DIR/cockpit.key` (made for the owner only), which the app watches and hands to the same function the other keys call. There is **no key for "approve"**: any program could write to that file, and a Yes is only ever pressed in the app's own window. The keys are added once (the mark is `<profile>/cockpit/cosmic-keys`); they are not taken out again when the cockpit is turned off (they then write to a file nobody reads); the owner removes them in COSMIC Settings, Keyboard, or puts `custom.before-cockpit` back. Settings, Interface says this on COSMIC before the choice is made.
- **If the cockpit's own program was run on the same PC before**, its entries already hold the same Ctrl+Alt keys, so nothing is added for this app and its keys do nothing while the cockpit is not in front. Remove those entries in COSMIC Settings, delete `<profile>/cockpit/cosmic-keys`, and open the cockpit again.
- Not brought over: the cockpit's own program hides itself while a system file dialog is open (on COSMIC it is above that too). Here a file dialog opened from a page inside the cockpit may be under the cockpit's cards. The same holds for a question the main window asks while the cockpit is open (`cockpit-pages.js`, `front()`): the main window is raised, but COSMIC keeps the "sticky" cockpit above it, so a card of the cockpit can lie over part of the question. The parts of the cockpit that are empty let it be seen and pressed.

#### GNOME on Wayland (Ubuntu)

As an X11 client under XWayland the cockpit asks the X server for "above the others" and for its place, which GNOME's window manager honours for X11 windows (read, not seen). **Its keys are X11 key grabs and fire only while an X11 window is in front** (the cockpit itself, the main window, or another XWayland program); over a native Wayland window (Files, Settings, a terminal) they do nothing. That is left as it is: the GlobalShortcuts portal is not built for the cockpit. The orb can always be pressed, and the cockpit's own controls work with the mouse.

#### Running the whole app under XWayland: what changes besides the cockpit

Read from the code on 29 December; none of it seen. It applies only while the cockpit is the chosen interface on a Wayland session.

| What | Where | What to expect |
|---|---|---|
| Fractional scaling (125 %, 150 %) | every window; `electron/services/screen-shots.js:42`, `electron/services/cockpit-pages.js:64` | XWayland windows are drawn at a whole scale and stretched by the compositor unless it gives XWayland its own scaling (GNOME: an experimental setting; COSMIC: a setting for X11 programs): the main window and the cockpit may look soft, or small. Sizes the app reads from `screen` are X11's, and the click rectangles are told in the same pixels, so they should still match the drawing |
| Electron's own global shortcuts | `electron/main.js:1608` (emergency stop), `electron/services/gesture-control.js:324`, `electron/services/cockpit-ui.js` (`keys()`) | X11 key grabs: they fire only while an X11 window is in front. As a Wayland client Chromium may have used the GlobalShortcuts portal for them (open question EL-04 either way). Push-to-talk is not affected: its helper asks the portal by the session, not by the app (`electron/services/push-to-talk.js:208`) |
| Sharing the screen from a page (meeting notes) | `electron/main.js:847`, `electron/services/desktop-manager.js:116`, `electron/services/awareness-manager.js:633` | `desktopCapturer` in an X11 client grabs through X11 and sees XWayland windows only: native Wayland windows are missing or black. The portal ways (`electron/services/awareness-manager.js:608`, `electron/platform/linux-desktop.js` screenshots, the engine's `linux_screen_helper.py`) are separate programs that ask the portal by the session and are not affected |
| The engine's screen hands, the portal input helper | `electron/platform/capabilities.js:98` to `101`, `:174` | Decided by the session (`linux-wayland-portal`), not by how Electron draws: unchanged. The portal's consent window is a Wayland window and may come up under the cockpit on COSMIC |
| The main window's place and the floating bar | `electron/main.js:524` (place restored), `electron/main.js:2592` | As an X11 client the app can place its windows and keep the bar above again, which a Wayland client cannot: a change for the better, not seen |
| The dock icon and the window's name | `electron/main.js:152` | The X11 window class has to match `jarvis.desktop` instead of the Wayland app id; a generic icon in the dock is possible |
| Typing Bangla with an input method, drag and drop to Wayland programs, the clipboard | Chromium | Go through XWayland's bridges; known to be weaker than native on some desktops |

#### Hand test, COSMIC and GNOME on Wayland (not done)

1. Start the app from its icon. Settings, Interface, "Use the cockpit". Expected: the switch turns on, nothing opens, the line "Your choice is saved. On this desktop (Wayland) the cockpit opens after the app has been restarted." and the button "Restart now". On COSMIC the note about COSMIC's custom shortcuts is there before the switch is pressed.
2. Turn the switch off again. Expected: the line and the button go, nothing else happens. Turn it on again.
3. "Restart now". Expected: the app closes and starts again; after unlocking or signing in, the cockpit's orb is on the screen and the main window is minimised. `xprop` or `xlsclients` lists the app (it is an X11 client). The log's first lines say `[Main] cockpit: started with --ozone-platform=x11`.
4. Click on the desktop and in another program beside the orb: the clicks reach them. Click the orb: the cockpit opens.
5. Open a native program (Files) and a new window: the orb stays above (COSMIC: through "sticky"; GNOME: through the window manager).
6. COSMIC: Settings, Keyboard, custom shortcuts lists seven entries "Cockpit: ..."; `custom.before-cockpit` lies beside the file if there were shortcuts before. With Files in front, `Ctrl+Alt+H` opens and closes the cockpit, once per press. There is no entry for approve.
7. GNOME: with the cockpit or the main window in front `Ctrl+Alt+H` works; with Files in front it does not (expected, see above).
8. Move a panel or change the scale: the cockpit fits the new work area. Two monitors: "next screen" in the cockpit moves it.
9. Quit the app and start it from the icon (not "Restart now"). Expected: the app starts, starts itself once more (a short flash), and the cockpit is there again. If instead Settings says "The cockpit stopped, so this interface came back", the second start was still a Wayland client: write that down, with the log line `[Main] cockpit: starting again as an X11 client` if it is there.
10. "Classic interface" in the cockpit: the main window comes back; the next start is a Wayland client again (`xlsclients` no longer lists it).
11. Look at the main window at 125 % or 150 % scale under XWayland: sharp or soft.

Not done, and why:

| Gap | Where | Size |
|---|---|---|
| Whether the second start with the switch on the command line works from every way of starting (icon, autostart, AppImage) | all Wayland desktops | one hand test |
| The cockpit as a real Wayland window (layer-shell): Electron has none. The app is an X11 client instead, with what that costs (table above) | all Wayland desktops | large |
| The cockpit's keys over native Wayland windows on GNOME and KDE (the GlobalShortcuts portal) | GNOME, KDE through XWayland | medium |
| KDE, Hyprland, Sway through XWayland: only the general X11 way; nobody looked at what each does with "above the others" and a window that is not focused | those desktops | unknown until seen |
| COSMIC: the keys are not taken out of COSMIC's shortcuts when the cockpit is turned off; the cockpit does not step aside for a system file dialog or for the main window's question | Pop!_OS COSMIC | small each |
| With two monitors on X11 the screen picture may be one picture of both, and the brightness behind the cards is then read from the wrong place (the glass is denser or thinner than it should be, nothing else) | X11, two monitors | small once seen |

### What that one run does and does not prove

- It covered one distribution, one desktop, one session type, from source.
- It predates the current commit: several UI rounds and the consolidation commits came after (DOC-02).
- The status documents call it "VERIFIED on the owner's Linux PC". In the matrix it counts as history only; every Linux cell is "Implemented but not manually verified" or lower until a run at the current commit is recorded.
- No recorded green CI run exists for the current commit (CI-03).

## 2. What is missing for Arch-based distributions

A run from source on Arch is **not expected to be blocked**: every pinned wheel exists for Linux x64, and `uv` brings its own CPython 3.11, so Arch's newer system Python does not matter for the engines. The system Python is used only by the two helper scripts, which need `python-gobject`; any Python 3 will do. This is predicted from the wheel lists (checked against PyPI on 10 December 2026), not from a run.

What breaks around that, in the order a person meets it:

| # | Problem | Findings |
|---|---|---|
| 1 | `pnpm install` runs a native probe that needs `libxtst`; without it the install fails | packaging audit, table 2.2 |
| 2 | Key storage on a session with no keyring: unresolved, see section 6 | EL-01, NAT-07 |
| 3 | Mouse and keyboard control reach XWayland windows only on Wayland; the sidecar counted steps as done (removed with it on 22 Dec 2026); with no X display the main process is predicted to crash | PY-01, EL-06, NAT-01 |
| 4 | Screenshots, the window list and Awareness need `python-gobject`, a portal backend with Screenshot, and `at-spi2-core`; none is declared or probed, and the system Python path is fixed at `/usr/bin/python3` | PY-02, EL-09, EL-11, PY-27, PKG-14 |
| 5 | The emergency stop shortcut may not register on Wayland, silently | EL-04, UI-07, PKG-07 |
| 6 | Screen control assumes Ubuntu GNOME: `open` presses Super and types, `switch_applications` runs `wmctrl`; no accessibility tree; the voice brain's screen tools are off | PY-10, PY-19, PY-06 |
| 7 | Bash syntax is not normalised by the safety rules; private windows are not kept out of screenshots | PY-07, PY-13, EL-12 |
| 8 | The overlay cannot be clicked (and on Wayland cannot be placed or kept on top); no tray; no push-to-talk shortcut | EL-03, EL-05, UI-06 |
| 9 | Lock and unlock are never seen; "in a call" is never detected; meeting notes record the microphone only | EL-08, EL-10, PY-18, EL-07, UI-08 |
| 10 | Missing tools fail quietly: clipboard tool for non-ASCII typing, X11 screenshot tool, Tesseract data path | PY-11, PY-12, PY-16 |
| 11 | No package can be built, and a built one could not start its engines | PKG-01 to PKG-05, EL-02, PY-03, NAT-05 |
| 12 | The UI has no platform information and its wording names Windows things | UI-01, UI-02, UI-11 |

Smaller Linux items: two config folders that differ only in case (`~/.config/jarvis` and `~/.config/Jarvis`, EL-23); user folders assumed to have English names (PY-21); `pacman`, `yay`, `paru` and friends missing from the "long command" list, and `sudo` cannot ask for a password (PY-22); connectors started from a launcher get a thin PATH and no display or D-Bus variables (EL-16); the engine's parent watch (PY-25); undo store location and saving on file systems without hard links (PY-23).

## 3. X11 versus Wayland

| Capability | X11 | Wayland | Findings |
|---|---|---|---|
| Mouse and keyboard injection | XTest works (robotjs, pyautogui); needs `libxtst`; wrong position when the scale factor is not 1 | no client-side injection. Today only XWayland windows react. Proposed: RemoteDesktop portal (GNOME, KDE); virtual-pointer and virtual-keyboard protocols or `ydotool` (Hyprland, Sway) | EL-06, EL-17, NAT-01, PY-01 |
| Screen capture | portal helper, then X11 grab tools (`scrot`, `gnome-screenshot`, ImageMagick `import`) | portal only; X11 grabs return black or only XWayland windows. One Screenshot call per frame today (slow, GNOME flashes). Proposed: one ScreenCast session with a restore token | EL-11, PY-02, PY-12 |
| Window list and focus | AT-SPI today; EWMH (`_NET_CLIENT_LIST`, `_NET_ACTIVE_WINDOW`) proposed | AT-SPI today, with window-relative coordinates; compositor IPC proposed (`swaymsg`, `hyprctl`, KWin D-Bus) | EL-09, PY-27 |
| Activating another window | EWMH message (proposed) | no general API on GNOME or KDE; compositor IPC on Sway and Hyprland | PY-10 |
| Global shortcuts | `globalShortcut` registers normally | through the GlobalShortcuts portal: needs a portal identity, a consent on GNOME, and a backend that has the interface | EL-04, UI-07 |
| Window placement, always-on-top, bring-to-front | work | `setPosition`, `setAlwaysOnTop`, `moveTop` are not supported; `getPosition` returns `[0, 0]`; saved positions are ignored | EL-03, EL-25 |
| Overlay click-through with hover | Electron's `forward` is Windows and macOS only. The floating bar has no other way yet. The cockpit tells the X server which rectangles take the mouse instead ("The cockpit on Linux"); not run | not possible for a Wayland client, and the overlay cannot be pinned; the cockpit therefore runs as an X11 client under XWayland while it is chosen ("The cockpit on Linux"); not run | EL-03 |
| Clipboard | works | readable only while the app has focus | EL-24 |
| Private-window blackout | possible from window geometry (proposed) | no global window geometry; proposed: refuse the task while a private window is focused | PY-13 |
| Coordinates with scaling or several monitors | one X screen, origin 0,0; mixed DPI unproven | fractional scaling and mixed scale unproven | PY-15 |
| Pointer position | `XQueryPointer` | not available in general; the XWayland pointer goes stale over Wayland windows | PY-01 |
| No X display at all (XWayland off) | not applicable | robotjs is predicted to crash the main process on first use; predicted, not observed | NAT-01 |

Electron 45 runs as a native Wayland client by default (since Electron 38). Forcing the app onto XWayland with `--ozone-platform=x11` is a per-process switch and is one of the options for the overlay (EL-03).

## 4. Per-desktop differences

Read from Electron's documentation and from the portal backends' own repositories. **None of it was tested.**

| | KDE Plasma (Wayland) | GNOME (Wayland) | Hyprland | Sway |
|---|---|---|---|---|
| Portal backend | `xdg-desktop-portal-kde` | `xdg-desktop-portal-gnome` | `xdg-desktop-portal-hyprland` | `xdg-desktop-portal-wlr` |
| Screenshot portal | yes | yes; a flash per call; consent behaviour not verified | yes | yes |
| ScreenCast portal | yes | yes | yes | yes |
| RemoteDesktop portal (input) | yes | yes | no | no |
| GlobalShortcuts portal | yes; binds without a dialog | yes; consent dialog on first bind; GNOME 50.0 / 50.1 denies every bind silently when the app identity does not resolve | listed by the backend; not verified | no |
| Input fallback | not needed if the portal works | not needed if the portal works | `zwlr_virtual_pointer_v1` / `zwp_virtual_keyboard_v1` (`wlrctl`, `wtype`) or `ydotool` | same |
| Window list source | KWin scripting over D-Bus (proposed); AT-SPI today | AT-SPI today; a Shell extension is the alternative | `hyprctl -j activewindow` / `clients` (proposed) | `swaymsg -t get_tree` (proposed) |
| Secret store chosen by Electron | KWallet | gnome-keyring (libsecret) | not recognised as a desktop: may select the unprotected `basic_text` backend even with a keyring running | same as Hyprland |
| App launcher key | Super opens a launcher | Super opens a launcher | Super does not open a launcher | Super does not open a launcher |
| Lock detection through logind (proposed, EL-08) | to be tested | to be tested | `hyprlock` sets `LockedHint` only when started through `loginctl lock-session` | `swaylock`: same |
| Tray icon (proposed, EL-03) | not stated in the audits | needs the AppIndicator extension | not stated in the audits | not stated in the audits |
| Notifications | no extra daemon named by the audits | no extra daemon named by the audits | needs a daemon (mako, dunst) | needs a daemon (mako, dunst) |
| XDG autostart | expected to be read | expected to be read | not read without `dex` or systemd's xdg-autostart generator | same |
| Window buttons | follow the desktop's layout (Electron 43+) | same | tiling: the minimum window size is ignored | same |
| Floating overlay on top | not guaranteed (no always-on-top on Wayland) | same | same; a layer-shell surface would be the real fix, and Electron has no layer-shell API | same |

The capability resolver proposed in [PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 6, decides by probing these (which portal interfaces answer, which sockets exist), not by the desktop's name.

## 5. Dependencies (Arch package names)

Package names are given where the audits give them. JARVIS does not install or check any of these today (PKG-14).

### To run from source

| Need | Arch package | Used for | If missing |
|---|---|---|---|
| Node, pnpm, uv | `nodejs`, `npm`, `pnpm`, `uv` | install, build, the Python runtimes | cannot install |
| X11 client libraries | `libx11`, `libxtst` | robotjs; the `postinstall` native probe | `pnpm install` fails; no mouse or keyboard control |
| System Python with PyGObject | `python`, `python-gobject` | the two helper scripts | no portal screenshots, no window list |
| Accessibility service | `at-spi2-core` | window list, Awareness | no window names |
| Portal and a backend | `xdg-desktop-portal` plus one of `xdg-desktop-portal-gnome`, `xdg-desktop-portal-kde`, `xdg-desktop-portal-hyprland`, `xdg-desktop-portal-wlr` | screenshots; global shortcuts on Wayland | computer tasks fail on Wayland; shortcuts do not bind |
| Secret service | `libsecret` with `gnome-keyring`, or `kwallet` with `kwallet-pam` | key storage | see section 6 |
| Audio | `pipewire`, `pipewire-pulse` | Chromium uses PulseAudio (served by `pipewire-pulse` on Arch) or ALSA for the microphone and playback; `pw-record` for the wake word | the wake word has no recorder unless `parecord`, `arecord` or PyAudio is present |
| glibc 2.34 or newer | (base system; Arch is far newer) | the `better-sqlite3` prebuilt binary | memory is off |

### Optional, by feature

| Feature | Arch package | Note |
|---|---|---|
| Screen reading for computer control (OCR) | `tesseract`, `tesseract-data-eng` | data lives in `/usr/share/tessdata`; the engine runs `tesseract` from PATH and sets no `TESSDATA_PREFIX` (the sidecar's wrong folder, PY-16, went with it on 22 Dec 2026) |
| Media keys | `playerctl` | |
| Non-ASCII typing in computer control | `wl-clipboard` (Wayland), `xclip` or `xsel` (X11) | Bangla text needs it (PY-11) |
| X11 screenshot fallback | `scrot`, or `imagemagick` with `xorg-xrandr` | (PY-12, PKG-09) |
| Wake word through PyAudio | `portaudio` | not needed when `pw-record`, `parecord` or `arecord` is present |
| Switching apps in computer control | `wmctrl` | X11 only; sees no Wayland windows (PY-10) |
| Mic-in-call detection | `libpulse` (`pactl`), or `pipewire` (`pw-dump`) | main process and engine (EL-10, PY-18); "screen kept awake" is read on GNOME only |
| Tray icon on GNOME | `gnome-shell-extension-appindicator` (Ubuntu: `gnome-shell-extension-appindicator`, on by default) | any StatusNotifier host works; Hyprland and Sway: `waybar` with its tray module |
| Notification reader | `systemd` (`busctl`) | live only, while the reader is on |
| Screen lock detection | `glib2` (`gdbus`; Ubuntu: `libglib2.0-bin`) | |
| Reminders while the app is closed | `systemd` with a user session | installed build only |
| Meeting notes: the PC's sound | `pipewire` (`pw-loopback`) | without it the microphone alone is recorded |
| People: proof by fingerprint | `fprintd` (pulls in `libfprint`) | a supported reader and a finger enrolled for the account |
| Screen hands on X11 (the brain's screen tools) | `xdotool`, `xorg-xrandr`; `imagemagick` or `scrot` when Pillow has no XCB | Ubuntu: `xdotool`, `x11-xserver-utils`, `imagemagick` or `scrot`. Without `xdotool` the brain is told "unavailable" |
| Controls by name (AT-SPI) | `at-spi2-core`, `python-gobject` | Ubuntu: `at-spi2-core`, `python3-gi`. Apps without an AT-SPI tree give no list |
| On-screen HUD during computer control | `tk` | Ubuntu: `python3-tk`; for the system Python at `/usr/bin/python3`. On Wayland it needs XWayland |
| Esc-to-stop during computer control | `xorg-xinput` (and `xorg-xmodmap` for the key table) | Ubuntu: `xinput`, `x11-xserver-utils`. X11 only |
| Push-to-talk shortcut on X11 | `python-xlib` | Ubuntu: `python3-xlib`. Without it the portal helper is tried (`python-gobject` and a portal with GlobalShortcuts) |
| Input on Hyprland and Sway (proposed) | `ydotool`; the tools `wtype` and `wlrctl` | the audits name `wtype` and `wlrctl` as tools, not as packages; `ydotool` needs its daemon and access to `/dev/uinput` |
| Temperature gauges | `lm_sensors` | |
| Notifications on bare window managers | a daemon such as `mako` or `dunst` | |
| Autostart on bare window managers | `dex` | or systemd's xdg-autostart generator |
| File-manager and trash actions | `xdg-utils` | |

### To build packages

A `.deb` and a `.tar.gz` were built on Pop!_OS on 16 December 2026 (section 10); the pacman target and `packaging/arch/PKGBUILD` exist and were never built on Arch. The list below is still the audit's proposal for an Arch build machine.

`base-devel`, `git`, `libarchive` (for the pacman target), `xorg-server-xvfb` (for a display-less smoke run). The packaging audit's draft for a `PKGBUILD`: `depends=(gtk3 nss alsa-lib libxtst libx11 libsecret at-spi2-core xdg-desktop-portal python-gobject)`, `optdepends=(playerctl tesseract gnome-keyring kwallet xdg-desktop-portal-hyprland xdg-desktop-portal-wlr ydotool)`, `options=(!strip)`.

## 6. Keyring requirements

JARVIS stores API keys, the cloud session, mail tokens and connector secrets through Electron's `safeStorage` (`electron/services/key-store.js`). On Linux `safeStorage` uses libsecret (gnome-keyring) or KWallet.

- **GNOME and KDE sessions** with their keyring running and unlocked are expected to work.
- **A session with no keyring** (a bare Hyprland, Sway or i3 install): the two audits disagree, and nobody has run it.

| Reading | What would happen |
|---|---|
| EL-01 (Electron audit) | `safeStorage` reports encryption unavailable; the key store fails closed; no key and no sign-in can be saved, so the sign-in screen returns on every launch |
| NAT-07 (packaging audit) | `safeStorage` falls back to the `basic_text` backend, which uses a hard-coded password; the key store's availability check passes; secrets are written with no real protection |

`key-store.js` asks only `safeStorage.isEncryptionAvailable()` (and its async twin) and never calls `getSelectedStorageBackend()`, so the code cannot tell the two cases apart either. **Status: superseded.** The code now reads the backend (`electron/platform/probes/secrets.js`); what a real run showed is in section 10. The full comparison, with the Electron documentation each reading rests on, is in [CROSS_PLATFORM_AUDIT.md](CROSS_PLATFORM_AUDIT.md), section 2.1.

- **A tiling window manager with gnome-keyring installed** can still end up on `basic_text`, because Chromium picks the backend from the desktop name. Proposed: pass `--password-store=gnome-libsecret` when `org.freedesktop.secrets` is owned on the session bus (EL-01).
- **What to set up on Arch until the app handles this itself:** install `gnome-keyring` and `libsecret` (or `kwallet` and `kwallet-pam`), and make sure the keyring is started and unlocked at login. Whether that alone is enough on Hyprland or Sway is part of the same unverified question.
- **Proposed app behaviour (both audits agree):** read the selected backend at start; treat `basic_text` and `unknown` as "no encryption"; show one clear message naming the package to install; keep fail-closed as the default; never switch to plain storage silently.

## 7. Packaging for Arch (not built on Arch)

Written on 10 December, when nothing existed. Since then: `pnpm dist:linux` builds a `.tar.gz` and a `.deb` (built once, section 10), and `pnpm dist:arch` (electron-builder's pacman target) and `packaging/arch/PKGBUILD` exist but were never built on Arch. No AppImage and no rpm. The table below is the audit's plan, kept for the reasons it gives; details are in the audit, findings PKG-01 to PKG-14.

| Route | How | Python runtimes | Notes |
|---|---|---|---|
| AppImage | electron-builder `linux.target: AppImage` | CPython 3.11 (python-build-standalone) and each runtime's packages inside the image, never written to | the image is read-only and mounted at a new path on every start, so the Python launch must be fixed first (PKG-03); needs FUSE or `--appimage-extract-and-run`; cannot declare system packages, so the app must name what is missing |
| pacman package | electron-builder `linux.target: pacman`, or a hand-written `PKGBUILD` that repackages the `linux-unpacked` folder into `/opt/jarvis` | bundled CPython 3.11 in `/opt/jarvis/resources/python-runtime` (Arch's own Python is newer than the pinned `cp311` wheels). Alternative: ship `uv` and a lock file and build the runtimes into `~/.local/share/jarvis/runtimes` at first run | `/usr/share/applications/jarvis.desktop`, `/usr/bin/jarvis`, icons under `hicolor`; `chrome-sandbox` root-owned with mode 4755; `makepkg` refuses to run as root |

Before any Linux release: build on Linux only (the dev machine's runtimes and `node_modules` are Windows binaries: PKG-04, NAT-05); add a `.gitattributes` so `PKGBUILD`, `.desktop` and shell files keep LF endings (PKG-11); test the ASAR integrity fuse on Linux (PKG-06); make icons at 512 px and above (PKG-05).

## 8. Ordered work list for Arch (proposed)

Each step names the findings it closes. A step is done when its cell in the matrix can move, with the evidence the matrix asks for.

1. **A first real run on the owner's Arch PC at the current commit**, before any code change. `pnpm install`, `pnpm engines:setup`, `pnpm ui:build`, `pnpm start`, on the session the owner uses daily and on the other session type. Record: which packages had to be installed, the `safeStorage` backend and whether a key saves (settles section 6), which portal interfaces answer, what the overlay does, whether the stop shortcut binds, the test suites' results. Read one CI run for the current commit (CI-03). This turns "predicted from source" into facts and may reorder the list.
2. **The platform foundation, with no behaviour change**: the contract, the fake adapter and contract tests, the capability service with its probes, the guard test, and the `platform:capabilities` channel to the renderer ([PLATFORM_ARCHITECTURE.md](PLATFORM_ARCHITECTURE.md), section 7.2). All of it can be built on Windows. Closes UI-01's missing channel.
3. **Safety parity**, all testable on Windows: the Bash normaliser (PY-07), the data-folder rule off Windows (PY-08), typed-text review (PY-09), the private-window refusal on the Linux screenshot path (EL-12), the POSIX safety tests made to run on every OS (PY-26).
4. **Honest start-up**: read the secret-store backend and explain it (EL-01, NAT-07); refuse robotjs calls when no X display answers (NAT-01); probe and report missing system packages instead of failing inside a feature (PKG-14, PY-11, PY-12, PY-16); find the system Python by lookup (PY-02, EL-09).
5. **The stop control**: one desktop identity (EL-04, PKG-07), a visible warning and a refusal to start screen work when the shortcut did not register (EL-04, UI-07), a CLI stop for compositors with no GlobalShortcuts portal.
6. **Input and capture on Wayland**: the input adapter with portal and wlroots backends (PY-01, EL-06), one ScreenCast session (PY-02, EL-11), real screen layout (PY-15, EL-17). Then the layers on top: `open` and `switch_applications` (PY-10), the AT-SPI element tree (PY-19), the voice brain's screen tools (PY-06), private windows (PY-13).
7. **Session awareness**: lock and unlock through logind (EL-08), mic-in-call and busy signals (EL-10, PY-18), compositor-native window sources (EL-09, PY-27).
8. **Presence and voice controls**: a tray icon, the overlay's X11 hit test and the Wayland decision (EL-03, UI-06), push-to-talk (EL-05), the HUD as an Electron window (PY-14, UI-12), meeting notes from the sink monitor (EL-07, UI-08).
9. **Packaging**: cross-platform `prepare-dist` (PKG-02), the Python launch that never writes into the install folder (PKG-03, EL-02, PY-03), Linux targets and icons (PKG-01, PKG-05), runtimes built on Linux (PKG-04, NAT-05), declared dependencies (PKG-14), the fuse test (PKG-06), an Arch container job in CI (CI-01).
10. **The rest**: wording per OS (UI-02, UI-09, UI-10, UI-11), closed-app reminders through `systemd --user` timers (EL-21), one config root (EL-23), user folders from `user-dirs.dirs` (PY-21), long-command list and `sudo` note (PY-22), connector environment (EL-16), POSIX shell runner (EL-15), the small engine fixes (PY-23, PY-25, PY-28), one pinned computer-runtime lock (PY-24).

## 9. Where Linux work can be checked

| Place | Good for | Not good for |
|---|---|---|
| The Windows dev machine | contract tests with fakes, the safety tables, parsers from recorded fixtures, launch planning | anything that needs a Linux desktop |
| WSL on the dev machine | WSL 3.0.5 was installed on 10 December 2026 but is not usable yet: it needs a restart and CPU virtualization enabled in the firmware. Once it works: install, start-up, the engines, the test suites, native builds | WSLg has its own compositor, so it cannot show KDE, GNOME, Hyprland or Sway behaviour: portals, shortcuts, overlay, keyring choice, input |
| GitHub's `ubuntu-latest` runner and an `archlinux` container | the suites, native module loading, a display-less smoke run under `xvfb-run`, package builds | real desktops, Wayland, audio devices |
| The owner's Arch PC | everything marked "Not verified on Linux" | |

The test layers and the benchmark task list are in [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md).

## 10. Verified run: Pop!_OS 26.04, COSMIC on Wayland (16 December 2026)

Run on the branch `linux-production`, on a 4-core PC with 5.7 GB of RAM and no camera. "Verified" here means it was done on this PC, not predicted.

| Area | Result |
|---|---|
| Packages | `pnpm dist:linux` builds `Jarvis-1.0.0-linux-x64.tar.gz` and `Jarvis-1.0.0-linux-amd64.deb`. `tools/build-linux.js` keeps electron-builder's temporary files on disk, because a `/tmp` tmpfs of a few GB fails the deb with `EDQUOT`. `apt-get install --simulate` resolves every dependency: `libgtk-3-0` and `libatspi2.0-0` are provided by the `t64` packages. |
| Read-only install | With the resources copied to a read-only folder, the voice runtime starts from a stand-in venv in `$XDG_STATE_HOME/jarvis/venvs`, and pipecat, aiortc, google.genai, onnxruntime, claude_agent_sdk and docx import. |
| Launcher pairing | `jarvis.desktop` plus `app.setDesktopName('jarvis.desktop')` on Wayland; under X11 the window class is `('jarvis', 'Jarvis')`, matching `StartupWMClass=Jarvis`. |
| Keyring | With GNOME Keyring the backend is `gnome_libsecret` and secrets are reported protected. With `--password-store=basic` the app starts, Settings reports secrets as "Partially supported (basic_text)" with the fix to install a keyring, and Face Lock refuses to save. |
| Screen lock | **Not seen on COSMIC.** COSMIC's `org.freedesktop.ScreenSaver` offers only Inhibit and never sends `ActiveChanged`; its locker runs from `loginctl lock-session` and listens to logind. The capability report says "Partially supported" on COSMIC. A logind watcher needs a manual lock and unlock test first, since COSMIC may never announce the unlock. |
| Memory | The packaged app, idle with no engine running, held a flat ~450 MB (main tree plus children) over a 3-minute sample. |
| Test switches | A packaged build ignores `AXE_SMOKE`, so its sign-in screen cannot be skipped. |
| Other checks | Portal screenshot (1920x1080, file removed afterwards), 52 `.desktop` apps found, `globalShortcut` registers, robotjs and better-sqlite3 load, `pw-record` records the mic, autostart on and off, playerctl with no players. The AT-SPI window list works but does not list COSMIC's own apps. Input works only through XWayland. |
| UI walk-through (dev build, test profile) | 45 screens, 19 tabs, 142 controls, no JavaScript errors and no crash screens. |

