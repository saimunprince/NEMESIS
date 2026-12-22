# Changelog

All notable changes to Jarvis. Newest first. Sections follow Keep a Changelog (Added, Changed, Fixed, Security).

## Unreleased (20 December 2026, self-awareness, branch `self-awareness`)

Off by default, behind one switch in Settings > AI brain. Built and covered by automatic tests; **not tried by hand** (the app was not started with it, and no real conversation was held). Plan and status: `docs/SELF_AWARENESS_PLAN.md`, section 8.

### Added
- Jarvis can answer questions about itself from records the app can show: who it is and what it is for, which model it is using, what it can and cannot do right now and why, how this PC and its services are doing, what is stored in memory, what it is working on, its last recorded mistake, and what it would improve. Where there is no record it says so; it does not guess.
- Short records of its own work, written by fixed rules with no model asked: a decision record when a task or workflow starts, a step is refused or approved, or another brain is taken after a failure; and one reflection per finished task and per turn in which something went wrong.
- Improvement proposals found by fixed rules over recorded numbers (a tool that keeps failing, a failure that repeats, unconfirmed memories nobody used, memories that disagree, work waiting for something a person can switch on). A proposal is only a note: accepting it changes nothing by itself.
- A "Self" page beside Status, shown only while the switch is on and, with People on, to the Owner or an Admin. It shows identity, system, abilities, memory, work, decisions, reflections, proposals with Accept and Dismiss, the last snapshot, and a button that clears the kept records. Values that were not read say "Not measured". English and Bangla.

### Security
- Nothing in this feature can change code, a permission, a key, a safety rule, a setting or a skill. The brain's two tools only read; it cannot write a record, accept or dismiss a proposal, or take a snapshot. Every text passes the redaction before it is kept or shown. Nothing runs while the app is locked, and the writers rest for 15 minutes after the emergency stop.
- It says plainly that it is a program, is not conscious and has no feelings.
- Review fixes (22 December): the text of an approval question (the command, the typed text, a task's goal, a scheduled prompt) is no longer kept in a decision record, only the kind of step; a failure's reason is kept as a class name, not as words; reading decision records or reflections back now counts as outside content for the taint gate; more secret shapes are redacted (Banglish and Bangla password and PIN sentences, card numbers, passwords in common commands); with People on, a task's words are kept only when the Owner or an Admin is the person here; the kept snapshot leaves out the character's description.

### Fixed
- A task whose engine process only went away is no longer recorded as stopped; its real ending is recorded when it comes.
- A turn whose effect could not be checked yet (an app that was started) is no longer recorded as a mistake.
- A refused tool's record no longer names the safety rules as the cause when the event does not say which gate refused it.
- An open proposal says whether the last check still found it, and the Self page is told when the loop keeps a snapshot or touches a proposal by itself.
- The Self page shows a mistake's number and detail, "Not measured" for a database state that was not read, and "Nothing recorded" for an empty list of engines or services.
- Records past their keeping time are removed when the feature is switched off.

## Unreleased (19 December 2026, wave 2, branch `wave2`)

### Added
- Workflows, off by default: Jarvis can plan a job of several steps, show the plan and wait for a yes when any step is of medium or high risk, then do and check one step at a time. It keeps its place across a restart, can be paused, resumed and stopped, and never does screen steps from a schedule.
- Finding things on the screen by name, off by default (with local screen reading): Jarvis finds a button or text by its name or the words on it, first from the app's own controls, then from text it reads on this PC, and clicks only when exactly one thing fits; when two fit equally it asks.
- What Jarvis is about to do on the screen is shown: a box round the target before it acts, a ripple when it clicked, and a "not done" mark with the reason when a check stopped it. The step list says "Not done" or "Partly done".
- One table of what may run from where (this PC by voice or typing, the phone, a background job), written down beside today's answers only ("log" mode, the default).
- Settings > AI keys says which saved items were written without a keyring and which keys last only until the app closes. The account card says when this run's sign-in could not be saved.
- The Android companion app has its screens: setup, sign-in, linking, talking to the PC, tasks, approvals, sending a photo, device details and a stop button. Not tried on a phone yet.

### Changed
- The two screen checks that stop Jarvis when the screen changed since it last looked, or after three actions that changed nothing, are on by default now that their review findings are fixed. `[screen] strict_checks = false` turns only these two off.
- Typing or key presses that move the focus part way (a Tab, a Return, Alt+Tab) are sent in parts, with the focus and password checks again before each later part; a stop there says what was already typed.
- The orb's moving text is drawn in far fewer steps per frame (about a third), with the same look.
- Connectors, smart home, mail and calendar settings say "saved" only once the file is on disk, and say why when it was not.

### Fixed
- The pinned phone-page library failed its own check on Windows checkouts that convert line endings; the vendored folder is now kept byte for byte.
- Mail and smart-home pages showed two new storage errors in English in the Bangla interface.

### Security
- Phone requests, the engine's tool questions, the app's sensitive channels and a typing action with a command window in front are compared with the rule table and every disagreement is written to the security log. Nothing is refused differently unless the owner switches the table to "enforce" (phone requests only).
- A workflow planned after reading outside content carries that mark to every later step, so its typing and key presses still ask first.
## Unreleased (19 December 2026, ideas seen in Roamies, branch `roamies`)

Ideas only: no code, art or text was taken from Roamies (AGPL-3.0). Each new feature is behind its own switch, off by default, and none has been tried by hand yet (`docs/ROAMIES_IDEAS_PLAN.md`, "Status"). macOS and Linux: not verified.

### Added
- Ask about an area of the screen: Ctrl+Shift+A (Ctrl+Option+A on a Mac) or a button on the floating orb dims the screen; drag a box and ask. Only the cut-out is offered to the brain, through the usual screen-picture rules.
- Ask beside the mouse: Ctrl+Shift+Space opens a small question box beside the pointer; the answer shows there and the main window stays closed.
- Commitments on the Memory page: what you said you would do, with Done, Change time and Forget, and one reminder when it is due (not while locked, not in quiet hours).
- Answer cards: a table, bar chart, timeline, flowchart or short quiz beside the floating orb or the mouse, drawn by Jarvis from checked data, without taking the keyboard focus. Pin, enlarge, copy and close.
- The floating orb can stand at the top centre (as before), in the bottom-right corner or beside the mouse, on the screen the mouse is on.
- Replies under the floating orb, with a pin and "Keep replies up".
- Keep the floating window out of screen pictures (Windows 10 version 2004 and later, macOS).
- Lite mode for small local models; "Can see images" for an Ollama server and a typed model ID; replacing a model the provider has retired (same provider and kind only, never in local-only mode); tokens and cost on Home.
- Commands from a second start (`--talk`, `--ask`, `--area`, `--show`, `--stop`) for desktops that give apps no global hotkeys. `--stop` always works.
- Install a skill from a GitHub link, with a preview, a confirmation and a "From the web" badge.
- Routine rows say how the last run started and when a routine rests after failed runs.
- A signature check for future updates (Ed25519, checked copy, no downgrade). Nothing calls it yet: there is no updater and no release key.

### Changed
- Reduced motion no longer stops the orb: it keeps moving, more slowly and gently. A new "Follow the system setting" switch (on, as before) decides whether the system's choice counts.

### Fixed
- A routine resting after failed runs showed a "next run" that would be skipped.
- The pinned phone-page library file is kept byte-exact on Windows checkouts (it was checked out with Windows line endings, so its pinned check failed).

### Security
- A skill installed from the web makes every action that changes something ask first while it is turned on, as after reading a web page; its listing text is shown before install, and a listing that tries to steer the brain is refused.
- A screen-area question that names an unknown area is refused; it never becomes a picture of every screen.
- A model marked "text only" gets no screen, camera or browser pictures, also as a fallback.

## Unreleased (19 December 2026, desktop agent, branch `desktop-agent`)

### Changed
- Documents brought in line with the code (no code changed): the security audit, the repository audit and the status tracker said the outside-content question (taint gate) was off by default; it has been on in every turn that read outside content since 9 December. The repository audit said there was no sign while Jarvis looks at the screen; there is one (an edge glow and label on the screen being pictured, and a screen flag in the privacy strip).
- A fresh test baseline was recorded before the desktop-agent work starts (all six suites, no failures; `docs/TESTING_STRATEGY.md`).
- Between two screen actions in one reply, Jarvis now waits until the screen is still (at most 0.6 s) instead of a fixed 0.12 s pause.

### Added
- Checks around every action Jarvis takes on the screen (on by default; they only refuse more): it does not click or type when the screen changed since it last looked, when a different window came to the front, or into a password box; it finds a named control again right before clicking it; it says when an action changed nothing, and stops after three such actions in a row or after three tries on a screen that never settles.
- Window and app tools for screen control: list, bring to front, minimise, maximise, restore, move and close windows (closing asks first), and start an app from the Start menu or Program Files (command shells and script hosts refused). Only where screen control is switched on.
- Local screen reading, off by default: reading the text on the screen on this PC (Windows' own text recognition; what it reads counts as outside content) and waiting for the screen to change. No picture leaves the PC for these.
- One emergency stop: Ctrl+Alt+Esc, the screen overlay's Esc and Stop, and the floating window's Stop now stop Jarvis's screen work, its open questions and its background work together, and screen actions stay refused until the user speaks again. Before, the overlay's Stop did not reach the engine's screen work.

### Security
- Text read off the screen marks the turn like web text: typing and key presses after it ask first.
- Key presses that write characters into a password box are refused like typing.

## Unreleased (14 December 2026)

### Added
- Gesture control has its own window in the interface built from `src/renderer` (`features/gesture`): the ring round the pointer, hand tracking, and the gestures of the guide. Not yet tried with a real hand and camera.

### Fixed
- The first message of a conversation froze the window for 12 s on some graphics cards while Chromium waited for hardware video encoders. Hardware video encoding is off (the interface encodes no video); `JARVIS_HW_VIDEO_ENCODE=1` keeps it, to compare. First answer with the engine up: 19.0 s before, 7.0 s after on the development PC.

- Jarvis learns from conversations again: chats saved by the interface reach the memory store, and the digest that keeps what matters runs with the user's own Gemini or OpenRouter key (the classic page used to do both).
- A companion's name in Bengali, Devanagari and other scripts that write vowels as marks is accepted (it was refused).
- A background thought, world brief or visual stopped in the same instant it started now ends properly (it stayed listed and could block later ones).

- Memory import takes more than Jarvis's own export: a text file or Markdown list (one thing per line or item), a CSV / TSV table, and JSON or JSON Lines from elsewhere. Every line goes through the store's own rules (secrets stripped, what is already there skipped, nothing removed). The memory digest also works with only a Claude key.

### Removed
- The classic interface: the compiled bundle (`dist/index.html`, `dist/assets`, `dist/jv-*`), its readable copy (`dist-src`), the pieces `electron/preload.js` drew into it, `tools/patch-bundle.js`, `tools/lang-rules.js`, `tools/narration-check.py`, the media only it used (`dist/audio`, `dist/avatar`, `dist/earth`, `dist/vendor/mermaid.min.js`, `dist/audio-processor-worklet.js`) and its tests. Every window is now a page of `dist/next`. The switch between interfaces (`ui:get`, `ui:set`, `ui.json`, `JARVIS_UI`) is gone, and with it talking to the "classic voice"; the work desk (the classic lane) stays.
- The page server no longer answers an unknown address with a page: it is a 404.
- 118 more channels that only the classic page called (old JSON stores, old settings, old account and licence steps, the tutorial video, the direct file / window / process / web-search channels, the screen sidecar's page channels and others), with their handlers, checkers and three handler files. The page can now call 249 channels, each with a caller. `fs-policy.js` keeps only its read rules.
- 13 main-process handlers that only the classic page called, and no page could reach any more: `system-exec-command`, `system-cancel-command`, `system-fs-op`, `http-fetch`, `kill-process`, `keyboard-press`, `keyboard-type`, `desktop-mouse-move|click|drag|toggle`, `desktop-scroll`, `desktop-open-application`; with them `whatsapp-handlers.js`, `shell-runner.js`, `process-policy.js` and their tests. `node tools/check-ipc.js`: allowlist 369, handled 369, unreachable 0.

### Security
- SA-25: a shell command that fetches from the web, or reads a file from Downloads or a mail / chat folder, marks the turn as having read outside content, so the next command is asked first.
- SA-22 (partly): secret files and key-like environment names are refused when read from inside an interpreter one-liner or as `env:NAME`.
- SA-23: a download with no output name followed by a run is refused (`wget …/a.sh; ./a.sh`).

## Unreleased (7-8 December 2026)

### Added
- New UI: the stage is a command centre. The core shows 13 real states; a left wing shows this PC (CPU, memory, storage, battery, network, the app's own use; "Unavailable" where the machine gives no value); a right wing shows the engine, model, where processing happens, tools, memory, screen reading, tasks and approvals. The top bar always shows microphone, screen reading and local or cloud. A waveform follows the real audio. "Stop all" appears while Jarvis is working. Settings > Interface has three visual quality levels.
- New UI: a short start-up list shows what is ready (model, this PC, to-dos, background work, wake word, voice engine) from the real answers; any key skips it; it can be switched off in Settings > Interface.
- New UI: screens open by command. Typing only "open memory", "open voice settings" or "go back" (English, Banglish or Bangla) works at once with no model; when asked in other words or by voice, Jarvis opens the screen with a new `show_screen` tool.
- New UI: while Jarvis works the screen or the browser, the stage lists each step with where it acts and how it ended (typed text is never shown, only its length). The words heard so far appear under the waveform when the speech engine sends them.
- New UI: the Memory page has a Map view: memories grouped by type, with an arrow from a replaced memory to its replacement.
- New UI: a command launcher (Ctrl + K, or the search button): type to find a page, a drawer tab, voice, "Stop all", visual quality and more.
- New UI: optional interface sounds (Settings > Interface, off by default): a quiet tone when the microphone opens, a tool starts, a turn finishes, approval is needed, or something goes wrong.
- New UI: its own floating window. With "Float on the desktop when minimised" on (Settings > Interface), a notch at the top of the screen shows Jarvis's state; under the pointer it opens to the core, the microphone, stop, "open Jarvis" and a small menu.
- New IPC channel `system:metrics` (read-only machine numbers for the new UI).
- Audit documents for the upgrade brief: `history/REPOSITORY_AUDIT.md`, `ARCHITECTURE.md`, `SECURITY_AUDIT.md`, `PERFORMANCE_BASELINE.md` (first measured numbers), `history/IMPROVEMENT_ROADMAP.md`, `history/IMPLEMENTATION_STATUS.md`.
- A turn that ends with no answer shows a card on its bubble (stopped / could not answer / no answer) with Copy and Retry. Interrupted replies keep their words and are marked "Interrupted".
- Lean mode (small Ollama models): saving and forgetting from the first message in English, Banglish and Bangla; a save made in the middle of a chat is known on the next turn.
- Voice benchmark: full run on TTS-made audio (61 lines, 4 audio variants, Whisper base and small). Base stays the default. See `docs/VOICE_BENCHMARK.md`.

### Changed
- New UI: the home screen is rebuilt to the owner's design. A 3D orb fills the window and follows Jarvis's real state and the live audio; eight readings curve round it ("N/A" where this PC gives none); the state, your last words and the newest reply sit under it; one bar holds the microphone, the text box, send and "Stop all". The conversation, system readouts and work lists are in a drawer on the right. The Visual Hub opens over the orb. Without WebGL the flat core is drawn instead. New build dependency: three.js.
- New UI: start-up shows the orb gathering from scattered points as the real checks answer, in place of the list of checks.
- New UI: at rest the home says "Standby" in the orb's own cyan, not a grey "Offline": nothing is wrong, the line to the voice engine opens at the first message.
- New UI: the orb no longer washes out to white with the microphone open; the top bar fits beside the window buttons at every width; the reply line under the orb starts at a word and leaves out voice directions.
- Local brain (Ollama): the user's turn comes first; background jobs wait or stop.
- New UI: the core animation draws at 30 frames a second while nothing is happening and slower when the window is not in front (effect on GPU use not yet confirmed, see `docs/PERFORMANCE_BASELINE.md`).
- Face Lock screen is fully opaque with one status pill; decorative marks removed from the dial.

### Fixed
- The wake word listener ends by itself when the app's process is gone (crash, Task Manager), so it can no longer stay behind with the microphone open.
- The Python tests no longer contact a fixed LAN address when `JARVIS_OLLAMA_URL` is not set.
- An unreachable Ollama server no longer hangs a turn: a fallback brain is used or a plain error is shown.
- A brain that fails to start no longer swallows later lines; the turn fails with a plain message and a Retry card.
- A reply that claims to have saved, sent or opened something with no matching tool call is replaced by an honest line.
- Lean mode: copied system-prompt text and tool calls typed as text or as markdown links are never shown or spoken.

### Removed
- Eight `electron/services/` modules that nothing loaded (8 Dec 2026; listed in `docs/ARCHITECTURE_MAP.md`, section 10).

## Unreleased (3-4 December 2026)

### Added
- **New UI with its own source** (`src/renderer`, React + Vite): chat, full Settings, Memory, Skills and Character pages, earlier-chat history, Visual Hub, Your World brief and headlines, Notes and To-dos, first-run setup, Face Lock (PIN), info and browser windows, approval / task / status / clipboard panels, full Bangla strings. Switch between Classic and New in the app (`ui:get` / `ui:set`); Classic stays the default.
- **Classic UI rounds 7-10**: living avatar and globe on the home screen, Today headlines and Recent chats, live tool activity at the avatar, rounded one-border style, chat markdown (code with Copy, links, tables, quotes), Copy and Retry under replies, "Jump to latest", Bangla for the app's own pieces.
- **Export diagnostics** (Settings): saves versions, settings and recent logs to a file you pick; keys, tokens, emails, phone numbers and home paths are removed first.
- **Memory 2.0** (memory schema v4): facts carry when they were true; recall prefers current facts and marks old ones as past; people and things named in a question pull their linked memories first. New `memory:entities` / `memory:entity` channels.
- **Lean mode for small-context Ollama models**: the model's context size is checked, and a short prompt (safety rules kept) with up to 11 key tools is used when it is small. Fallback brains and the Classic work desk use it too. An 8k model that used to fail now answers (prompt 15.5k -> 3.8k tokens).
- **Skill developer kit**: `tools/skill-dev` (new, validate, inspect, test, install / remove), three example skills in `examples/skills/`, `docs/SKILLS_DEVELOPER_GUIDE.md`. New skill permission `none` for skills that only talk.
- **Benchmarks**: memory recall (`tests/node/memory-bench.test.js`), screen control on Notepad / Calculator (`jarvis-computer/bench`, `docs/history/COMPUTER_BENCHMARK.md`), offline listening in Bangla / English / Banglish (`tools/voice-bench`, `docs/VOICE_BENCHMARK.md`, partial at this date; the full run is under 7-8 December).
- Classic work desk saves to the app's memory instead of writing files.

### Changed
- Quick tools (memory, notes, to-dos, notifications, media, clipboard) run without the speak-first hand-back, with one automatic retry if a save never ran.
- To-dos are always saved in English.
- An Ollama context-window overflow is reported as "context too small" and not retried.
- Home-screen animations pause while a window covers them and slow down when idle (GPU 83-97% -> 3-31% with Settings open).

### Fixed
- Offline Whisper dropped Bengali letters that were split across two tokens; tokens are now joined as bytes before decoding.
- Screen control: `type_into` checks the field still has focus every 4 characters and before Enter, so typing stops when another window comes to the front (found by the screen-control benchmark).
- Electron 45: clipboard read / write with HTML and pictures moved to the async API; navigation guards read the new event object. A test keeps removed Electron APIs from coming back.
- Tool calls written as plain text no longer reach chat or voice.

### Security
- The voice engine token stays in main. The page gets a placeholder; main adds the real header only for requests to the engine port from the app page.
- `.env` and environment-variable keys are used only in development builds (E-26).
- Every IPC channel checks its arguments (0 unchecked).
- Neither the brain nor the page's command channel can write into `~/.claude` or `~/.claude.json`.

## Unreleased (3 December 2026): Linux

### New
- **Jarvis runs on Linux** (tested on Ubuntu 26.04, GNOME on Wayland): `pnpm install`, `pnpm engines:setup`, `pnpm start`. `pnpm linux:desktop` adds a launcher entry with the name and icon.
- The Python runtimes build on Linux: `pywin32` is installed on Windows only, the bundled-Python link points at the prefix (`python-runtime/python/bin`), the computer runtime skips the Windows-only packages, and the wake runtime no longer needs PyAudio.
- The brain uses **Bash** on Linux and macOS (PowerShell on Windows, as before). The prompts and the PC facts name the right OS and shell (`jarvis_voice/hostos.py`).
- **Screenshots through the desktop portal** (Classic screenshot tool, Awareness, the computer sidecar), so they work on Wayland without a "share your screen" dialog.
- **Open app** by launcher name from `.desktop` entries, with the Windows names people say ("notepad", "file explorer", "cmd") mapped; **window list / focused window** and the Awareness focus watcher through the accessibility service.
- **Media control** through `playerctl`; **Start at sign-in** through an XDG autostart entry; the wake word reads the microphone through `pw-record` / `parecord` / `arecord` when PyAudio is missing.
- No system title bar on Linux (window buttons are drawn over the page, as on Windows); PNG window icon.

### Security
- Linux rules in both command policies (`jarvis_voice/safety.py`, `electron/services/command-policy.js`): `rm -rf /`, `~` and whole system folders; `sudo` / `env` / `nohup` in front of a command; `mkfs`, `dd of=/dev/…`, partition tools; `crontab`, `systemctl enable`, `at`; new accounts and `sudo` group changes; turning off the firewall or AppArmor; `/etc/shadow`, the GNOME keyring, `secret-tool`; recursive `chmod` / `chown` on system folders; writes to shell profiles, `~/.config/autostart` and user systemd units. Power-off, package removal, network-off and emptying the trash are recognised for the optional approval.
- The file tools refuse writes into Linux system folders and reads of the keyring and `/etc/shadow`; background tasks refuse system folders and `~/.config` as a workspace; `kill-process` protects the desktop session (gnome-shell, PipeWire, D-Bus, NetworkManager and the rest).
- Stopping an engine on Linux now ends its child processes too (the process table is walked; process groups were never set up, so only the top process used to die).

### Fixed
- Path handling that assumed backslashes: the untrusted-content gate treated every file write as outside the data folders on Linux; `file:////home/…` research sources were refused.

### Not on Linux yet
- Mouse and keyboard control reach XWayland windows only on a Wayland session (it needs the remote-desktop portal). Face Lock, the push-to-talk shortcut, the wallpaper mode, the computer-control HUD, reminders while the app is closed, the New lane's own screen hands and a Linux installer are not there.

## Unreleased (work of 2 December 2026, committed on branch bangla-english-and-fixes)

### New
- **Local AI brain (Ollama)** as the main brain or as a fallback; automatic switch to the next configured brain when one fails (rate limit, unreachable).
- **Background tasks** with a plan, steps, evidence, priority, deadline, pause/resume, "needs your answer", safe recovery after a crash, and specialised agents (research, planning, memory, read-only coding, security review). **Task panel** in the app (pill at the bottom left) and a task card on the phone.
- **Jarvis status panel** (profile menu): AI providers and usage, background processes, notifications and quiet hours, linked phones (with Remove), and the security log.
- **Deep research**: your own links and local files (including PDFs, via pypdf) as sources, cited comparison tables, and a history the brain can search ("past research").
- **Notification centre** with quiet hours, PC health alerts, reminders that fire without a voice session.
- **Undo** for file changes made by the brain; optional **approval** before irreversible actions; **clipboard quick actions** (opt-in).
- **Memory**: where each memory came from, guesses marked "(maybe)", duplicates merged, contradictions kept with the older one marked, export and import.
- **Skills**: version, permissions and requirements in the skill file; saving asks first and says which new permissions a skill gets.
- Premium start-up animation; UI polish (chips, to-do card, avatar glow).

### Security
- Fixed: navigation guard bypass, IPC accepted from any frame, `dist-src` served through `%2e%2e`, open CSP (no remote script, no eval now), commands from the page run without any check (now a deny list in main), skills saved silently, phone page on every network interface, open feedback bridge, plaintext key fallback, keys in logs, planner code `eval`, shell tricks that slipped past the brain's policy (93 cases), secrets readable through the shell, local-network fetches from tasks and research.
- New `security.log` with refused calls, blocked pages, blocked commands and approvals.
- The voice engine restarts itself after a crash (with limits); the computer sidecar stops after a crash loop.

### Changed (stricter than before)
- One-line download-and-run, `cp .env.example .env`, creating scheduled tasks or services from a command are refused.
- Visual Hub reads files outside your user folder only if the folder is imported.
- The phone page is served only on the PC's private LAN address (not Tailscale).
- A memory file from a newer app version is not opened until the app is updated.
- Undo history is cleared when the engine restarts.

### Platform
- Electron 34 → 45.6.0 (supported release), better-sqlite3 12 → 13 (prebuilt, no compiler), Electron fuses set on the installer build.

### Security (later the same day)
- Key files use the async `safeStorage` API (decrypted once at start, written in the background, flushed on quit).
- Skills that declare permissions are held to them in the engine: while such a skill is active, tools outside its list are refused and logged.
- The page can no longer ask for the Groq or OpenAI key.

### New (evening)
- **Voice without internet**: Cloud / Auto / Offline in the profile menu; offline listens with Whisper and speaks with Piper (English) or Mimic3 (Bangla) on this PC.
- **Browsing for the brain**: a locked-down browser inside the app (public sites only, no passwords or payments, no downloads).
- **Visual Hub** can read files on your own drives (D:, E:, USB); system folders and secrets stay off limits.
- **Taint gate**: with "Ask before irreversible actions" on, Jarvis asks before running commands, writing files, starting background tasks or scheduling after it has read a web page, the screen, the clipboard, messages or a downloaded file in the same turn.

### Later still
- Memory can search by meaning through your own Ollama (needs an embedding model such as `nomic-embed-text`).
- The page no longer holds your Gemini or OpenRouter key; the app adds it to requests itself.
- Buying, paying, signing up or sending in the in-app browser always asks first.
- Offline listening model choice: Whisper Base (fast) or Small (more accurate).
- The installer checks that its app files were not changed (ASAR integrity).

### Even later (3 Dec)
- Choose the AI brain in the app: Ollama server and model, and a backup list for when it fails.
- Skill editor: set a skill's version, permissions and platforms.
- Reminders show even when Jarvis is closed (Windows Task Scheduler).
- Retired AI models are replaced by the newest stable one of the same kind automatically.
- Screen control uses Windows' accessibility tree first (more precise clicks and typing).
- "Hey Jarvis" works offline.

### Fixed
- The first request to the engine right after start-up could fail ("fetch failed").
- Media controls never reached the PC; classic voice repeated a line after a tool call; to-do card overlapped loading boxes.
- Python tests wrote usage lines into the real Documents folder.
