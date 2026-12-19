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
| Computer sidecar | `node tools/run-py-tests.js computer` | 616 run, OK, 1 skipped | 34.7 s |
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
| Window and app tools (T-043) | New `jarvis_voice/windows_tools.py`: `list_windows`, `focus_window`, `minimise_window`, `maximise_window`, `restore_window`, `move_window`, `close_window` (confirm + on-screen approval, WM_CLOSE only), `launch_app` (Start menu shortcuts, Store apps, Program Files .exe; shells, script hosts, uninstallers, Downloads/Temp refused; asks in a turn tainted by anything but the screen). On the `computer` server, so the existing review, People rules, permission and taint apply | `[screen] window_tools`, default **on**, but only where screen control is on (`screen.aim`, off by default) | Tested with fakes |
| Live vision and OCR (T-044, T-045 first part) | New `jarvis_voice/vision/` (`frames.py`, `regions.py`, `ocr.py`, `tools.py`): `read_screen_text` (Windows OCR through the OS, Tesseract only if already installed; output marked UNTRUSTED; taints the turn as `taint.SCREEN_TEXT`, so screen typing and keys ask after it) and `wait_for_screen_change` (local change detection, adaptive pace, nothing written to disk, no picture leaves the engine) | `[screen] live_vision`, default off | Tested with fakes |
| One emergency stop (T-046) | New `electron/services/emergency-stop.js` (`stopAll(reason)`): Ctrl+Alt+Esc (held while the engine has screen hands; the sidecar now shares it), the HUD's Esc and Stop (before this wave it did not reach engine screen work), the floating window's Stop, and a stop started in the engine. Reaches the engine (`POST /beta/stop-all` → `stop_all.py`: hands latched until the user's next turn, live-vision watches ended, approval questions answered no, screen-holding tasks stopped, conversation work and work desks stopped), the sidecar and the app's open questions; one security-log entry; page event `emergency-stop:event` | none (only stops and refuses) | Tested with fakes |

Not built in wave 1: the target resolver that falls back from UI Automation to OCR text (T-045 second
part); the physical Esc hook during an action; a spoken stop that goes through `stopAll` (a spoken
stop still interrupts the brain and the hands as before, see "Wave 2"); target boxes on the overlay;
the renderer showing `emergency-stop:event` and the `check` events.

Test totals at the end of wave 1 are in `IMPLEMENTATION_STATUS.md` (Runs) and `TESTING_STRATEGY.md`.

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
   sidecar tasks while the stop holds.

## Open findings in the action checks (19 Dec 2026)

An independent check found these in `action_checks.py` and `screen.py`. Its repair step was stopped by a usage limit before it ran, so none is fixed yet. Until they are fixed, the two checks that can refuse a correct action (`fresh` and `effect`) are off by default: `[screen] strict_checks = false` in config.py. The focus, password and re-find checks stay on.

- **high**, `jarvis-voice/jarvis_voice/action_checks.py:498`: Jarvis's own windows are masked even when other windows cover them, so the checks go blind.
- **high**, `jarvis-voice/jarvis_voice/screen.py:919`: A dialog or tooltip still fading in at the target is treated as moving content and masked, so the click goes through.
- **high**, `jarvis-voice/jarvis_voice/screen.py:576`: From the 2nd action in a reply on, the basis is the screen after the hands' own action, so a click can land on a dialog the brain never saw.
- **medium**, `jarvis-voice/jarvis_voice/screen.py:883`: Refusals for staleness have no limit, so screen content that updates slowly keeps refusing correct actions.
- **medium**, `jarvis-voice/jarvis_voice/screen.py:985`: Small correct actions read as 'no visible change', and three in a row stop screen work.
- **medium**, `jarvis-voice/jarvis_voice/screen.py:944`: Type or key with no look this turn skips both checks, yet the focus check is recorded as passed (ok=True).
- **medium**, `jarvis-voice/jarvis_voice/screen.py:887`: The password refusal can be bypassed through the key tool.
