# UI and UX final check (production readiness, mission 9)

Written 26 Dec 2026 on a worktree of `production-readiness-final` (started at `7ea39b6`). Development build, Windows 11,
window 1280x820. Test profile only (`AXE_PROFILE=jarvis-smoke`); no key printed or copied, no camera, no microphone.
Other agents were loading the PC (82-100 % CPU) during the runs.

**Bottom line.** The smoke screenshot failure (`UnknownVizError`) was a harness bug: one dropped compositor copy failed
the run. It is fixed with a retry and a test, and reproduced on purpose before and after. The walk over every top-bar
page and every Settings section in English and Bangla, with the assistant renamed, found no unnamed control, no control
without a handler, no text past the window edge or clipped, no leftover factory name, and real empty, loading and error
states. One real defect was fixed: the voice engine error card showed folder paths, a developer command and an
environment variable when the voice runtime was missing. No redesign; the orb's bands stay face-on.

---

## 1. `[Smoke] screenshot failed: UnknownVizError`

**What the error is.** `webContents.capturePage()` asks the compositor (viz) for a copy of the next frame. Electron 45
turns Chromium's copy result into one of `Frame Gone`, `Timeout`, `EmbeddingTokenChanged`, `VizSentEmptyBitmap` or
`UnknownVizError` (the strings sit next to `OnCapturePageDone` in `electron.exe`). `UnknownVizError` means viz answered
the copy request with an empty result: the request was dropped before a frame was drawn for it.

**History.** In the test profile's log (`%APPDATA%\jarvis-smoke\logs\axe-main.log`) there are 3 such failures against
about 200 successful smoke screenshots since 22 Dec (about 1.5 %), on 23 Dec (two step shots, before this branch existed) and 24 Dec (the
closing shot, an agent worktree under heavy load: the whole start took 15 s and the PTT helper timed out). So it does
**not** fail on this branch alone; it is intermittent and follows load.

**What was ruled out (each one run, original harness):**

| Hypothesis | Test | Result |
|---|---|---|
| Window minimised | minimised with `ShowWindow(SW_MINIMIZE)` before the closing shot | captured |
| Window covered (Windows native occlusion) | a top-most window over the whole smoke window during the shot | captured |
| Capture timing / many captures | 40 step shots 250 ms apart, 50 ms settle | 40 of 40 captured |
| Page never painted | `dist/next` hidden (404 page) | captured |
| **GPU process lost during a copy** | the GPU process ended 3 times, 2.5 s apart, during the 40-shot run | **3 shots failed with `UnknownVizError`** |

**Cause.** A copy request in flight when the GPU process (or its compositor surface) is lost or reset is dropped and
answered empty. On a loaded PC with several agents' GPU-heavy windows this happens now and then. The page itself is
fine: the next frame draws normally. Our bug was the harness: a single try, and `tools/ci-smoke.js` counts any
`screenshot failed` as fatal, so one dropped copy failed CI.

**Fix** (`5a8fc57`). `electron/services/smoke-capture.js` `captureWindow()` captures with
`{ stayHidden: false, stayAwake: true }`, treats an empty image as a failed try, asks for a new frame
(`webContents.invalidate()`) and tries again, up to 4 times with growing waits (0.5, 1, 1.5 s). Both capture places
in the smoke harness (`electron/main.js`, step shots and the closing shot) use it and log
`[Smoke] capture try N failed (...)`. Smoke runs only; nothing changes for users.

**Proof.** Same GPU-kill run with the fix: all 3 dropped copies were logged as `capture try 1 failed
(UnknownVizError)` and succeeded on try 2; 0 step failures (original: 3 failures). Test:
`tests/node/smoke-capture.test.js` (7 tests: first try, retry after `UnknownVizError`, empty image, last error thrown,
growing waits, no page, and a check that the harness has no bare `capturePage` left).

After a renderer crash the capture now reports `empty image` four times and then fails, which is correct (there is no
page to capture).

## 2. How the walk was done

Two runs of the smoke harness with a step file (`AXE_SMOKE_STEPS`), 40 steps, one every 3.2 s:

```powershell
$env:AXE_SMOKE='1'; $env:AXE_PROFILE='jarvis-smoke'; $env:AXE_SMOKE_SKIP_ONBOARDING='1'; $env:AXE_SMOKE_SKIP_SIGNIN='1'
$env:AXE_SMOKE_MS='136000'; $env:AXE_SMOKE_STEPS='<scratch>\steps-en.json'
node_modules\electron\dist\electron.exe .
```

- English: `language.json` `{"mode":"en"}`; Bangla: `{"mode":"bn"}`. Both with `assistant-name.json` `{"name":"Nova"}`
  so any string that skips the name setting shows up as "Jarvis". Both files were put back afterwards
  (`language.json` = en, `assistant-name.json` removed; it did not exist before).
- Views: home, the 9 top-bar pages (visual hub, world, notes, to-dos, routines, memory, skills, character, status;
  the self page button is hidden while self-awareness is off), Settings with all 22 sections, then home again.
- Each view: a click by page script, 1.1 s wait, then an audit in the page, then a screenshot
  (`%APPDATA%\jarvis-smoke\logs\step-en-*.png`, `step-bn-*.png`; not copied into the repo, they show the profile's data).

The audit, per view: visible controls; controls with no accessible name; **buttons with no handler** (no React
`onClick`/`onMouseDown`/`onPointerDown`/`onKeyDown`/`onChange`... on the element or 3 levels up, not a submit, label or
summary: a control that would do nothing); disabled controls with no title; text past the right edge; text clipped
without an ellipsis; on-screen "Jarvis" / "JARVIS" / "জার্ভিস" (except real file and folder names); in Bangla, runs of
three or more English words with no Bangla letter.

## 3. Results

| Check | English (33 views) | Bangla (33 views) |
|---|---|---|
| Controls per view | 34 to 100 | 34 to 176 |
| Unnamed controls | 0 | 0 |
| Buttons with no handler | 0 | 0 |
| Text past the window edge | 0 | 0 |
| Clipped text | 0 | 0 |
| Leftover factory name | 0 real (see below) | 0 real |
| English runs in Bangla UI strings | n/a | 0 real (see below) |

**"Jarvis" hits that are correct:** Settings > Interface "Back to Jarvis" / "Jarvis-এ ফেরত" is the button that resets
the name to the factory one; `Documents\Jarvis\Images` and `JARVIS.md` are real folder and file names.

**English text in the Bangla run that is correct:** the user's own notes, memory facts and character text, news
headlines, skill descriptions from the skills catalogue, and the third-party licence notices in Settings > Voice.

**Disabled without a title** (not defects): "New chat" while the chat is empty, and Save / Test / Connect buttons
until something is typed. Each sits next to the field it acts on.

**States seen in the screenshots** (all real data, no placeholders):
- Home: orb with face-on bands (cross), live CPU, memory, storage, app memory and memory count; "Standby".
- Visual hub: map panels show "Map not set up" with "Open Settings" (no provider in the test profile).
- World: "No brief yet today" with what the button does and that Awareness is paused; weather from MET Norway with
  the source and "approximate, from this PC's time zone"; headlines "updated 3 days ago · refreshing".
- Status: "No health report yet. It appears after the first AI call in this session", "Not available — the voice
  engine is not running", "No spoken answers measured yet", voice engine "Stopped · 0 restarts".
- Settings > AI keys: saved key shown only as its last 4 characters; "Could not check" with "The check did not
  finish. The key may still be fine; try again later."
- Bangla: all section titles and help lines fit at 1280x820; top bar, settings rail and buttons hold their text.

No fake numbers were found: every figure on the home ring and the Status page comes from a live read or says that
nothing is measured yet.

## 4. Defect fixed

**Voice engine error card showed developer text** (`030342a`). With the voice runtime missing, the chat card said:
"Python (voice-runtime): voice-runtime folder not found. Run \`npm run engines:setup\`, or set JARVIS_VOICE_PYTHON.
In dev these were also checked: C:\\...\\python.exe | ..." — folder paths of the PC, a developer command and an
environment variable, in English even in Bangla. A packaged app with a damaged install would show the same.

The manager already sends a code (`runtime_missing`). The renderer now turns it into a plain sentence
(`src/renderer/services/errors.ts` `describeEngineState`, used in `voiceSession.ts` for the `voice-beta:state` event
and the first status read; `describeStartFailure` handles the same code):

- en: "The voice engine’s files are missing on this PC, so voice cannot start. Reinstalling the app puts them back."
- bn: "এই পিসিতে ভয়েস ইঞ্জিনের ফাইল নেই, তাই ভয়েস চালু হতে পারছে না। অ্যাপটি আবার ইনস্টল করলে ফাইলগুলো ফিরে আসবে।"

The raw text stays in the main log (`[VoiceBeta] runtime not found`) and in the Diagnostics export. Other engine
errors keep their own message. Tests: two in `src/renderer/services/voiceSession.test.ts` (the first fails without
the fix). Checked again in the app after a rebuild: the card shows the new sentence and the audit finds no developer
text.

## 5. Identity kept

No layout, colour, font or component was changed. The orb was not touched; in every home screenshot its bands are
face-on (the cross), not ellipses. The orb kept moving in every run (76 frames a second measured).

## 6. Open items

1. The walk checks that each control has a handler, not what the handler does. Actions with side effects (connect an
   account, delete, pay, start voice) were not pressed in the test profile.
2. Disabled buttons have no tooltip saying why ("New chat" on an empty chat, Save before typing). Common practice and
   clear in context; a title would help screen-reader users. Owner's call.
3. Skill descriptions from the catalogue are English in the Bangla UI, and one mentions "Jarvis workflows" (catalogue
   text, not a UI string).
4. Screenshots were taken at 1280x820 only; the 22 Dec audit covered 1000x680 in Bangla.
