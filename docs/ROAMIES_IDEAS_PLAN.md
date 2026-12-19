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
