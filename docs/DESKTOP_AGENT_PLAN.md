# Desktop agent plan ("NEMESIS 2.0")

Status: **go-ahead given 19 Dec 2026; wave 1 built and tested, not verified on a real desktop** (section 10).
No commit or push without the owner's word.
Source: the owner's "NEMESIS 2.0, Skydive-inspired desktop agent" brief. The capability list in that
brief is the target. Nothing here copies or depends on any other product's code or private interfaces.
Every part is built on documented operating-system APIs and libraries whose licences are recorded.

## 1. Goal

Jarvis sees the live screen, finds the right control, acts with the mouse and keyboard across apps,
runs multi-step jobs that can be paused, resumed, cancelled and recovered, shows what it is about to
do on a desktop overlay, and stays under the user's control. Every action goes through one safety
gateway.

This is an upgrade of what exists, not a rewrite.

## 2. Audit: what exists (Phase 0, done 19 Dec 2026)

Baseline at origin/main `edb84bb` (`edb84bb37c7288426874ace1dd88529bc88bed55`), measured 19 Dec 2026
in the `desktop-agent` worktree, each suite run alone, one after the other, before any code change of
this wave (Windows 11 Pro 10.0.26300, Node v26.10.0, pnpm 10.33.2, Python 3.11.16):

| Suite | Command | Result | Time |
|---|---|---|---|
| Node | `node --test "tests/node/*.test.js"` | 1570 tests: 1559 pass, 0 fail, 11 skipped | 35.5 s |
| IPC contract | `node tools/check-ipc.js` | allowlist 296 · handled 296 · owed 0 · unreachable 0 | 0.4 s |
| Voice engine | `node tools/run-py-tests.js voice` | 2948 run, OK, 35 skipped | 272.5 s (317 s wall) |
| Computer sidecar (removed 22 Dec 2026, DC-01; the suite now runs the screen helpers only) | `node tools/run-py-tests.js computer` | 616 run, OK, 1 skipped | 34.7 s |
| Typecheck | `npx tsc -p src/renderer/tsconfig.json` | exit 0, no errors | 3.5 s |
| UI | `pnpm ui:test` | 145 files, 1586 tests passed | 67.1 s |

No failure in any suite. Details, skip reasons and what changed in the tree during the run:
`TESTING_STRATEGY.md`, "Desktop-agent baseline, 19 Dec 2026". The earlier grep estimate (Node 1577,
UI 1491) is replaced by these run counts.

### 2.1 Two screen-control stacks

**A. The engine's screen tools (the live path, Windows only).**
- Files: `jarvis-voice/jarvis_voice/screen.py`, `hands.py`, `uia.py`, `desktop.py`, `aim.py`.
- Tools: Anthropic computer-tool shaped tools (screenshot, zoom, clicks, drag, scroll, type, key),
  "find controls" and "click a control by name" through UI Automation with a coordinate fallback, and
  `point_at`.
- Input: Windows SendInput with per-monitor DPI awareness. Typing is Unicode, not the clipboard.
- Privacy: private windows are blacked out in screenshots.
- How it stops: the Stop button, a spoken stop, the user taking the mouse or throwing it into a corner.
  A changed monitor layout raises an error.
- Missing:
  - no fresh-screen check before an action;
  - no check that an action changed anything;
  - no focus check;
  - no window-management tool and no app-launch tool (it goes through PowerShell);
  - no dry-run.
- Test coverage: `hands.py` 39 %, `uia.py` 51 %.

**B. The computer sidecar (`jarvis-computer/`, Agent S3 based): the strongest safety, but unreachable.**
- Safety it has:
  - `action_safety.py` compares the screen fingerprint before every input and stops after three
    actions that changed nothing;
  - `action_guard.py` checks the planner's actions against an allowlist (AST, no eval);
  - its `uia.py` finds an element again right before acting and refuses password fields;
  - `esc_guard.py` stops only on the physical Esc key;
  - Linux portal and AT-SPI helpers;
  - a benchmark;
  - about 616 tests.
- Why it is unreachable:
  - its IPC channels went away with the classic UI (commit `c82827e`);
  - `ComputerManager` is still constructed, but nothing calls `runTask`;
  - THREAT_MODEL B8 says so too.
- The roadmap already asks for one stack (T-026, REPOSITORY_AUDIT A-3).

### 2.2 Other parts

| Area | Exists | Missing |
|---|---|---|
| Screen capture | One-off pictures (`screen-shots.js`, `hands.Shot`); `zoom` as the only region view; "looking" glow (`look-sign.js`); screen flag in the privacy strip | Frame buffer, change events, general region and window capture, adaptive rate (T-029) |
| OCR | Tesseract in the sidecar only | OCR in the engine |
| UI grounding | UIA in both stacks; UI-TARS through OpenRouter (`aim.py`, off by default) | Local grounding; vision-based element detection; target check before and after |
| Workflows | Background tasks (`tasks/`): lifecycle `queued → running → paused → needs_input → done / failed / cancelled / stopped`, plan steps, evidence, resume after restart, pause/resume/cancel/steer in the UI. `receipts.py`, `honesty.py`, `promises.py`, `undo.py` | Task agents cannot touch the screen (`tasks/guard.py`); no screen workflows with checkpoints; no verified completion from the state after an action |
| Safety | `safety.py` (shell views, deny list, secret paths, typed-text rules); taint gate SA-02; upload approval SA-04; browser buy/pay/send confirmation; skill permissions; approval banner; People rules (`identity_gate.py`); hash-chained security log | One rule table (REMEDIATION S05); dry-run (T-024); clicks are never gated; one emergency stop across both stacks |
| Emergency stop | Sidecar: Esc hook and Ctrl+Alt+Esc. Engine: Stop, voice, mouse | One stop that reaches all work. The HUD's stop may not reach engine screen work (unconfirmed) |
| Overlay | `overlay_hud.py`: capture-excluded aura, cursor comet, click ripple, step HUD, `point_at` ring. `computer-overlay.js` state. `ActionTrail.tsx` step list | Target box shown before a click (engine steps send only a label); timeline with thumbnails; pause and stop on the overlay |
| Voice | Barge-in, echo guard, offline wake word ("Jarvis", English), push-to-talk, mic and speaker choice, offline Bangla through Whisper and mimic3, session recovery | Voice "stop everything" that also freezes a running workflow; Bangla command accuracy is not measured |
| Model routing | `brain_ladder.py`, `provider_health.py`, `providers.py`, `lean.py` (Ollama) | Local-only mode (REMEDIATION L01, T-012); screen hands need a cloud brain |
| Memory | SQLite with FTS and embeddings, backups, per-person memory (People) | Per-app preferences; desktop workflow history; encrypted backups (T-023) |
| IPC | Typed map `ipc.ts`, one preload allowlist, `validate.js`, `check-ipc.js`, supervisors for both Python processes | Shared typed contracts for the agent events; the overlay process is not supervised |

### 2.3 Licences and provenance (blocks a release, not the work)

- `SOURCE_PROVENANCE.md` marks these as reference-vendor derived:
  - Python: `hands.py`, `screen.py`, `aim.py`, `runner.py`, `overlay_hud.py`, `esc_guard.py`,
    `jarvis_overlay.py`, `agent.py`, `work.py`, `safety.py`;
  - Electron: `computer-manager.js`, `computer-overlay.js`, `desktop-presence*.js`.
- LICENSING R1 says the vendor's code blocks any release.
- pyautogui brings in GPL `mouseinfo` and `pymsgbox` (LIC-07).
- `gui-agents` (Agent S3) states its licence only in a classifier.
- The plan therefore builds the new gateway, workflow engine and overlay layer as new original
  modules. It reuses vendor-derived files only where they exist today. Owner decision 4 settles the
  rest.

### 2.4 Docs found stale during the audit

- SECURITY_AUDIT and IMPLEMENTATION_STATUS T-003 say the taint gate is off; the code has had it on
  since 9 Dec. **Fixed 19 Dec 2026 (T-041).**
- REPOSITORY_AUDIT says there is no capture indicator; one exists. **Fixed 19 Dec 2026 (T-041).**
- `SECURITY_ARCHITECTURE.md` does not exist. The plan adds the security sections to
  `SYSTEM_BOUNDARIES.md` and `THREAT_MODEL.md` instead of a new file.

## 3. Architecture (reuse first)

```
voice / typed / scheduled request
  → brain (existing AgentBrain, brain_ladder routing)
  → workflow engine (extends jarvis_voice/tasks: screen steps, checkpoints)
  → target resolver (UIA first, then OCR, then vision grounding; re-found right before acting)
  → safety gateway (one rule table in main; dry-run; People rules; taint; approvals)
  → executor (one stack: engine hands with the sidecar's action_safety checks moved in)
  → verifier (fresh screen fingerprint + UIA state + expected change)
  → overlay (target box before, ripple at, result after) + action log (security log)
```

Decisions this plan proposes (see section 7 for what the owner decides):

1. **One stack.**
   - The engine's live path stays.
   - From the sidecar, the original modules move in: `action_safety` checks, re-find before act,
     password-field refusal, the Esc hook, the Linux portal helpers.
   - The Agent S3 planner is not brought back. The brain already plans.
   - The sidecar is retired once its tests are ported (T-026).
2. **One gateway in main.**
   - A rule table: action kind → low / medium / high, with the effect.
   - The engine asks before every action. This extends the existing pre-tool hook and the People
     `answerTool` path, and does not add a second hook.
   - It covers clicks and typed text too: what is under the pointer decides the risk, for example a
     "Send", "Pay" or "Delete" button, or a focused shell window.
   - Log-only first, then enforced (as S05 and People did).
3. **Untrusted text never authorises.**
   - Page text, OCR text, screen text, file contents and tool output stay tainted (`taint.py`).
   - A tainted turn cannot raise its own permission.
   - Approvals come only from the user's own click or voice, and are tied to the action shown.
4. **Dry-run.**
   - Every workflow step can be planned into a list of actions with targets.
   - The list is shown on the overlay and in the step view, nothing is executed until approved, and
     then exactly the approved list runs.
   - A step whose target moved is re-checked, never guessed.
5. **Vision stays local where it can.**
   - Change detection and OCR run on the PC.
   - A picture goes to a model only when the screen changed meaningfully and the step needs it.
   - In local-only mode nothing leaves the PC; if no local model can do the step, the step says so.
6. **One emergency stop.**
   - Ctrl+Alt+Esc, the physical Esc during an action, the overlay's Stop, a spoken stop, and the user
     taking the mouse.
   - All of them reach the same cancel path. It cancels pending actions and blocks new ones until the
     task is resolved.

## 4. Module map (existing first, new only where nothing fits)

**Main process**
- Extend `electron/services/identity/policy.js`, `roles.js` and the new
  `electron/services/identity/ipc-gate.js` into the rule table, or move them under
  `electron/services/safety/` with a thin re-export.
- `computer-overlay.js` gains target boxes and the timeline.
- `security-log.js` is the action log.

**Engine**
- `screen.py` and `hands.py` gain:
  - verify-before and verify-after, using `action_safety` moved into `jarvis_voice/`;
  - a focus check;
  - window tools: list, focus, move, minimise;
  - an app-launch tool with an allowlist.
- New `jarvis_voice/vision/`:
  - `frames.py`: buffer and change detection with local image diff;
  - `regions.py`: window and region capture;
  - `ocr.py`: Windows OCR (`Windows.Media.Ocr`) first, Tesseract as the fallback.
- `jarvis_voice/tasks/` gains screen steps, checkpoints and a dry-run plan.
- `tasks/guard.py` gets a screen permission that only a user-started workflow holds.

**Renderer**
- The step view (`ActionTrail.tsx`) shows the plan, the approvals and each step's result.
- The floating widget gains Pause and Stop while a workflow runs.

**Overlay**
- `overlay_hud.py` stays the drawing process for now (capture-excluded, click-through).
- Its pause and stop controls are a small separate non-click-through window.

## 5. Risk levels (the brief's three levels, mapped to existing kinds)

| Level | Examples | Effect |
|---|---|---|
| Low | Open an app, look at an authorised window, type into a local editor, navigate a page | Allowed; shown on the overlay |
| Medium | Rename or move files, edit documents, change an app's setting | Allowed after the dry-run list is approved for the workflow |
| High | Delete, send email or messages, publish, submit forms, run shell commands, pay, change account settings | Asked every time, with the exact target shown; a proof by PIN if People is on and the person is not proven |

The People rules (`identity_gate`) stay in force on top: the stricter answer wins.

## 6. Phases

Each phase is behind a default-off flag, shipped log-only where it gates, with tests, docs and a
status entry. No commit or push without the owner's word.

0. **Baseline.**
   - A fresh full test run on the exact commit (all suites including the UI).
   - Fix the stale docs listed in 2.4.
1. **Safety and runtime.**
   - The rule table, log-only.
   - Dry-run.
   - One emergency stop.
   - Action log entries per action.
   - Port `action_safety` into the engine: verify before and after, a check for actions with no
     effect, a focus check.
   - Window and app-launch tools.
2. **Live vision.**
   - Frame buffer with local change detection.
   - Window and region capture.
   - Windows OCR.
   - A capture indicator that stays on while frames are kept.
   - A pause or stop of capture at once from the overlay and the privacy strip.
   - Measure CPU and memory.
3. **Grounding.**
   - Target resolver in the order UIA, OCR text, vision model.
   - Re-find right before acting; check identity and position.
   - Check the result after acting.
   - Local grounding option evaluated (licence first).
4. **Voice.**
   - A spoken "stop" freezes workflows.
   - Voice commands that start workflows.
   - Bangla and Banglish command accuracy measured on the owner's recordings (REMEDIATION voice
     stream).
5. **Workflows.**
   - Screen steps in `tasks/`.
   - Checkpoints, pause and resume, recovery after a restart.
   - Multi-app runs.
   - A completion check from the state after the steps.
   - The brief's "JPG files into Photos" example as the first end-to-end test.
6. **Overlay.**
   - Target box before the click.
   - Annotations: circle, box, arrow.
   - Timeline with small thumbnails, kept in memory only.
   - Pause and stop that stay reachable while the main window is minimised.
7. **Production.**
   - Full regression.
   - Prompt-injection tests: OCR text, page text and a file that ask for an action.
   - Performance measured, not assumed.
   - Packaging, and a clean-machine install.

## 7. Owner decisions needed before starting

1. Go-ahead, and the order against the REMEDIATION plan (S02 and S01 first there) and the People
   work.
2. One stack: retire the sidecar after porting its safety, or keep both.
3. Grounding: stay with UIA + OCR only, or allow a cloud vision model (UI-TARS through OpenRouter)
   when local-only is off.
4. Licences: the vendor-derived screen files (`hands.py`, `screen.py`, `overlay_hud.py`, ...) block a
   release. Get permission, replace them, or keep the product private.
5. Dry-run by default for medium-risk workflows, or only on request.
6. Whether background (scheduled) workflows may ever touch the screen.

## 8. What only the owner can do

- Real desktop runs: Photoshop or other licensed apps, multi-monitor setups, high DPI.
- Bangla voice commands recorded by real people.
- A clean Windows machine install.
- Linux Wayland and macOS runs.

## 9. Known limits, stated now

- Screen grounding fails on custom-drawn UIs with no accessibility data. OCR and vision then decide,
  and both can be wrong; the verifier catches most of these, not all.
- Speed and accuracy figures will be measured; none are promised here.
- macOS and Wayland stay "not verified" until run on those systems.

## 10. Status

### Wave 1, 19 Dec 2026: built, tested, not verified on a real desktop

Branch `desktop-agent` (worktree `NEMESIS-desktop`, from `edb84bb`). Nothing committed. The app was
not started and nothing was run on a real desktop beyond read-only window listing and one hidden test
window. Every threshold and time below is a first value, marked as such in the code.

Owner decisions given with the go-ahead (section 7): one stack, the engine's live path (the sidecar
is not deleted in this wave); grounding by UI Automation and local OCR, the cloud UI-TARS aim stays
optional and off; all new code original; no release; dry-run on by default for medium and high risk
workflows (wave 2); scheduled background jobs never touch the screen.

| Part | What was built | Flag | Status |
|---|---|---|---|
| Phase 0 (T-041) | Baseline on `edb84bb` (section 2); stale docs fixed (2.4) | none | Done |
| Checks around every screen action (T-042) | New `jarvis_voice/action_checks.py` (original; the idea of the sidecar's `action_safety.py`, no code copied). Before: fresh-screen fingerprint against the brain's last look (moving content and Jarvis's own visible windows left out), focus check for type and key, password-box refusal (type, and key presses that write characters), re-find before `click_element`. After: "no visible change" note, stop after 3 in a row; stop after 3 refusals for a screen that never settles. Each check is reported as a `screen` event with phase `check` and kept in `ScreenTools.last_checks`. A reading that fails skips its check (ok `null`), never the action | on (only refuses more); `CheckLimits` defaults, not yet in settings.toml | Tested with fakes |
| Window and app tools (T-043) | New `jarvis_voice/windows_tools.py`: `list_windows`, `focus_window`, `minimise_window`, `maximise_window`, `restore_window`, `move_window`, `close_window` (confirm + on-screen approval, WM_CLOSE only), `launch_app` (Start menu shortcuts, Store apps, Program Files .exe; shells, script hosts, uninstallers, Downloads/Temp refused; asks in a turn tainted by anything but the screen). On the `computer` server, so the existing review, People rules, permission and taint apply | `[screen] window_tools`, default **on**, on the brain that has the screen hands (the app always sends aim `claude`, `electron/services/voice-beta/config.js` `_aim()`; there is no off switch for screen control in Settings) | Tested with fakes |
| Live vision and OCR (T-044, T-045 first part) | New `jarvis_voice/vision/` (`frames.py`, `regions.py`, `ocr.py`, `tools.py`): `read_screen_text` (Windows OCR through the OS, Tesseract only if already installed; output marked UNTRUSTED; taints the turn as `taint.SCREEN_TEXT`, so screen typing and keys ask after it) and `wait_for_screen_change` (local change detection, adaptive pace, nothing written to disk, no picture leaves the engine) | `[screen] live_vision`, default off | Tested with fakes |
| One emergency stop (T-046) | New `electron/services/emergency-stop.js` (`stopAll(reason)`): Ctrl+Alt+Esc (held while the engine has screen hands; the sidecar shared it until the sidecar was removed on 22 Dec 2026, DC-01), the HUD's Esc and Stop (before this wave it did not reach engine screen work), the floating window's Stop, and a stop started in the engine. Reaches the engine (`POST /beta/stop-all` → `stop_all.py`: hands latched until the user's next turn, live-vision watches ended, approval questions answered no, screen-holding tasks stopped, conversation work and work desks stopped), the sidecar (until its removal on 22 Dec 2026) and the app's open questions; one security-log entry; page event `emergency-stop:event` | none (only stops and refuses) | Tested with fakes |

Not built in wave 1: the target resolver that falls back from UI Automation to OCR text (T-045 second
part); the physical Esc hook during an action; a spoken stop that goes through `stopAll` (a spoken
stop still interrupts the brain and the hands as before, see "Wave 2"); target boxes on the overlay;
the renderer showing `emergency-stop:event` and the `check` events.

Test totals at the end of wave 1 are in `history/IMPLEMENTATION_STATUS.md` (Runs) and `TESTING_STRATEGY.md`.

What only a real desktop run can show (none of it was done): whether the first-value thresholds
refuse a changed screen without refusing correct actions (caret blink, video, animations, checkbox
ticks, high DPI, several monitors); whether `SetForegroundWindow` gets focus under Windows'
focus-stealing rules; elevated windows ignoring the calls; Store app launch; Windows OCR quality; the
HUD glow and privacy-strip flag during a watch; capture time and CPU during a watch; Ctrl+Alt+Esc
taken by another app; the emergency stop end to end.

### Wave 2: next, after the People / identity merge

1. **One rule table in main, log-only first** (T-047): action kind → low / medium / high, reading
   `ScreenTools.last_checks` and the `check` events (a shell, terminal or Run box in front is flagged
   `risk: "high"` today and only flagged). `close_window`'s approval and `launch_app`'s taint question
   move from inside `windows_tools.py` to the table.
2. **Dry-run** (T-024), on by default for medium and high risk workflows: the planned list of actions
   with targets is shown and only the approved list runs.
3. **Overlay target boxes** before a click, and the `check` events and the emergency stop shown in the
   step view (`ActionTrail.tsx`) and the floating window.
4. **Workflows with screen steps** in `jarvis_voice/tasks/` (checkpoints, pause and resume,
   recovery), started by the user only; scheduled jobs never touch the screen.
5. The spoken stop through `stop_all` (`agent_service.py`), the target resolver (UIA, then OCR text),
   `CheckLimits` in settings.toml, the new tools named in the system prompt, and a refusal of new
   sidecar tasks while the stop holds (no longer needed: the sidecar was removed on 22 Dec 2026, DC-01).

### Wave 2 status (integration, 19 Dec 2026): built, tested with fakes, not run on a real desktop

Worktree `NEMESIS-desktop`, branch `wave2` from `a97ed09`, nothing committed. Each area's own section
below has the details; this table is the state of the five points above after the integration run.

| Point | State | Flag |
|---|---|---|
| 1. Rule table (T-047) | Built in main (`electron/services/safety/`) with an engine reader (`rules_table.py`). Consulted beside People's ipc-gate, the engine's tool question, phone requests and, since the integration, the `check` events marked `risk: "high"` (log-only). `close_window`'s approval and `launch_app`'s taint question have **not** moved into the table; they stay in `windows_tools.py` | `rules_mode` `log` by default (`<userData>/safety-rules.json`) |
| 2. Dry-run (T-024) | Built inside workflows: a plan with a medium or high step waits for the approval banner; a high step is asked again before it is handed out | `[agent] workflows`, default off |
| 3. Overlay target boxes, check events in the step view | Built: target box, click ripple, refusal marker, step results in the HUD timeline and `ActionTrail.tsx` ("Not done" / "Partly done"). The floating window does not show the check events | none (display only) |
| 4. Workflows with screen steps | Built: checkpoints, pause and resume, restart recovery, emergency stop; screen steps only in a turn the user began | `[agent] workflows`, default off |
| 5. Rest | Target resolver built (`find_on_screen`, `click_text`, `[screen] live_vision`). Action-check findings fixed and `strict_checks` on by default. **Not built:** the spoken stop through `stop_all`, `CheckLimits` in settings.toml, the new tools in the system prompt's hands list (`config.SCREEN_TOOL_NAMES`). (Refusing new sidecar tasks while the stop holds is no longer needed: the sidecar was removed on 22 Dec 2026, DC-01.) | |

Integration test run (all suites green): see `history/IMPLEMENTATION_STATUS.md`, Runs, 19 Dec 2026 `wave2`.
Still only a real desktop can show any of it working; the list under wave 1 applies, plus: the
resolver's scores on real apps, the overlay marks' positions at high DPI and on several monitors, and
whether `strict_checks` refuses correct actions in daily use.

## Open findings in the action checks (19 Dec 2026): all seven fixed

An independent check found these seven in `action_checks.py` and `screen.py`. The section above said none was fixed. In fact the repairs were already in commit `aa08c9c` (the tests marked "Repair:"). On 19 Dec (wave 2) the reviewer's own repro scripts were run again against that code: six of the seven no longer reproduced. The seventh, the second half of finding 1 (never mask the square around the target), was missing and is now fixed. One more false refusal was found and fixed: a second scroll at the same place in one reply. With all seven fixed, **`[screen] strict_checks` is now on by default** (config.py), so the `fresh` and `effect` checks run. `strict_checks = false` in settings.toml turns only those two off. The focus, password and re-find checks stay on either way. All tests are in `jarvis-voice/tests/test_action_checks.py` (AC) and `jarvis-voice/tests/test_screen_checks.py` (SC). They use generated images and fakes only. None of this was run on a real desktop.

- **high, fixed**: Jarvis's own windows were masked even when other windows covered them.
  - The reader now lists every shown window from the top of the z-order down (EnumWindows) and masks only the visible parts (`visible_parts`, at both reads).
  - New in wave 2: the square around a target is never masked as Jarvis, even if the reader gets the z-order wrong.
  - Tests:
    - AC `OwnPartsTests.test_a_window_above_jarvis_hides_that_part`, `test_the_square_around_a_target_is_never_masked_as_jarvis`
    - SC `OwnWindowTests.test_a_dialog_of_another_app_over_the_jarvis_window_counts`, `test_jarvis_behind_the_app_is_not_masked`, `test_a_reader_that_misses_the_window_on_top_still_sees_a_dialog_at_the_target`
    - SC `test_the_orb_moving_next_to_the_target_does_not_block` (the orb next to the target is moving content, so it does not refuse)
- **high, fixed**: A dialog or tooltip still fading in at the target was masked as moving content.
  - The probe takes three reads, and only cells that changed in both gaps count as moving.
  - In the target's square, moving content is never left out on the probe alone. That square is watched every `poll_s` for up to `near_settle_s` (0.6 s, first value). If it goes still, it was something arriving, and it counts.
  - Tests:
    - SC `ArrivingContentTests.test_a_dialog_done_fading_in_during_the_probe_is_refused`, `test_a_slow_fade_at_the_target_is_watched_until_it_stands_still`, `test_a_slow_tooltip_at_the_target_is_watched_until_it_stands_still`, `test_a_video_under_the_target_still_lets_the_click_through`
    - AC `MovingNearTargetTests`
- **high, fixed**: From the 2nd action in a reply, the basis was the screen after the hands' own action.
  - There are now two bases. The square around a click, drag or scroll target is compared with the picture the brain really got. The whole-screen share may use the screen after the hands' own action.
  - The old `test_the_hands_own_effect_is_expected_by_the_next_action` is now SC `test_a_dialog_the_hands_opened_under_the_next_target_is_refused`, which expects a refusal.
  - One exception, new in wave 2: a scroll right after the hands' own scroll, within `rescroll_px` (24 px, first value), uses the after-scroll screen. Since the second check, only while the same window is in front as at the brain's picture (SC `RescrollTests`).
  - Tests:
    - SC `test_the_hands_own_effect_elsewhere_is_expected_by_the_next_action`, `test_typing_after_the_hands_own_click_goes_through`
    - SC `test_a_second_scroll_at_the_same_place_goes_through`, `test_a_click_after_the_hands_own_scroll_is_still_checked_against_the_look`, `test_a_scroll_elsewhere_after_a_scroll_is_still_checked_against_the_look`
    - AC `SamePlaceTests`
- **medium, fixed**: Refusals for staleness had no limit.
  - Cells that changed at two refusals (between different looks) are learned as content that updates on its own. They are left out away from the target, never in the target's square. (Before the second check, one refusal was enough: see below.)
  - `max_stale` refusals in a row (3, first value) stop the screen work with a clear message, as the sidecar's MAX_STALE_REPLANS did, until the user speaks.
  - Tests: SC `NeverSettlesTests.test_a_slowly_updating_graph_is_learned_after_two_refusals`, `test_a_graph_next_to_the_target_is_never_excused`, `test_three_refusals_in_a_row_stop_the_screen_work`, `test_an_action_that_passes_starts_the_count_again`
- **medium, fixed**: Small correct actions read as "no visible change".
  - Around a click or drag point, a finer noise level (`effect_near_noise` 6) and one changed cell are enough.
  - Typing needs one changed cell (`type_min_cells`).
  - Tests: SC `SmallEffectTests.test_checkbox_ticks`, `test_radio_dots`, `test_three_letters_typed`, `test_a_click_that_changes_nothing_is_still_told`
- **medium, fixed**: Type or key with no look this turn recorded focus ok=True.
  - Focus and fresh are now recorded with ok `null` ("no look this turn to compare with").
  - Typing or keys into a shell, terminal or Run box with no look this turn are refused with a fresh picture.
  - Tests: SC `FocusTests.test_no_look_this_turn_means_nothing_to_compare`, `test_no_look_this_turn_and_a_shell_in_front_means_look_first`, `test_no_look_keys_into_a_shell_too`
- **medium, fixed**: The password refusal could be bypassed through the key tool.
  - `key_writes` sends key chords to the password check when they hold a character key, AltGr or a paste (ctrl+v, ctrl+shift+v, shift+Insert).
  - Tab, Return, Escape, arrows, F-keys and ctrl/alt/win shortcuts stay allowed.
  - Tests:
    - SC `PasswordTests.test_keys_that_write_into_a_password_box_are_refused`, `test_moving_and_shortcut_keys_into_a_password_box_still_work`
    - AC `KeyWritesTests`
  - Since the second check, also a call that moves the focus itself (below).

### Second check of the repairs (19 Dec 2026, wave 2)

A second independent check found three more problems. All three were reproduced with its scripts first, then covered by tests that failed before the fix.

- **medium, fixed**: The focus and password checks ran once, before a type or key call with several presses. A Tab, a Return, alt+Tab or win+r inside the call got past them: `type "alice\thunter2\n"` and `key "Tab h u n t e r 2 Return"` put `hunter2` in a password box, `key "alt+Tab h i"` typed into whatever window came forward, and `key "win+r c m d Return"` with no look ran cmd through the Run box.
  - Such a call is now sent in parts (`action_checks.type_parts`, `key_parts`). Typed text splits where a Tab or a new line is followed by more text. Key presses split before each run of writing keys that follows a key that does not write (Tab, Return, alt+Tab, win+r, ctrl+a, an arrow). The repeats count as one sequence.
  - Before each later part, after `refocus_s` (0.1 s, first value) for the app to move its focus, the focus check and the password read run again. The focus check compares with the window at the brain's last look, or, with no look this turn, with the window in front when the call began.
  - A refusal there stops the rest. The brain gets "PARTLY DONE: ..." with what went and a fresh picture (never "Nothing was done"). Such a refusal does not count toward the `max_stale` stop, because the call's own keys moved the focus, not a screen that keeps changing. Its check records carry `part`.
  - Not refused: lines typed into one editor (each part is checked and passes), text that ends in a Return (one part), a shortcut then letters in the same window, keys with no focus move before letters (one press, as before). The 8000-character type limit still applies to the whole text.
  - Tests:
    - SC `FocusInsideOneCallTests` (11 tests: the four bypasses above, a window switch with no look, a repeat that puts letters after a Tab, the type limit, and four that must still pass)
    - AC `PartsTests`
- **medium, fixed**: After one refusal, everything that changed in that area was left out for the rest of the turn. A panel that appeared once, then a "Delete all files?" dialog in the same place, let the second click through with no note.
  - At a refusal, what changed is only a suspect. Cells are learned only when they change again at the next refusal.
  - The learned area never grows past `restless_max_frac` (5 % of the screen, first value: about a 480x360 pixel panel at 1080p). Cells that would take it past that are not learned and keep counting.
  - When learned cells hid a change at an action that passed, the brain is told ("N% of the screen kept changing on its own ... was not checked") and the fresh record carries `learned` (the hidden cells).
  - Not done: refusing to learn a large solid block. A white dialog over a white page changes only scattered cells, so "solid" cannot be told from the fingerprint. The two-refusal rule and the cap cover the one-off case instead.
  - Tests:
    - SC `LearnedAreaTests.test_one_refusal_for_a_panel_does_not_hide_a_dialog_there_later`, `test_a_big_area_that_keeps_changing_is_never_learned`
    - SC `NeverSettlesTests.test_a_slowly_updating_graph_is_learned_after_two_refusals` (now two refusals, and checks the note)
    - AC `LearnedMaskTests`
- **low, partly fixed**: The "scroll again at the same place" exception also let a scroll land on something the first scroll opened at the target.
  - Fixed when the first scroll brought another window to the front (a dialog window): the exception now needs the same window in front as at the brain's picture, so the second scroll is checked against that picture and refused. Test: SC `RescrollTests.test_a_second_scroll_over_a_window_the_first_one_brought_forward_is_checked_against_the_look`.
  - **Still open, stated as a limit**: a popup inside the same window (an in-page menu or overlay that the first scroll opened under the pointer) is not told apart from the page scrolling, so the second scroll goes through. On fingerprints, a scrolled page and a new popup both change the whole square around the target. A scroll over something the brain never saw can change a value (a select box, a number spinner, a zoom slider). Telling them apart needs a shift match of the page (not done: cell-sized fingerprints shift poorly at scroll steps that are not whole cells) or the control under the pointer from UI Automation.

Fingerprint time, measured on generated images on the dev PC (Pillow 13, Python 3.11). This is the median of 60 runs and does not include the screen grab:

| Screen size | Fingerprint |
|---|---|
| 1920x1080 | 0.9 to 1.5 ms |
| 2560x1440 | 1.6 to 3.1 ms |
| 3840x1128 (two screens) | 2.6 to 3.0 ms |
| 3840x2160 | 11 to 26 ms (two runs on a busy machine) |

At every size, one compare (with the own-window mask and a target) took 0.07 to 0.25 ms. The three-read moving mask took 0.6 to 1.2 ms. A check that refuses also waits for the probe (2 x 0.15 s) and, if the target's square keeps changing, up to 0.6 s more.

Known limits, stated now:
- Every threshold is a first value. None was checked on a real desktop: high DPI, several monitors, real fade times, real toasts. A toast bigger than about 2 % of the screen refuses one action, and the brain gets a fresh picture.
- A fade-in slower than the probe (0.3 s) away from the target is treated as moving content. Only the target's square is watched until it goes still.
- The Run box is recognised by its English title only.
- Clicking on Jarvis's own visible window: its own changes there count only in the target's square, so the orb next to the target costs the probe and the watch (about 0.9 s), then the click passes.
- A type or key call sent in parts waits `refocus_s` (0.1 s) per part and reads the focused control again (a UI Automation read, up to `focus_timeout_s`). Many short lines cost that many reads. Whether 0.1 s is enough for real apps to move their focus was not checked on a real desktop.
- A dashboard graph bigger than `restless_max_frac` (5 %) is never learned, so it refuses up to three actions and then stops the screen work with the "screen kept changing" message.

## Target resolver (T-045 second part, wave 2, 19 Dec 2026): built, tested with fakes, not run on a real desktop

New `jarvis-voice/jarvis_voice/vision/resolve.py`; two brain tools added in `vision/tools.py` on the `computer` server, behind `[screen] live_vision` (default off), made by `vision.tools.resolver_sdk_tools(screen)` beside the two existing vision tools (agent.py).

- `find_on_screen(query, window?, role?)`: UI Automation first (the window in front only), then local OCR text (`vision/ocr.py`) only when UI Automation found nothing scoring 0.75 or more. Candidates `{source: uia|ocr, name, role, rect, confidence, window}`, best first, at most 8. One thing reported twice in the same place (a list item and its button, a control and its OCR text) counts once. Two candidates less than 0.1 apart are reported as equally good: the brain is told to ask, never to guess. Nothing is clicked.
- `click_text(query, window?, role?, action?)`: clicks only when exactly one candidate clearly fits and scores 0.75 or more (exact name, starts-with, or whole words; never a part-word, line-only or near match). It is found again right before the click (same source, same name, within `CheckLimits.refind_move_px` = 8 px, still the only good fit, still enabled, same window in front); a private window at the point refuses. The click goes through `ScreenTools.call`: `click_element` for a UI Automation control (its own reachability, disabled, private and re-find checks), the click by position for OCR text (needs a screenshot this turn; the position is checked to land back inside the words' box). So the action checks, the user-took-the-mouse stop, the emergency stop and the broken-step rule apply as for any click.
- Never the cloud pointing model: under the `uitars` aim, OCR text is refused (use `left_click` with a target); UI Automation controls still work.
- Taint: both tools are `taint.SCREEN_TEXT` (like `read_screen_text`), so screen typing and keys ask after them. Results start with an UNTRUSTED line.
- Not in `identity_gate.TOOL_KINDS` (neither are `read_screen_text` and `wait_for_screen_change`): they are sorted as run_command, the most guarded default. Not yet named in the system prompt (`config.SCREEN_TOOL_NAMES`).
- Every threshold (scores 1.0 / 0.85 / 0.8 / 0.6, near match from 0.8 similarity weighted 0.7, 0.75 to click, 0.1 tie gap, 8 px) is a first value.
- Tests: `jarvis-voice/tests/test_vision_resolve.py` (fake UI Automation trees, fake OCR results: ambiguity, nothing found, weak fit, moved and gone before the click, private window, emergency stop, stop between find and click, grid aim, no screenshot, pointing-model aim).

Only a real desktop can show: Windows OCR word boxes on real apps and scalings; whether 0.75 / 0.1 / 8 px refuse correct clicks or let wrong ones through; how long the two OCR reads of a click take; apps whose UI Automation names differ from the visible text.

Repairs after an independent check (19 Dec 2026), each with a test in `test_vision_resolve.py`:
- Broken-step rule: a `click_text` that does not click (ambiguous, weak, nothing found, moved, private, no screenshot, stopped, failed) now marks the step broken (`ScreenTools._broken_seq`), so a `type` or `key` later in the same message gets "Not executed". A `click_text` after a broken step does not run either.
- Two UI Automation controls of the same kind and the same name, one inside the other (an expanded tree item and its child), are no longer merged into one: the result is "ambiguous" and nothing is clicked, as `click_element` does.
- With a `role`, OCR is not read (text has no kind), and the result says so. Before, `role: button` could click plain text.
- OCR text inside Jarvis's own windows (the hands' `own_rects`: the transcript, the Action Trail) is left out, with a note. Before, the user's own words echoed there could be clicked, or tie with the real button.
- The vision tools' hands-stop check also reads the emergency stop's latch (`hands.stop_latched()`), so `click_text` (and a watch) stop on the latch alone.
- When UI Automation finds a good fit, the result says that the rest of the screen was not read (another window may show the same name); the tool descriptions say it too. This is by design, not changed.
- Not changed: UI Automation controls of Jarvis's own window when it is the window in front are listed, as `click_element` lists them.

## Wave 2: workflows (Phase 5), 19 Dec 2026: built, tested with fakes, not run on a real desktop

Off by default: `[agent] workflows = true` in settings.toml (`config.AgentLimits.workflows`). While it is off nothing changes; background tasks are unchanged either way. Nothing was run with a real model, a real approval banner or a real desktop.

- **Not a second task system.** A workflow is a task in `tasks/store.py` (agent `workflow`); its steps are the task's `plan`, so the Task panel shows them; pause, resume and cancel are the existing task tools and panel buttons (`runner.pause` pauses a workflow between steps at once, and after the step in progress otherwise).
- **The brain runs every step, the engine never does.** New `jarvis_voice/tasks/workflow.py` hands out one step at a time ("call this tool with these arguments") and takes the brain's report. Each step is the brain's own tool call, so the deny list, taint gate SA-02, upload approval SA-04, the approvals, People rules, local-only mode and the screen checks all still apply; a workflow only adds questions.
- **Steps** (`jarvis_voice/tasks/plan.py`): `{say, kind, tool, args, risk?}`. Risk is the strictest of the step kind's first-value risk (section 5), a floor from the tool itself (`TOOL_STEP_KINDS`: a click, key or drag is medium and a typed text low whatever kind the brain named; a tool name that sends, deletes, pays or publishes is high; shell high; any other tool is medium unless People's kinds for it are all harmless), the rule table (`rules_table.decide_all` over `identity_gate.kinds(tool, args)`, workflow step) and what the brain said: neither its kind nor its risk can lower a step's risk. The table's effect is recorded per step and logged when it is prove or deny (log-only, like the table everywhere in the engine today). A step that starts a task, a workflow, a sub-agent or a schedule is refused.
- **Dry-run** (owner decision, on by default for medium and high risk): the plan goes to the existing approval banner (`approval.APPROVALS`, the user's own click; 90 s, no answer = no) and nothing runs until it is approved; a no cancels the workflow. Every step is shown with its risk, its tool and its main target (path, app, recipient, ...); a plan longer than the banner's 400 characters is asked as pages ("part 1 of 3"), each needing its own yes. A high risk step is asked once more, with the step shown, right before it is handed out. `dry_run: true` asks for a low risk plan too. A steer note is never an approval.
- **Checks and completion.** After a report the effect is checked with `verify_done.check` on the step's approved tool and arguments (a written file is read back from disk). Only "seen" steps are called checked; the finished workflow's result lists the checked steps and the ones that ran with only the tool's word, and tells the brain to confirm only the checked ones. A check that does not find the effect is a failed step.
- **Failures.** A step safe to repeat (looking, reading, focusing, writing the same file) is tried once more; any other failure ends the workflow with the step, its words and the error. Safe to repeat needs both the brain's kind and the tool (`plan.RETRY_SAFE_TOOLS`), a step that is not high, and no People kind for accounts, money, devices or commands.
- **Taint (SA-02) across turns.** A workflow planned in a turn that had read untrusted content keeps those sources (`workflow.taint`), always asks for its plan (with the taint label in the security log, and "Planned after reading ..." on the banner), and taints every later turn that gets one of its steps before the step is handed out (`workflow.mark_turn_taint` on the brain's turn taint), so the step's own tool call meets agent.py's taint gate as it would have in the planning turn. If the turn cannot be tainted, no step is handed out.
- **Checkpoint and restart.** task.json is rewritten after every hand-out and report (`workflow.checkpoint`, each step's status, attempts, check and error). After an engine restart a running workflow is paused (`runner.recover`); a step in progress that is not safe to repeat becomes `needs_verify` and the brain is told to check whether it happened, never to repeat it.
- **Screen only from a live request** (owner decision): a workflow with a screen step (`mcp__computer__*`, `mcp__chrome__*`, a screen kind, the tool's own screen kind, or People's `control_screen` kind, which covers the app's `operate_app` and `take_screenshot` and the engine's own browser; kinds that cannot be read count as the screen) starts and continues only in a turn the user began (spoken or typed: `workflow.turn_origin` reads the brain's turn record and People's line origin). A fired schedule, a background job's news, the app's own moment or an unknown origin is refused with a clear message (`guard.workflow_screen_ok`).
- **Emergency stop.** `runner.stop_screen_work` (reached by `stop_all.py`) now also stops every open workflow, screen or not; the checkpoint stays and the result says what was checked, what was in progress and what never started. A report that arrives after the stop is still recorded.
- **Interfaces.** Brain tools on the `tasks` server: `start_workflow {goal, steps[], dry_run?}`, `workflow_next {id}`, `workflow_report {id, step, ok, error?, output?}`. Task record: `workflow {version, origin, dry_run, approved, approved_at, checkpoint, taint}`, `screen`, and per plan step `kind, risk, tool, args, screen, retry_safe, attempts, check, seen, error, table`. Events: the existing `task` event only. No IPC channel was added.
- **Tests.** `jarvis-voice/tests/test_workflow_engine.py` (47, fakes only: plan checks, low risk run, verified completion, dry-run wait and no, high step asked again (and held by a pause while asked), retry once, no retry, pause / resume / cancel, restart recovery, schedule refusal, emergency stop during a step and during the plan question, the flag and the tools) and `test_workflow_review_fixes.py` (20, one class per review finding below).
- **Review repairs (19 Dec 2026).** An independent check found five problems; all five were reproduced and fixed with tests: (1) a workflow carried untrusted instructions past SA-02 into a later clean turn: fixed as in the taint bullet above, in the workflow layer; (2) `operate_app` / `take_screenshot` were not seen as the screen, so a schedule could start them: now found by People's kinds; (3) the brain's kind could lower risk and make a click, key press or send "safe to repeat": now the tool sets the floor and an explicit list decides repeats; (4) the plan banner was cut at 400 characters and showed no tools or targets: now pages with tool and target; (5) Resume on a workflow and a restart during the plan question left text that promised something that does not happen: Resume now says the assistant must continue it, and after a restart the question says no banner is showing until the assistant continues. Not changed: `taint.py` itself (another owner's file) does not list `start_workflow` / `workflow_next` (see known limits).

Known limits and what is left:
- The engine does not see whether the brain's tool call matched the handed-out step (no hook compares them yet; a log-only match in the pre-tool hook is the next step). Every call still passes the brain's gates.
- Only file writes and edits can be checked after the fact; screen steps are reported as "not checked" until a verifier from the state after the step exists (Phase 3).
- The window tools have no People kind (`identity_gate.TOOL_KINDS`), so the table ranks them run_command (high) and each such step is asked about every time. The three workflow tools also have no People kind yet (they fall to run_command, like `start_task`).
- The banner pages show each step's tool and main target, not its full arguments; the full list with arguments is in the tool result. The Task panel shows steps and status only (not risk, tool or check): a renderer change.
- `taint.py` does not gate `mcp__tasks__start_workflow` or treat `workflow_next` / `workflow_report` as a source; the workflow layer covers both (above). Adding them there too (owner of `taint.py`) would make the agent's own gate ask before the plan is even stored.
- A resumed or queued workflow waits for the assistant to call `workflow_next`; nothing drives it on its own, and it counts as an open task until finished or cancelled.
- All kinds, risks, retry rules and the 2 tries are first values.

Only a real run can show: whether a model plans steps in this shape and follows the one-step hand-outs; the approval banner with a real plan; the "JPG files into Photos" example end to end.

## Wave 2: overlay marks, action timeline and real-event core states (Phase 6 first part, remediation P2 interface), 19 Dec 2026: built, tested with fakes, not run on a real desktop

What the overlay shows around one engine screen action, only from the engine's own events:

- Engine (`screen.py`, two one-line emitters): a `screen` event with phase `target` (step, tool, `points` in desktop pixels; sent in `_guard` after the basic guard and before the action checks, only for inputs with a place) and phase `acted` (step, tool; sent right after the input ran). Tests: `jarvis-voice/tests/test_screen_marks.py`.
- Main: `voice-beta/screen.js` hands `target`, `acted` and `check` on as `screen_mark` overlay events, cut to safe fields by `electron/services/overlay-marks.js` `cleanScreenMark` (a check's window title, program name and kind never leave it). A refused check (ok false, before the input) also goes to the page as `voice-beta:screen`.
- `overlay-marks.js` (pure): target box from `target`; a click ripple from `acted` only for click tools with a box of the same step (a drag ripples at its end point; scroll and pointer moves have a box, no ripple); a refusal marker with the engine's reason from `check` ok false, only where that step had a box. `ok: null` (could not check) draws nothing; `effect` and `stuck` (after the input) are a timeline result, not a marker. Ripple and refusal ids keep counting across runs, so an old ripple never replays.
- `computer-overlay.js` keeps the marks, sends `{"cmd":"marks"}` to the HUD process, clears them on a new step, stopping, the task's end and hide, and writes each step's result (`running`, `ran`, `refused`, `no_change`, with the reason) on its row of `state.history`, the HUD's details panel (the action timeline, last 8 rows).
- `overlay_hud.py` class `Marks` draws them: a rounded box (no corner marks) centred on the point, a growing ring, a red ring with a short "NOT DONE" card; all click-through and excluded from capture like the rest of the HUD. Pure rules and first-value sizes and times in `jarvis-computer/overlay_marks.py`. While a run sends real marks, the comet's own ripple (a guess from a cursor jump; it was also used for the sidecar agent, removed on 22 Dec 2026) is off. The capture indicator, the Esc hook and the emergency stop are unchanged.
- Step view: `ActionTrail.tsx` marks a step a check refused as "Not done" with the reason (`voice-beta:screen`, bound to the newest screen step of the same tool, `features/command/screenRefusals.ts`). New strings `trail.refused` (en, bn).

Core states (`src/renderer/state/coreState.ts`, the table at its top lists each state's event):

- Fixed: the chat keeps a tool's short name, so the `mcp__computer__` test in `toolKind` never matched on the live path and a screen click showed as a plain tool, with the privacy strip's screen flag off. `liveKinds` now takes the engine's own `screen` flag of the same call (set from the full tool name in `jarvis-activity working`). `read_screen_text` and `wait_for_screen_change` are looks; the window tools that only move, open or close windows are plain tools. Tests: `coreState.events.test.ts` (each state from the actions the real events dispatch).
- Still stand-ins, each needs an engine emitter that is not built: "thinking" is "a turn is open and nothing else runs" (no model request open / closed event); "completed" is "a tool of the turn came back ok" (step_done carries no `verify_done` status; the smallest emitter is that status on `tool_end` in `agent_stream.py` and its forwarding in `agent_service.py`); a screen action counts as a look because no event says whether the brain got a picture after it (a `look` event from `screen.py` `_look` would say it). Background work stays a subsystem and the Intelligence wing's task line, not a core state.

Only a real desktop run can show: the box, ripple and refusal marker on the right pixel at high DPI and on several monitors, their timing, and that the HUD process keeps up while the engine acts.

Repairs after the independent check (19 Dec 2026). All five findings were reproduced, then fixed:

- A type or key call stopped part way (`screen.py` `_PartDone`: the first part was typed, then a check refused a later part) showed "Not done". `cleanScreenMark` now keeps the check's `part` (a whole number from 1). Such a refusal gives the result `partly` ("Partly done", warn tone on the HUD). It draws no "NOT DONE" marker, and the step view shows `trail.partly`. `voice-beta:screen` has an optional `part`.
- The "never settled" `stuck` record that `screen.py` sends right after a refusal before the input turned "refused" into "No visible change". `effect` and `stuck` now give `no_change` only when that step's row already says `ran` (`resultOf(ev, prior)`, with `prior` from `resultFor`).
- A step whose input never reported (hands error, the user took the mouse, a stop) stayed "Running". `settleRunning` now drops that result at the next step and at a normal end. It sets `stopped` ("Stopped") at `stopping` and at a stopped end. A late `acted` still sets `ran`.
- A `target` that arrives after `stopping` is dropped: no box and no "running" row. Late `acted` and `check` events still write their row.
- Tests now replay the engine's recorded event orders (part refusal, refusal then stuck) through `screen.js` and `computer-overlay.js`. The engine side of the same orders is pinned in `test_screen_marks.py` `RefusalSequenceTests`.

## Free drawing on the screen (20 Dec 2026): built, tested with fakes, not run on a real desktop

The brain can point something out by drawing on the overlay. Off by default.

- **Tool** (`jarvis-voice/jarvis_voice/draw.py`): `draw_on_screen` on the screen hands' server. Up to 6 shapes a call: `arrow`, `circle`, `box`, `underline`, `text` (a short label alone). Any shape may carry a label of at most 40 characters. Colour is one of `blue`, `red`, `green`, `yellow`, `white`. It stays 2 to 15 seconds (default 6). `action: "clear"` takes it down. Unknown fields, an unknown kind or colour, more than 6 shapes and seconds out of range are refused; a label is cleaned to one line (control and direction-override characters removed) and cut.
- **Place**: each shape has exactly one. `at` (a point) or `box` (an area) of the brain's latest screenshot, in the same pixels or 0-1000 grid as a click, so only after it looked in this turn. Or `target`: a control's name, found by `vision/resolve.py` (UI Automation, then local OCR; never the cloud pointing model). At the UI-TARS screen setting the brain gives no positions, so only `target` is offered there.
- **Draw-only**: the module calls none of the hands' input. Its event is `draw` (`show` / `clear`), apart from the action marks (`screen`: target / acted / check). A drawing changes no target box, ripple, refusal or timeline row, and is not a step.
- **Still what the brain saw**: a shape placed by `at`, `box` or `from` is a place in the brain's last picture. Right before it is sent the screens are read again and the screen's fingerprint is compared with that picture's, with the compare, limits and moving-content probe of a click's "fresh" check (`action_checks.py`): over 2% of the screen different, or 6 changed cells round a place (a box counts at its middle and four corners), and nothing is drawn; the brain is told to look again. The engine's own action after the last picture counts as a change. A `target` is found on the screen in the same call, so it is not held to the picture. When the compare cannot be made (`strict_checks` off, hands that give no fingerprint, a read that fails) the shapes are drawn and the result says the places were not checked. The check reads only: no mark, no step, no change to what the next click expects.
- **Refused, nothing drawn**: the emergency stop's latch; a shape that touches a private window; a place in a black area between screens; a position given without a look in this turn; a screen or a place that changed since that look; screens added, removed or moved since that look; a stop while a control is looked for. "Touches a private window" means the place, the shape's outline, an arrow's line or tail, or the room its label may take (`draw.reach`). The engine does not know the screen's scale or the label's real width, so that room is an estimate: the HUD's sizes at 150% and 11 pixels a character, generous at 100-150% scaling and a little short above. A test holds it against the HUD's own layout at 100% and 150%. A `target` that is not found, is ambiguous, is a weak fit or lies in the assistant's own window is not drawn, and the result says which (the other shapes are drawn).
- **App**: `voice-beta/draw.js` -> `overlay-marks.js` (`cleanDrawing`, kind `draw`) -> `computer-overlay.js` -> the HUD's `marks` message. The drawing goes: after its seconds (plus 0.4 s for the HUD's fade); when a new one replaces it; right before the engine's own screen input or window tool (the engine sends `clear` first: `draw.screen_changes`, called by `screen.py` for every tool but screenshot, zoom, find and wait, and by `windows_tools.py` before focus, move, minimise, maximise, restore, close and launch; so it is gone before the keys of a `type` or `key` go out, also when that input is then refused); as a second line in the app, when a screen mark says an input is about to run or ran (`target` with a place, `acted` for anything but `wait`); on the emergency stop (`pointer_clear`, and `draw_clear` for a stop that began in the engine); on the lock (`main.js` calls `clearDrawing`); when the other agent's task starts; on Esc; when the HUD process ends. A look, a wait, a new step, a check and the end of the turn leave it: the user is still reading it. Not covered: a tool outside the screen hands and the window tools that changes the screen (a file or a link opened by another tool); the drawing then stays until its seconds are over, at most 15 s. Its seconds count from when the HUD process can show it: a drawing sent while that process is still starting waits for `ready` (at most 10 s, a first value; then it is dropped unseen, never shown late) and then gets its whole time. The brain's result says "sent", not "shown": the app does not report back.
- **HUD** (`overlay_marks.py` rules, `overlay_hud.py` class `Marks`): one click-through, capture-excluded window per shape and per label, so the agent's own screenshots never show it. A white (or, under white, dark) outline keeps the line visible on any background. An arrow with no `from` comes from the upper left, or from another corner when that would leave the screen; its tip stops 8 units short of a point, or at a control's edge. A label never sits on the place. While a drawing shows and no task runs, Esc is watched but not taken (the key still reaches the user's app): only the drawing goes (`draw_stop`). While a task runs, Esc stays the task's stop.
- **Bangla labels**: the HUD's imaging library has no shaping engine in this runtime (`raqm` is absent), so the HUD moves Bangla's front vowel signs to where they are seen (`bangla_seen_order`). Joined consonants are still drawn apart with their joining mark.
- **Setting**: Settings > Interface, "Drawing on the screen" (voice config `drawOnScreen`, payload `screen.draw`, `[screen] draw` in `ScreenLimits`). Turning it on applies from the next conversation (the engine gets the tool then). Turning it off stops drawing at once: the app reads the saved switch again for every engine drawing and takes down the one that is up, though the running conversation's brain keeps the tool until it ends and is still told "sent". No new IPC channel.
- **Screen content**: a control's name in the result is marked untrusted, and the tool is tainted as screen text (`taint.py`). Nothing read off the screen can make the tool do more than draw, and a drawing authorises nothing: every input after it goes through its own checks, taint gate and approvals. That is not the same as "cannot steer the drawing": the taint gate does not ask before `draw_on_screen` (as it does not for a click), so a page the brain read could still talk it into drawing a misleading label such as "Click Allow". Only the prompt rule (`config.py` `_DRAW_RULE`) stands against that. Open point for the owner: ask before a drawing with a label in a turn that read outside content.

All sizes, colours, the 6-shape cap, the 40-character cap and the times are first values. Not measured: none of them was tuned on a screen.

Tests (fakes only, no real window, mouse or keyboard): `jarvis-voice/tests/test_draw.py`, `jarvis-computer/tests/test_overlay_draw.py`, `tests/node/overlay-draw.test.js`, `src/renderer/features/settings/draw.test.tsx`.

Only a run by hand on a real desktop can show, and none was done:

1. Turn the switch on, start a new conversation, ask "which button exports this?" in an open app. Shapes appear on the right pixel at 100%, 150% and 200% scaling and on a second monitor.
2. The drawing is not in a screenshot the assistant takes while it is up.
3. It fades after its seconds; it goes at once before the assistant's next click, typing, key press and window change (focus, close, launch), on Esc (and the Esc still reaches the app), on Ctrl+Alt+Esc and on lock.
   Scroll the page between the assistant's look and its drawing: nothing is drawn and it looks again. The very first drawing after the app starts (the overlay process is cold) is shown for its whole time; write down how long it took to appear.
   Put a private browsing window beside the place: a shape or label that would reach it is not drawn. Turn the switch off in mid conversation: nothing more is drawn.
4. A click at a drawn shape goes through to the app under it.
5. A Bangla label is readable.
6. The brain uses the tool when it helps and not otherwise (the prompt rule is a first wording).
