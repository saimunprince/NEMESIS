# Ideas from Roamies: plan

Status: written 19 Dec 2026. **The owner said go on 19 Dec 2026** ("sob kichu plan kore rakho, r jodi
paro alada agents diye kaj suru kore deo"). Work runs in the worktree `NEMESIS-roamies` (branch
`roamies`). Each item is behind its own switch, off by default, until the owner has tried it. R8 to R18
were added after a second look at Roamies's README and release notes (its source still unread).

## 1. Source and licence

[Roamies](https://github.com/KenKaiii/Roamies) (KenKaiii) is a desktop AI companion. An animated
character on the screen answers questions about the screen, walks the user through apps, keeps
reminders and draws charts beside the work. It is built on Tauri (Rust) with a Node sidecar.

Roamies is licensed **AGPL-3.0**. Putting any of its code, art or text into Jarvis would oblige us
to publish all of Jarvis under the AGPL, which rules out selling it. So:

- **Ideas only.** We take no code, no art or character, no wording and no file layout.
- Every item below is designed from Jarvis's own code and documented OS APIs.
- Only Roamies's README was read (19 Dec 2026). Its source code was not opened and must stay unread
  by whoever builds these items, so the work stays clean-room.
- When an item is built, `docs/SOURCE_PROVENANCE.md` gets a row: "idea seen in Roamies (README
  only), no code or assets taken".

## 2. What Jarvis already has

These Roamies features need no work. Jarvis already does them:

| Roamies feature | Jarvis today |
| --- | --- |
| Push-to-talk, hands-free voice | `push-to-talk*.js`, wake word, voice engine |
| Reminders and recurring jobs | `routines.js`, `cron.js`, `voice-reminders.js`, `context-reminders.js` |
| Connect apps over MCP | `electron/services/mcp/` |
| Local models (Ollama, LM Studio, OpenAI-compatible) | Model settings, local-only mode |
| Click and type in other apps | Desktop agent (`docs/DESKTOP_AGENT_PLAN.md`, wave 1) |
| Floating character outside the app | `desktop-presence.js` (floating orb), living wallpaper |
| Follow-up after an event ("how did it go?") | `follow-ups.js` |

## 3. The items

Size: **S** about a day, **M** a few days, **L** a week or more.

### R1. Jarvis's own windows stay out of its screen pictures (S)

**What the user gets.** When Jarvis looks at the screen, it no longer sees its own orb, overlay or
"looking" glow and gets confused by them ("I see a glowing ball in the corner").

**How.** Mark Jarvis's own on-screen windows so screen capture skips them: the floating presence
window, the computer-use overlay (`computer-overlay.js`) and the look glow (`look-sign.js`). Electron
offers `BrowserWindow.setContentProtection(true)`. The main window is left alone: the user may want a
picture of it.

**Care.**
- The call goes through `electron/platform`, with no new `process.platform` check elsewhere.
- Windows 10 2004 and later can drop the window from the picture. Older Windows draws it black, so
  test which one Electron's current version uses.
- macOS hides it from capture. Linux has no such switch: there nothing changes.
- A protected window is also missing from the user's own screenshots and screen shares. A setting
  says so and lets the user turn it off.

**Done when.**
- A screen picture taken while the orb, overlay and glow are visible shows none of them on Windows
  and macOS.
- The setting turns this off.
- Tests cover the platform call and the setting.

### R2. Ask about an area of the screen (M)

**What the user gets.** The user presses a hotkey or the button on the floating orb. The screen dims
and the user drags a box round anything: an error, a chart, a form field. Then the user asks:
"what's this?", "eta ki bolchhe?". Jarvis answers about that box only.

**How.**
- A new full-screen selection window on the screen under the mouse draws the box. Esc cancels.
- The selected rectangle is cut from a picture taken by `screen-shots.js`. Only that crop goes to
  the brain, with the question (typed or spoken).
- Later step: circle the area with the mouse while talking (a freehand loop, turned into its
  bounding box).

**Care.**
- Only the cropped part leaves the PC. The screen flag in the privacy strip lights while the
  selection window is open.
- The existing rule for sending screen pictures to a cloud brain applies unchanged. In local-only
  mode the crop goes to the local model, or Jarvis says it cannot look.
- Several monitors with different scaling: the box must map to the right pixels. Test on the
  owner's two-monitor setup.

**Done when.**
- Box, question and answer work by voice and by typing.
- Esc leaves nothing behind.
- The crop is correct on both monitors.
- Tests cover the rectangle-to-pixels mapping.

### R3. Commitments: what you said you would do (M)

**What the user gets.** The user says in passing, "I'll send the invoice tomorrow" or "kal
dentist-ke phone korbo". Jarvis keeps it, shows it in a **Commitments** list where it can be ticked
off or forgotten, and reminds the user when it is due.

**What exists.** The memory digest already picks up such "intentions" from the user's lines
(`memory/digest.js`), and the brain sees them in its context (`memory/context.js`). Two pieces are
missing:

1. **A list the user can see.** A "Commitments" section on the Memory page shows each one, when it
   is due and where it came from (which chat, which day). It has Done, Change time and Forget.
2. **A nudge when one is due.** It goes through the notification centre with the same rules as
   `follow-ups.js`: not while locked, not in quiet hours, at most one at a time, and the user can
   silence it (nudge learning).

**Owner decision.** Should Jarvis ask "Should I remind you?" when it notices a commitment, or keep
it silently?

**Done when.**
- A commitment said in a voice chat appears in the list after the chat.
- It is nudged once when due and can be ticked off.
- Forget removes it for good.
- Tests cover due-time handling and the quiet rules.

**Built, 19 Dec 2026 (branch `roamies`, not committed; hand test open).** Switch "Keep track of
commitments" on the Memory page, off by default (`<userData>/commitments.json`). Code:
`electron/services/memory/commitments.js`, `electron/main/ipc/commitments-handlers.js`
(`commitments:state|set|list|done|time|forget`), `src/renderer/features/memory/MemoryCommitments.tsx`.
The nudge (kind `commitment`) covers only what the digest noticed; reminders asked for by name stay
with the reminder watch. While the switch is on, the reminder watch leaves the digest's commitments to
the nudge, so quiet hours now hold them (before R3 the reminder watch showed them without the quiet
rules). With a memory per person, the nudge names no content and reads only the memory of the person
at the screen, alone. Times (1 min check, 10 min gap, 24 h late limit) are first values. Not done:
"stop suggesting that" by voice does not know about this nudge yet (the page's "Not helpful" does).
Repaired after the independent check: Done, Change time and Forget send the row's own key (`uid`)
with its number, and a row whose key does not match is refused (`not_found`); each person's memory
numbers its rows from 1, so a list read for one person could otherwise reach another person's row.
The card also takes its list away and reads it again when the person at the screen changes
(`identity:event`).

### R4. Show me how: a guided walkthrough (L)

**What the user gets.** "Show me how to add a column in Excel." Jarvis rings the next button or menu
on the screen, says what to do, and **waits for the user to do it**. Then it rings the next one.
Jarvis never clicks in this mode: the user learns by doing.

**How.**
- It builds on the desktop agent's pieces: finding a control (UI Automation, OCR), the overlay that
  can draw on the desktop, and the live vision change detection.
- Each step has three parts: find the control, draw a ring and a short label beside it, then watch.
- The step is done when the focused control changes or the screen region changes as expected.
- Esc or "stop" ends the walkthrough.

**Care.**
- This mode sends no input to the PC at all. It only draws and watches.
- If the control cannot be found, Jarvis says so and describes the step in words instead of
  guessing.
- **Depends on** the desktop agent being checked on a real desktop, which is still open in
  `DESKTOP_AGENT_PLAN.md`.

**Done when.**
- A five-step walkthrough in Notepad, Settings and one browser site runs to the end on the owner's
  PC.
- Esc cancels it cleanly at any step.

### R5. Answer cards on the desktop (M to L)

**What the user gets.** When the answer is a chart, a timeline, a flowchart, a table or a short
quiz, it appears as a card beside the floating orb or the mouse. The user can pin it, enlarge it,
copy it or close it, without opening the main window.

**How.**
- The Visual Hub already draws such pages inside the app. The card reuses those drawing parts in a
  small floating window.
- The brain sends **data**, for example the numbers of a chart or the steps of a flow. Jarvis's own
  components draw it.

**Care.**
- No HTML or script from the model is ever shown. Data only, checked against a schema.
- Cards never take the keyboard focus from the app the user is in.

**Owner decision.** Which card type comes first? Proposed: table and bar chart, then timeline,
flowchart, quiz.

**Done when.**
- "Compare these three phones in a table" by voice gives a card beside the orb that can be pinned
  and closed.
- Bad data from the model shows a plain text answer instead of a broken card.

### R6. Teach Jarvis by showing (L)

**What the user gets.** "Watch me, remember how to do this." The user does a task once: open an app,
fill a form, save. Jarvis turns it into a named skill it can run next time, after asking.

**How.**
- While recording, the desktop agent's watchers note each step: the app and window, the control
  name from UI Automation, and the kind of action (click, typing, shortcut).
- The result is a draft in the skills library, shown to the user to name, edit and approve.
- A replay goes through the desktop agent's single safety gateway, with its approvals and emergency
  stop.

**Care.**
- Recording is visible the whole time: a red dot and a timer on the overlay.
- Password fields are never recorded (the desktop agent's password check).
- Typed text is masked unless the user unmasks a field in the draft.
- Recordings stay on the PC.

**Done when.**
- A recorded "make a new folder on the desktop and name it" replays correctly.
- A recorded login is saved without the password.
- Stop during replay halts at once.

### R7. Where the floating orb sits (S to M)

**What the user gets.** A choice of three places for the floating orb:

- the corner, as today;
- beside the mouse, following it gently;
- a slim capsule at the top centre of the screen.

On several monitors it stays on the screen the mouse is on.

**How.** New placement modes in `desktop-presence.js`, with the position math kept apart and tested.

**Care.**
- The owner's rule stands: the orb is always moving and never pauses because the focus left.
- "Beside the mouse" keeps a distance and never covers what the mouse points at.

**Done when.**
- All three modes work on both monitors.
- Switching mode needs no restart.

### R8. Ask beside the mouse (S)

A hotkey opens a small text box beside the mouse pointer. The user types a question and presses Enter.
The answer appears beside the box, and the main window stays closed. Esc closes it. The box takes the
keyboard only while it is open, then gives focus back to the app the user was in.

### R9. Lite mode for small models (S)

When the brain is a small local model, one switch, "Lite mode", keeps chat, reminders, memory and web
search. It turns off screen reading, cards, app control, file changes and commands, because small models
use these badly. Lite mode is suggested when the user picks a model under a size the user can change.
It is never turned on silently.

### R10. Local servers: "can see images" and custom model IDs (S)

For an Ollama or OpenAI-compatible server, the user ticks whether its models can see images. Screen
questions are sent only to a model marked as able to see; otherwise Jarvis says it cannot look. The user
can also type a model ID that is not listed.

### R11. Replacing a retired model (S)

When a provider retires the chosen model (the provider answers "model not found"), Jarvis switches to the
nearest model of the same provider and kind from its own list, tells the user once, and keeps the
change in settings. It never switches to another provider, and never switches in local-only mode.

### R12. Keep a reply on screen (S)

A pin on a floating reply keeps it until the user closes it. A setting, "Keep replies up", makes every
floating reply stay.

### R13. Commands for desktops without global hotkeys (S)

Some Linux desktops (Wayland) do not let apps take global hotkeys. Jarvis accepts commands from a second
start of the app (`jarvis --talk`, `--ask`, `--area`, `--show`, `--stop`) through the single-instance
lock. The user binds them in their desktop's own shortcut settings. Linux Settings shows how.

### R14. Install a skill from a name or a link (M)

Settings > Skills takes a skill name from a known list, or a GitHub link. Jarvis downloads it, shows
what the skill can do, and asks before installing it. Skills from the web are untrusted: they run under
the same rules as the user's own skills, and their text never authorises an action. A switch, "Learn
skills", lets Jarvis offer to save a task it just did as a skill (off by default).

### R15. Routine controls (S)

Each routine shows its last run and its result, and has Pause and Run now buttons.

### R16. Token use on Home (S)

Home shows the tokens and the cost the current brain has used today and this month, from the usage
log that exists already. It is hidden for local models and when Home is in its plain look.

### R17. Reduced motion (S)

An accessibility setting, off by default, that slows and softens animations for users who need it. It
follows the operating system's reduced-motion choice if the user allows. The owner's rule stands: the
orb still moves while it is visible, only more gently.

### R18. Signed updates (M)

Before an update is installed, its signature is checked against a key built into the app. An update
that fails the check is refused and the user is told. There is no release yet (owner decision), so this
is built and tested with test keys only.

### R19. Your own notes folder as a second brain (M)

*Idea seen in a fork of Roamies (EricTechPro/jarvis, AGPL-3.0, README only, source not opened).*

The user points Jarvis at a notes folder they already keep, such as an Obsidian vault or any folder of
markdown files. Jarvis reads it as memory beside its own.

- **How it is read.** An `AGENTS.md` or `JARVIS.md` at the top of the folder, if there is one, is read
  at the start of each chat as the user's standing notes. Other notes are searched when a question
  needs them, through the same local search the document index uses. The whole folder is not sent
  every time.
- **Folders the user marks read-only.** By default a `_raw` folder (or any folder the user picks) is
  read-only: Jarvis never writes, moves or deletes there, and the rule is checked in code, not only in
  the prompt. Jarvis may write new notes only in a folder the user allows, for example `_jarvis`.
- **Care.**
  - Notes are the user's own text, so they are trusted as the user's words, but notes clipped from the
    web are marked as web content.
  - People: the folder belongs to one person and is never read for someone else.
  - In local-only mode the notes go only to a local brain.
  - Off by default. The user chooses the folder in Settings > Memory.
- **Done when.** A question answered from a note names the note. A write into the read-only folder is
  refused even when the brain tries. Removing the folder setting leaves no copy behind.

### R20. One-line install (S, at release time)

*Same source as R19.*

A short PowerShell script (Windows) and shell script (Linux, macOS) download the signed installer
from the official release page, check its signature (R18) and start it. This is only useful once there
is a release, so it waits for the owner's release decision. Until then it is not built.

## 4. Order of work

| # | Item | Size | Why this place |
| --- | --- | --- | --- |
| 1 | R1 own windows out of pictures | S | Small, and it makes every later screen feature more accurate |
| 2 | R2 ask about an area | M | High daily value; builds on screen pictures that already work |
| 3 | R3 commitments | M | Half of it exists; makes Jarvis feel attentive |
| 4 | R7 orb placement | S-M | Small, visible, needed by R5's cards |
| 5 | R5 answer cards | M-L | Needs a stable floating window (R7) |
| 6 | R4 guided walkthrough | L | Waits for the desktop agent's real-desktop check |
| 7 | R6 teach by showing | L | Largest; needs R4's watching pieces and the safety gateway |

Each item ships on its own branch with its tests, then the full checks: type check, interface suite,
Node suite, engine suite and IPC check. It also gets a smoke run with pictures. It merges only on the
owner's word.

R8 to R19 run beside these, in small groups that do not touch the same files. R4 and R6 are built
behind their switches but are only called done after the desktop agent's real-desktop check.

### Defaults taken on 19 Dec 2026

The owner said go without answering the six questions below, so the work uses the proposed defaults.
The owner can change any of them later:

1. R1: the main window stays capturable.
2. R2: Ctrl+Shift+A on Windows and Linux X11, Ctrl+Option+A on macOS, if no other Jarvis hotkey uses it.
3. R3: commitments are kept silently, shown in the list and nudged once when due. Jarvis does not ask
   each time.
4. R5: table and bar chart first.
5. R6: a recording is deleted once its skill is approved.
6. R7: the corner stays the default.

## 5. Decisions needed from the owner

1. **R1:** keep the main window capturable (proposed) or hide it too?
2. **R2:** which hotkey opens the area selection?
3. **R3:** ask "Should I remind you?" for each commitment, or keep them silently?
4. **R5:** which card types first (proposed: table and bar chart)?
5. **R6:** may recordings be kept after the skill is made, or deleted once it is approved (proposed:
   deleted)?
6. **R7:** which placement is the default (proposed: the corner, as today)?

## 6. What is not known

- How Roamies does any of this inside. Only its README was read, on purpose.
- Which capture-exclusion mode the current Electron version uses on Windows 11 (R1). It is measured
  in R1's first step.
- How well UI Automation names controls in the apps the owner uses most (R4, R6). It is measured on
  the owner's PC before R4 starts.

## Build notes: R13, R17, R18 (19 Dec 2026, branch `roamies`, not committed)

**R13 commands from a second start.** `electron/services/cli-commands.js`. Settings > Startup >
"Commands from the command line" (key `<userData>/cli-commands.json` `{ enabled }`, off by default;
channels `cli-commands:get-state`, `cli-commands:set-enabled`). `jarvis --talk` sends the page the floating
window's own `presence:command { type: 'toggle' }` (the page refuses a start behind the lock screen);
`--show` brings the main window forward; `--stop` sends `stop-work` to the page and runs the one emergency
stop (`stopAll('app')`), and works with the switch off. `--ask` calls R8's `bubble.openAtPointer()` and `--area`
calls R2's `areaSelect.open('command')`, the same paths as their hotkeys, so their own switches and the lock still apply.
Only the five exact flags count; nothing from the command line is run, opened or sent. Both lock requests
of one start carry one launch id (`additionalData`), so a start acts once; the same command again within
700 ms (first value) is dropped. With the switch off a second start only shows the window, as before.
Settings writes the commands with the installed program's real path (`program`: `process.execPath` when
packaged, quoted when it has spaces; a placeholder in development). The Linux steps (GNOME, KDE, others, and
which package puts `jarvis` on the PATH: deb and Arch yes, tar.gz no; there is no AppImage build) are text
only and **not verified**: no Linux desktop was tried.

**R17 reduced motion.** Settings > Interface > Motion: "Reduce motion" (off by default, as before) and
"Follow the system setting" (on by default, which keeps what the app did before; the owner may want it
off). Under reduced motion the orb no longer freezes: the 2D core, the holographic orb, the aura and the
wallpaper keep moving at 0.3 of their speed with smaller swings (`GENTLE_PACE`, `GENTLE_SWING`,
`GENTLE_FRAME_MS` = 50 ms in `services/motion.ts`, all first values, not measured). The pictures circling
the orb slow instead of stopping. CSS animations still stop under reduced motion, and the stylesheet's
`@media (prefers-reduced-motion)` rules follow the system even when the follow switch is off (plain CSS
cannot read the switch). The 2D core's glide to a new state and its microphone and voice levels run on real
time (`coreSteps`): only the movement is slowed, not how soon a change shows. How gentle is gentle enough is
for the owner's eye.

**R18 signed updates.** `electron/services/update-signature.js`. There is still no updater
(`publish: null`), so nothing calls it yet; any update path must call `installVerified()`, which installs only
when: a detached Ed25519 signature (base64) of the manifest's exact bytes verifies against a key in
`RELEASE_KEYS`; the manifest (`format: 'jarvis-update/1'`, `version`, `file { name, size, sha512 }`) is well
formed; the downloaded file has that name, size and SHA-512; and the version is newer than the running
one (pre-releases in semver order: beta.9 < beta.10). The download is copied into a fresh folder under
`stagingDir` (to be `<userData>/update-staging`) and hashed while it is copied; `install()` gets that checked
copy, never the download, so a file swapped in the download folder after the check is not installed. Any failure refuses, tells the user in one plain sentence and writes a security-log line.
`RELEASE_KEYS` is empty (no release key exists), so every update is refused with "no release key" until
the owner makes a key on the release machine and pastes in its public half. Tests use throw-away keys.

## Build notes: R2 and R8 (19 Dec 2026, branch `roamies`, not committed)

**R2 ask about an area.** `electron/services/area-select.js`, page `src/renderer/features/area-select/`. Settings > Interface > "Ask from anywhere" > "Ask about an area of the screen" (`<userData>/area-select.json` `{ on }`, off by default). Hotkey Ctrl+Shift+A on Windows and Linux X11, Ctrl+Option+A on macOS (Electron `Control+Option+A`); before it was chosen every Jarvis global shortcut was checked (emergency stop Ctrl+Alt+Esc, gesture stop Ctrl/Cmd+Alt+G, push-to-talk's key): none uses it. The hotkey is held only while the switch is on; if another Jarvis shortcut (including a push-to-talk key the user set) uses the same keys, or another app holds them, or the desktop is Wayland, Settings says why it is not set. `ask-area:open` is ready for a floating-orb button, but **that button is not built yet** (it belongs to the floating-orb page), so Settings does not mention it; R13's `--area` uses the same path. The screen under the mouse is pictured once (`captureScreenImage`: same lock and private-window gates as the screenshot tool), shown dimmed full-screen on that screen; the user drags a box and types a question or picks "Ask aloud". Esc, Alt+Tab or a lock closes the window and drops the picture. The box maps to the picture's real pixels as a share of the window (`areaToPixels`), so scale factors, DIP and page zoom cancel out on monitors with different scales (tested with fake 100 %, 150 % and mixed arrangements; **not yet tried on the owner's two monitors**). Only the cut-out is kept (5 minutes, first value; long side at most 1280, JPEG 70, boxes under 8 px refused, all first values). The question goes through the main window's chat path as a typed message with a note naming the box's id; the brain looks with its usual `take_screenshot` tool (`area` argument), so the engine's existing screen rules (people check, taint mark, local-only brain choice, skill permissions) apply unchanged. When the brain's own screen tools replace `take_screenshot` (computer-use mode), the note tells it to say it cannot see the area. The privacy strip's screen flag lights while the selection window is open. Repairs after the independent check (19 Dec 2026): both R2 and R8 are held while signed out as well as behind Face Lock (`heldOrLocked`), and sign-out closes both windows and drops the kept box; a `take_screenshot` call with an `area` that is not a valid id is refused instead of picturing every screen (in the tool and again in `desktop-screenshot`); in the classic lane (the work desk) the answer box says the feature works with Jarvis Voice instead of showing an empty answer, and a turn that ends with nothing to show is an error, never "done"; switching off, locking, signing out or quitting while the screen is being pictured opens nothing.

**R8 ask beside the mouse.** `electron/services/cursor-ask.js`, page `src/renderer/features/cursor-ask/AskBubblePage.tsx`. "Ask beside the mouse" (`<userData>/cursor-ask.json`, off by default). Hotkey Ctrl+Shift+Space (a first value; no other Jarvis global shortcut uses it). A small box opens beside the pointer, inside the screen's work area; Enter sends the question as a typed chat message through the main window's page (`ask-relay:submit` / `ask-relay:answer`); the answer grows in the box. Esc hides then destroys the box so the system gives focus back to the app the user was in. The main window is not shown. R2 uses the same box for its answer. Times: 5 s for the main window's page to take the question, 180 s for the answer (first values).

**Not verified (hand test).** Focus really returning to the previous app on Windows; the dimmed picture lining up exactly on a 150 % monitor next to a 100 % one; the voice path ("Ask aloud"); macOS and Linux X11 (not testable here). A push-to-talk key changed to the same keys after start is only noticed when the switch is turned off and on again.

## Build notes: R1, R7, R12 (19 Dec 2026, branch `roamies`, not committed)

All three live in the floating window's own menu (title bar > Desktop) and in `<userData>/desktop-presence.json`, each off by default. The channel is the existing `presence:set-prefs` / `presence:get-state`; its new fields are `placement`, `hideFromCapture`, `showReplies`, `keepReplies` (state: `supported.placements`, `supported.captureExclusion`, `place { mode, anchor, align }`). No new channel, event or hotkey.

**R1 own windows out of pictures.** Switch "Keep out of screen pictures" (`hideFromCapture`, off by default). Through the platform layer only: `electron/platform/floating-windows.js` `setCaptureExclusion(win, on)`, capability `capture.exclude` (`capabilities.js`, `platform-contract.json`). It covers the floating window (`desktop-presence.js`). The main window is never touched (default 1). **The look glow is left out on purpose** (repair after an independent check): its order rule (`look-sign.js`: `beforeCapture()` closes it before every Jarvis picture, `flash()` shows it after) already keeps it out of Jarvis's own pictures, so protecting it would only change other apps' captures, and as a full-screen transparent window it could come out as a whole black screen in the user's share or recording for about 2.6 s (see the warning below). So for the glow the plan's "done when" is met by the order rule, not by capture exclusion. The computer-use overlay needed no change: it is not an Electron window but a Python layered window (`jarvis-computer/overlay_hud.py`) that has always called `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` itself, Windows only. **Which mode Electron uses on Windows 11:** Electron 45.6.0's own API notes (`node_modules/electron/electron.d.ts`, `setContentProtection`) say it calls `SetWindowDisplayAffinity` with `WDA_EXCLUDEFROMCAPTURE`: on Windows 10 version 2004 (build 19041) and later the window is left out of the picture, older Windows draw it black (as `WDA_MONITOR`); the change takes effect at the next desktop composition, and it also hides the window from remote-access tools that capture the desktop. This PC is build 26300, so the documented mode is "left out". Jarvis offers the switch only where the documented mode leaves the window out (Windows build 19041 and later, macOS `NSWindowSharingNone`); on older Windows and on Linux (no such call) it shows "Not available on this system" and nothing is touched. **Warning, not measured:** `computer-overlay.js` and `overlay_hud.py` record an earlier test, with an older Electron, where a protected transparent Electron window came out black in the agent's pictures. The floating window is a transparent Electron window; whether Electron 45 leaves it out or draws it black was not checked again, so the setting's hint says it is not yet checked by hand and to turn it off if a dark box shows. A success is reported as `unverified`: `isContentProtected()` reading back true says only that the flag is set.

**R7 where the floating orb sits.** `placement`: `top` (the default), `corner`, `mouse`. The default is `top` because the window today stands at the top centre as a slim capsule (the notch), not in a corner, so "as today" (default 6) is `top`; `corner` is the bottom-right of the work area. `corner` and `mouse` go to the screen the mouse is on (checked every 500 ms in the corner, every 33 ms beside the mouse; first values); `top` stays on the main window's screen, as before. "Beside the mouse" keeps the card 24 DIP from the pointer, picks the side that does not cover it, holds still while the pointer is within 140 DIP of the card or on it or while a screen agent drives the mouse, eases after it (time constant 160 ms) and jumps (never glides) to another screen; all distances and times are first values. Only the window's place is held: the orb inside it keeps moving. A new place takes effect at once, without a restart. Position math: `electron/services/presence-placement.js` (pure), tested over mixed-scaling fixtures (a 150 % panel beside a 100 % monitor, the owner's arrangement, portrait, three in a row, and a built 1366x768 laptop at 125 % beside a 100 % monitor). On a screen shorter than the 650 DIP window (that laptop's work area is about 574 DIP) the window cannot fit, so it lines up with the edge the card sits at and only its empty part spills over: the card stays on the screen in all three places (repair after an independent check; before it, the clamp pushed the window 76 DIP above the top edge and the notch and the slim card beside the mouse were drawn off screen; the notch had this since before R7). "Beside the mouse" is offered on Windows and macOS only (`canFollowPointer()`: it needs Electron's click-through with pointer moves, `setIgnoreMouseEvents` `forward`, documented for those two); on Linux the choice is not shown.

**R12 keep a reply on screen.** "Show replies" (`showReplies`, off by default) shows a finished answer under the floating orb for 15 s (first value), at most 3 at once (first value); each has a pin and a close button. "Keep replies up" (`keepReplies`, off by default) keeps every reply until closed. A pinned reply stays until closed, also while the floating window is away. Replies are plain text, cut to 1200 characters, sent only to the floating window and never to the wallpaper; the reply already there when the switch is turned on is not shown. Code: `src/renderer/features/presence/replies.ts` (pure reducer), `PresenceOverlay.tsx`, `usePresenceHost.ts` (`lastReplyOf`).

**Not verified (hand test).** R1: a real screen picture on Windows 11 with the switch on (left out, or a black box?), and the user's own screenshot (Win+Shift+S) and a screen share; macOS and Linux not testable here. R7: all three places on the owner's two monitors, the glide's feel, and the window jumping between screens of different scaling. R12: the look and reading time of replies.

## Build notes: R9, R10, R11, R16 (19 Dec 2026, branch `roamies`, not committed)

All four are in Settings > AI brain, each saving on its own, all off (or "not set") by default.

**R9 Lite mode.** Key `lite` (off). With it on, the engine (`jarvis_voice/lite.py`) keeps only chat, the
reminder tools (the harness's Cron tools, `follow_up`, `context_reminder`, `manage_tasks`,
`send_notification`, `quiet_mode`), memory (`remember`, `recall`, `forget`, `past_conversations`,
`manage_notes`, the desk's memory tools) and `web_search`. Everything else is taken out of the session
itself: shell, file tools, screen hands (no screen object at all), pictures, cards, app and browser
control, connectors, skills, background tasks, research. The trim runs when the brain is built
(`pipeline.py`, `work.py`) and again as the last step of every `agent.py` `_options`, so a lean fallback
cannot bring a tool back. Tested on the real session builder (`test_roamies_models.py`). The suggestion:
Ollama's `/api/tags` reports each model's size; when the chosen local model is below `liteSuggestB`
billion parameters (8, a first value, the user can change it) Settings shows a line and a "Turn on Lite
mode" button. It is never turned on by itself. A model whose size the server did not report gets no
suggestion. Lite mode also stops awareness's screen pictures: the soul refuses a thought that carries one
(`lite_mode`), so the hint's "turns off screen reading" holds there too.

**R10 local servers.** Key `localVision.ollama` = `unset` (as before) | `yes` | `no`. Jarvis has only one
local server kind today, Ollama; there is no separate OpenAI-compatible server setting to tick, so only
Ollama has the choice. With `no`, the engine (`jarvis_voice/sight.py`) leaves `take_screenshot`,
`show_screen` and `look_at_camera` out of the session and tells the brain to say "I can't look with this
model." (Bangla too); R2's area question uses `take_screenshot`, so it gets the same answer. Screen hands
are not built for such a brain (each of their answers is a screenshot), the app's browser comes without
`browse_screenshot`, and any picture block a remaining app or browser tool still returns is replaced by a
short line (`sight.no_pictures`, a safety net). A text-only Ollama spare on the fallback ladder is marked
too (`fallback[i].sees_images`): its rung is listed in `blind_rungs`, and when the ladder switches to it
the same trim runs, and stays for the rest of that session (the safe side). The awareness soul refuses a
thought with a picture (`cannot_see`). `unset` keeps today's behaviour: pictures
go to the local model as before. The field never reaches a cloud brain. "Or type a model ID" adds a model
the server did not list (same character rule as other model names); it is saved with the brain's Save.

**R11 retired model.** Key `replaceRetired` (off). When a turn fails and the provider's words say the
model is gone, the engine sends `model_missing` once per model with the newest model of the same provider
and kind (Claude tier, Gemini line) from Jarvis's own list (`providers._NOTES`). Main saves it only with
the switch on, never in local-only mode, never for Ollama or Jarvis Cloud, never across providers or
kinds, and only while that model is still the saved one; then a notice ("AI model replaced") and a line
in Settings tell the user once. A model whose kind cannot be read is not replaced. The turn that failed
is not retried; the next one uses the new model. "Gone" is read narrowly (`brain_ladder.model_missing`):
`not_found_error`, `model_not_found`, "no such model", "issue with the selected model", "is not found",
"does not exist", "is no longer available", "has been retired / removed / discontinued", and only when the
failing model's own id is in the same message. A bare 404, "invalid model response", "deprecated
parameter", "not available in your region" or "does not support tools" never replaces a model. The words a provider uses for a retired model were
written from the providers' documented error shapes, not seen live.

**R16 token use on Home.** Key `tokensOnHome` (off). Two readings join the ring round the orb: "Tokens
today" and "This month", for the provider in use, from the engine's existing usage log (read by main,
`services/usage-log.js`, so it works with the engine off). Cost shows only when the provider gave a cost
for every call counted (today only Claude on its own key does). Hidden for a local brain, in local-only
mode, and wherever the ring is hidden (a page or the Visual Hub over Home). Home has no separate "plain
look" today, so there is nothing more to hide it in. Read every 60 s (a first value) and after each turn.

## Build notes: R4 (20 Dec 2026, branch `roamies-r4r6`, not committed)

**R4 "Show me how".** Engine `jarvis-voice/jarvis_voice/walkthrough.py`, brain tool `guide_walkthrough` on the `computer` server (actions `start`, `continue`, `stop`). Setting: Settings > Interface > "Show me how" (voice config `walkthrough`, off by default; it also needs screen aim not `off`). The walkthrough **never sends input**: no click, key or mouse move. The brain gives up to 12 steps (a control's words, an optional role, a short line to say, and what should happen: `opens` or `changes`). For each step the control is found with the existing `vision/resolve.py` (only a single, clickable-strength fit counts: ambiguous, weak, private-window and Jarvis's own windows are refused), a ring and a label card are drawn with the overlay HUD (new additive mark kind `ring` in `jarvis-computer/overlay_marks.py`, `electron/services/overlay-marks.js`, `computer-overlay.js`, `overlay_hud.py`), and then the screen is watched (picture fingerprints from `vision/frames.py`, plus the focused element on Windows) until the expected change happens; then the brain moves to the next step. `start` rings step 1 and returns at once; `continue` waits for the change, so the brain speaks between steps. When the control cannot be found, the card says "can't see it" and the result tells the brain to say so and describe the step in words. Esc while only the ring shows (the HUD watches Esc without taking it, so the real Esc still reaches the user's app, and sends `guide_stop`; Electron then calls the engine's `POST /beta/walkthrough-stop`, which ends the walkthrough alone, **not** the app's emergency stop), "stop" (the `stop` action, or "stop" / "ruk jao" said aloud), the emergency stop, a new screen task, Face Lock, or Jarvis's own hands sending input (the harmless `wait` tool does not count) end it and take the ring down. Anything else said while a step is watched ("which one is it?", "I can't find it") only pauses the watch: the conversation's cut-in tells the walkthrough first (`AgentBrain.interrupt(cut_in=True)` -> `walkthrough.cut_in`), the ring stays, the brain gets the line with a walkthrough note, answers and calls `continue` again. One call at a time: a second `continue` while one watches is refused, a new `start` replaces the walkthrough, and an older call never ends a newer one. With the switch on, the screen prompt and the `point_at` description send "show me how" to `guide_walkthrough` and keep `point_at` for "where is it". Engine events `guide` (ring / missing / clear) go to Electron through `electron/services/voice-beta/guide.js`. No new IPC channel: the switch uses `voice-beta:get-config` / `voice-beta:save-config`.

**First values, not measured:** wait for a change 60 s (5 to 120), look every 0.4 s, a change counts after 2 looks in a row, a moved control is looked for again every 3 s, the watched area is the control's box grown by 140 px, a change elsewhere counts at 8000 px, "the control is gone" at 5 % of its box, at most 12 steps, label 60 and spoken line 240 characters, the focused-element read is cut at 1 s, the ring goes by itself after 5 minutes without a new step; ring gap 6 and glow 10 design units, card 300 wide, the card alone 96 below the main screen's top.

**Not verified (hand test).** The ring and card on a real screen (place, scale on the owner's two monitors, the card beside the control), Esc on a real keyboard while the ring shows, the change detection in real apps (Notepad's menus, Windows Settings, a website), and how often the finder misses. Known limits: later steps are spoken only if the brain speaks them; Esc while the ring shows ends the walkthrough even when the user pressed it to close a menu of their own (the spec's "Esc ends it"; the key still reaches their app); the ring, and the HUD's Esc watch with it, stays up to 5 minutes after the brain stops calling `continue` unless Esc or "stop" ends it; the card's own words ("SHOW ME HOW", "CAN'T SEE IT", "Esc ends") are English only, like the rest of the HUD; a screenshot by the brain during a walkthrough starts a screen task, which takes the ring down until the next `continue` draws it again; Windows only for the focused-element read (other systems watch pictures only).

## Build notes: R6 (20 Dec 2026, branch `roamies-r4r6`, not committed)

**R6 "Teach by showing".** Setting: Settings > This PC > "Teach by showing" (`teach.json` `enabled`, off by default). Start and Stop are in that page only (no voice trigger yet). Electron `electron/services/teach/recorder.js` starts the engine helper `jarvis-voice/teach_watch.py` (package `jarvis_voice/teach/`) only after the overlay HUD shows the recording sign: a red dot, a timer and the step count at the top right of the main screen (drawn on the main screen only, not on a second monitor; new additive command `recording` in `jarvis-computer/overlay_hud.py`, helpers in `overlay_marks.py`, `electron/services/overlay-marks.js`, `computer-overlay.js`). The recorder waits for the HUD's own answer that the sign is drawn (`{"event":"recording","shown":true}` for that command, after the HUD is ready), not just for the HUD process to exist; no answer within 10 s (a HUD slow to start or hung in its start-up) or an answer that it is not shown refuses the recording and the hooks never start. No sign, no recording; the sign going away (HUD closed or crashed, or a later answer that it could not be drawn) stops it. The helper sets low-level keyboard and mouse hooks that are passive: every hook always passes the input on (`CallNextHookEx`) and never blocks or changes it; injected input (the agent's own hands) is ignored. For each click it reads the control under the pointer, for each key the focused control (UI Automation, `uia.py`), and notes the app and window, the control name and role, and the kind: click (left, right, double), typing, key or shortcut. Password boxes: `action_checks.focused_is_password` is asked for every typed key; a password box keeps no text and no count, and a key whose check could not be read in time is dropped, not kept. "In time" is timed after the reads finish: a typed character is kept only when its focus and password reads finished within 250 ms of the key press AND no later key or click (a modifier alone does not count) was pressed before they finished, because Tab, Enter or a click can move the focus off a password box before the read lands (review fix, 20 Dec 2026; one quick measurement on the dev PC: the reads took about 5 ms per key after a first 89 ms, so normal typing should not be dropped; not measured on slower PCs). Jarvis's own windows and private windows (`desktop.is_private`) are not recorded, only counted. Ctrl+Alt+Esc (the emergency stop) ends the recording and is not recorded. The steps reach Electron only at the end, as one JSON line; the draft is written to `teach-recordings/<id>.json` in the app's data folder on this PC (nothing is uploaded). The draft page shows the steps without the typed text (masked: only the number of characters); Show fetches one step's text from main on demand; "Keep this text" puts it in the skill, otherwise the skill asks the user for the text each run. Window titles and control names go through `injection-scan.js`: a step that reads like an instruction starts unticked and must be removed before saving. Save asks once more in a native dialog, then writes an ordinary skill to the existing skills library (`skills/library.js` `save`), with the steps in words and a workflow plan (`tasks/plan.py` shape, checked by `test_teach_plan.py` through `make_steps`). The recording is then deleted (owner default). The skill declares no permissions; its replay is the desktop agent's `start_workflow`, so it runs through the safety gateway, the workflow dry-run approval (clicks are medium risk), a fresh ask before steps whose names sound like send / pay / delete / publish / submit (high) and before keys that can send or submit by themselves (Return, ctrl+Return, alt+Return, alt+s; shift+Return stays medium; a first list, not every app's send key), and the emergency stop. Password steps become "the user types it themselves" waits; unnamed controls become "the user does this step" waits. Face Lock locking and the emergency stop end a running recording. Security log entries `teach_start`, `teach_stop`, `teach_saved`, `teach_discard` (counts only, no names or text). IPC: 8 `teach:*` channels plus the `teach:event` event.

**First values, not measured:** recording up to 10 minutes (the helper's own cap 15), at most 5 recordings waiting, 200 steps per recording, 500 characters kept per typing step, a key repeated up to 50 times folds into one step, a double click within 500 ms on the same control, a key's character dropped when its box read finished more than 250 ms after the press (or after a later key or click), the HUD's "sign shown" answer awaited 10 s, one UI Automation read cut at 0.6 s, 6 levels up from the pointed element to a named control, Stop waits 4 s for the helper, the helper must say ready within 15 s; the sign 132 x 34 at 14 from the main screen's corner, the dot pulsing over 1.6 s.

**Not verified (hand test).** Every "Done when" line: "make a new folder on the desktop and name it" recorded and replayed; a recorded login saved without the password; Stop (Ctrl+Alt+Esc) during the replay. Also: the sign's place at the top right of the main screen on the owner's two monitors (it is not drawn on the second monitor); a cold-start HUD answering within 10 s; the hooks staying alive through a long recording (Windows drops a slow hook; no re-hook yet); typing through an IME (Bangla keyboards) is not captured as text; replay needs the engine's `[agent] workflows` option (off by default) and says so; Windows only (on other systems the page says recording is not available); the recording file is plain JSON in the app's data folder, not encrypted.

## Status (integration, 19 Dec 2026, branch `roamies` on `801ed97`, not committed)

The seven areas were checked together by the integration engineer. Every built item is behind its own
setting, off by default; three choices keep today's behaviour instead of "off": R7's place (`top`, where
the window stands today), R10's "Can see images" (`not set`, pictures go to the local model as before)
and R17's "Follow the system setting" (on, as the app did before; the owner may want it off). **Nothing
below is hand-tested, so nothing is Verified.** macOS and Linux: **not verified** (not testable here).
All thresholds and times in the build notes above are first values, not measurements.

| Item | Status | Setting (default) | Automatic tests | What only a hand test can show |
| --- | --- | --- | --- | --- |
| R1 own windows out of pictures | Built, tested, not hand-tested | `desktop-presence.json` `hideFromCapture` (off) | `roamies-capture-exclusion.test.js`, `roamies-presence-prefs.test.js`, `presence/roamies.test.tsx` | a real screen picture with the switch on (left out, or a black box?), Win+Shift+S, a screen share |
| R2 ask about an area | Built, tested, not hand-tested | `area-select.json` `on` (off); Ctrl+Shift+A (Ctrl+Option+A on macOS) | `ask-area-select.test.js`, `area-select/areaSelect.test.tsx`, `presence/roamies.test.tsx` (orb button) | the crop on the owner's two monitors at different scales, "Ask aloud", Esc leaving nothing behind |
| R3 commitments | Built, tested, not hand-tested | `commitments.json` `enabled` (off) | `memory-commitments.test.js`, `memory-commitments-scope.test.js`, `memory/commitments.test.tsx` | a commitment said in a voice chat appearing after the chat; the nudge when due, in and out of quiet hours |
| R4 guided walkthrough | Built, tested, not hand-tested (20 Dec 2026, branch `roamies-r4r6`; review fixes the same day: talk during a step pauses instead of ending, Esc ends only the walkthrough and is not swallowed, one call at a time, `wait` no longer ends it, "show me how" prompt) | voice config `walkthrough` (off) | `test_walkthrough.py`, `jarvis-computer/tests/test_walkthrough_ring.py`, `test_esc_guard.py`, `walkthrough-ring.test.js`, `settings/walkthrough.test.tsx` | a five-step walkthrough in Notepad, Windows Settings and a website; Esc ending it (and the key still closing a menu); asking a question mid-step; the ring's place on both monitors |
| R5 answer cards | Built, tested, not hand-tested | `answer-cards.json` `enabled` (off) | `answer-cards.test.js`, `features/cards/cards.test.tsx` | "compare these three phones in a table" by voice; focus staying in the user's app; pin, enlarge, copy, close |
| R6 teach by showing | Built, tested, not hand-tested (20 Dec 2026, branch `roamies-r4r6`; review fixes the same day: a password box read is trusted only if it finished within 250 ms and before any later key or click, the hooks start only after the HUD answers that the sign is drawn, send/submit keys are high risk) | `teach.json` `enabled` (off) | `test_teach_steps.py`, `test_teach_plan.py`, `jarvis-computer/tests/test_overlay_recording.py`, `teach-draft.test.js`, `teach-recorder.test.js`, `features/teach/teach.test.tsx` | a new folder on the desktop recorded and replayed; a login saved without the password; Ctrl+Alt+Esc during the replay; the sign at the main screen's top right (main screen only, not on a second monitor); a cold PC's HUD answering in time |
| R7 orb placement | Built, tested, not hand-tested | `desktop-presence.json` `placement` (`top`) | `roamies-presence-placement.test.js`, `presence/roamies.test.tsx` | all three places on the owner's two monitors; the glide's feel |
| R8 ask beside the mouse | Built, tested, not hand-tested | `cursor-ask.json` `on` (off); Ctrl+Shift+Space | `ask-cursor.test.js`, `area-select/areaSelect.test.tsx` | focus going back to the app the user was in |
| R9 Lite mode | Built, tested, not hand-tested | voice config `lite` (off), `liteSuggestB` (8) | `roamies-models.test.js`, `test_roamies_models.py`, `settings/modelExtras.test.tsx` | a chat with a small Ollama model |
| R10 "can see images", typed model ID | Built, tested, not hand-tested | voice config `localVision.ollama` (`unset`) | as R9 | a screen question to a text-only Ollama model |
| R11 retired model | Built, tested, not hand-tested | voice config `replaceRetired` (off) | as R9, `brain_ladder` tests | a provider's real "model gone" answer (never seen live) |
| R12 keep a reply on screen | Built, tested, not hand-tested | `desktop-presence.json` `showReplies`, `keepReplies` (off) | `presence/roamies.test.tsx` | the look and reading time |
| R13 commands from a second start | Built, tested, not hand-tested | `cli-commands.json` `enabled` (off; `--stop` always works) | `cli-commands.test.js`, `settings/cliMotion.test.tsx` | a real second start with each flag, switch on and off, Face Lock on |
| R14 install a skill from the web; Learn skills | Built, tested, not hand-tested | `skills-install.json` `webInstall` (off); "Learn skills" is the existing memory look-back switch (off), **not its own switch** | `skill-install.test.js`, `test_web_skill_taint.py`, `skills/install.test.tsx` | a real install from a public GitHub link, then a shell command asking for approval |
| R15 routine controls | Built, tested, not hand-tested | none (adds lines to the existing routine rows; Pause and Run now existed) | `routines-controls.test.js`, `routines/controls.test.tsx` | the lines on a routine that failed and rests |
| R16 token use on Home | Built, tested, not hand-tested | voice config `tokensOnHome` (off) | `roamies-models.test.js`, `settings/modelExtras.test.tsx` | the numbers against the provider's own console |
| R17 reduced motion | Built, tested, not hand-tested | `jarvis-next:reduce-motion` (off), `jarvis-next:motion-follow-system` (on) | `settings/cliMotion.test.tsx`, orb tests | how gentle is gentle enough (owner's eye) |
| R18 signed updates | Built, tested; nothing calls it yet (no updater) | none; `RELEASE_KEYS` empty, so every update is refused | `update-signature.test.js` | needs a release key and an updater first |
| R19 notes folder | Built, tested, not hand-tested (own branch, 86f78d6) | `notes.enabled` in the app config (off) | `notes-folder.test.js`, `test_notes.py`, `features/notesfolder` | a real Obsidian vault; a command that builds its path while it runs is not caught |
| R20 one-line install | Not started: waits for a release | none | none | all |

**Fit between the areas (checked).**
- Hotkeys do not clash: R2 Ctrl+Shift+A, R8 Ctrl+Shift+Space, emergency stop Ctrl+Alt+Esc, gesture stop
  Ctrl/Cmd+Alt+G, push-to-talk Backquote or Ctrl+Space (a `RegisterHotKey` with exact modifiers, so
  Ctrl+Shift+Space does not trigger it). R2 and R8 also refuse keys that the user's push-to-talk key uses.
- Settings files and keys are unique (`area-select.json`, `cursor-ask.json`, `commitments.json`,
  `answer-cards.json`, `cli-commands.json`, `skills-install.json`, new fields in `desktop-presence.json`,
  new voice-config keys). The i18n tables `en.ts` and `bn.ts` have the same keys (none missing on either side); the feature
  string tables (`area-select/strings.ts`, `cards/strings.ts`, `skills/installStrings.ts`,
  `settings/cliMotionStrings.ts`) carry both languages. `ipc.ts` and `preload.js` agree
  (`check-ipc`: allowlist 332, handled 332, owed 0, unreachable 0).
- R2's crop goes through the existing screen path: `captureScreenImage` uses the screenshot tool's lock
  and private-window checks, and the brain sees the crop only through `take_screenshot` (`area`), so the
  engine's rules for screen pictures (people check, taint mark, local-only brain, skill permissions, R10's
  text-only refusal) apply unchanged. An `area` that is not a kept id is refused, never widened to every
  screen.
- Floating windows: R7 places the floating window (`presence-placement.js`); R12's replies live inside
  that window; R5's cards stand beside it while it is on screen (`orbBounds`), else beside the mouse;
  R8's box stands beside the pointer. The three position helpers stay separate (each places a different
  window and each is tested); merging them was not needed for correctness.
- Sign-out and locks: R2, R8 and R5 close their windows on sign-out and are held behind Face Lock and
  while signed out (`heldOrLocked`); R3's nudge is held the same way.

**Integration changes (this pass).**
1. R2's orb button is now built (`PresenceOverlay.tsx`): a button on the floating orb's bar, shown only
   while "Ask about an area" is on (read each time the card opens), calls `ask-area:open`. Test in
   `presence/roamies.test.tsx`.
2. R9: the Lite-size button said "Save", the same name as the profile panel's Save, so the profile panel
   had two "Save" buttons (`profileMenu.test.tsx` failed). It now says "Save size" (`rmx.lite.sizeSave`,
   English and Bangla); `modelExtras.test.tsx` expectations updated for the new name and string count.
3. R3: `services.commitments.onUnlock()` runs on Face Lock unlock and on signing in again (a due nudge goes
   out at once instead of within the next minute), and `services.commitments.stop()` is in the shutdown list.
4. `phone/vendor/` is kept byte-exact on checkout (`.gitattributes`: `phone/vendor/** -text`). With
   `core.autocrlf=true` the pinned Supabase file was checked out with CRLF, so its pinned hash failed
   (`devices-phone-page.test.js` D01). Not a Roamies item; it failed before this wave.
5. Line endings of `docs/IPC_CHANNELS.md`, this plan, `docs/SOURCE_PROVENANCE.md` and the tool snapshot put
   back to CRLF (content unchanged).

**Known gaps (not fixed in this wave).**
- R1 covers the floating window only. R5's cards and R8's box are see-through Electron windows too and are
  not protected (the same black-box risk), so a pinned card shows in Jarvis's own screen pictures.
- With R8 and R12 both on, an answer asked beside the mouse also shows under the orb.
- R3: "stop suggesting that" by voice does not know the commitment nudge (the Memory page's "Not helpful"
  does).
- R14: "Learn skills" shares the Memory page's look-back switch (also note suggestions); rule 4 is not met
  for it until the memory owner adds a separate flag.

**Test results (whole suites, 19 Dec 2026, worktree `NEMESIS-roamies`).** Node 2073 tests: 2062 pass,
0 fail, 11 skipped. Renderer 157 files, 1797 pass. Typecheck clean. IPC: allowlist 332, handled 332, owed
0, unreachable 0. Engine Python 3472 OK, 35 skipped. Computer Python 616 OK, 1 skipped. Smoke run
(`jarvis-smoke` profile): "[Main] Renderer loaded" and a screenshot of Home, nothing broken; every new
switch was off, so none of the new windows was seen.
