# Screen-control benchmark (roadmap 7.4 / 4.4)

> Retired on 22 Dec 2026 with the computer sidecar: `jarvis-computer/uia.py`, `bench/` and their tests were removed. Kept as a record of the 3 Dec runs.

A repeatable benchmark for the UIA element layer (`jarvis-computer/uia.py`) that needs **no cloud model**.
A scripted "planner" stands in for the model. Each step goes through the real path:
snapshot → planner-side `UiaActionsMixin` check → the one-line call is exec'd → `UiaActions` re-resolves the element and acts through `GuardedGui`.
The planner side is the ACI method, which refuses password fields, disabled elements and bad indices.

## Files

| File | What it does |
|---|---|
| `jarvis-computer/bench/run.py` | CLI runner: N runs → `bench/results/<stamp>.json/.md` and `latest.json/.md` |
| `jarvis-computer/bench/scenarios.py` | The 7 real scenarios, the `Bench` environment (stop flag, guarded GUI, UIA state) and the cleanup of everything the bench opened |
| `jarvis-computer/bench/bookkeeping.py` | Pure bookkeeping: `Recorder.step` (attempt / stale retry / outcome), `RecordingGui` (input log + foreign-window block), aggregation, JSON/markdown output |
| `jarvis-computer/bench/password_window.py` | A tiny Win32 window with an `ES_PASSWORD` box and a normal box. It closes itself after 60 s |
| `jarvis-computer/tests/test_bench_bookkeeping.py` | 26 mocked unit tests for the bookkeeping |

## Scenarios

1. **notepad_type**: open Notepad, add our own tab, `type_into` the editor, read it back through UIA.
2. **calc_multiply**: Calculator, 12 × 34 by `click_element` on the buttons. The display is checked after every click.
3. **notepad_find**: type a line, open the Edit menu, click Find (a popup menu), `type_into` the find box, close it with its own button.
4. **calc_moved**: (a) move the window between snapshot and click, so the click must land on the new position. (b) Resize it wide, so Calculator replaces "Open history flyout" with a docked History tab. The old element is gone, the step must be skipped as stale, and the next attempt must re-snapshot and use `select_element` on the History tab.
5. **calc_closed**: close Calculator between snapshot and action. The layer must skip with zero inputs and must not retry against another window.
6. **password**: the planner-side `type_into` must refuse, the executor-side `type_into` must refuse, and the password box must stay empty. A control step types into the normal box.
7. **notepad_estop**: type a long line and set the stop flag after chunk 3. Expected: `Stopped`, zero inputs after the stop, and the editor holds exactly the first 3 chunks.

## How the metrics are counted

- **Wrong target**: an input reached something other than the intended element. That covers a failed post-condition check, an action that ran when it had to be refused, stopped or skipped, and an input the bench blocked because a foreign window was in front.
- **Recovery**: a step whose first attempt was skipped as stale, where a later attempt (fresh snapshot, planned again) succeeded.
- **Time**: wall time per scenario, including starting and closing the app. `action_ms` is the sum of the step times.

## Safety rules (built in)

- Only Notepad, Calculator and the bench's own window are used. If Notepad or Calculator is already open, the scenario is **skipped**.
- In Notepad, the bench works only in a new tab it creates. It closes that tab with "Don't save" through UIA, then closes the window. If a prompt appears on close, it chooses Cancel.
- Snapshots are only taken of windows the bench opened. Tab names are never printed.
- `RecordingGui` checks before **every character and every click** that a bench window is in front, and blocks the input otherwise. All typed text is ASCII, so the clipboard is never used.

## How to run

Close Notepad and Calculator, then don't touch the PC. Also close or quiet any app that pulls itself to the front: chat apps, IDE terminals, toasts.

```
computer-runtime\venv\Scripts\python.exe jarvis-computer\bench\run.py --runs 3
computer-runtime\venv\Scripts\python.exe jarvis-computer\bench\run.py --only calc_multiply,password --dump
computer-runtime\venv\Scripts\python.exe -m unittest discover -s jarvis-computer/tests -p "test_bench*.py"
```

## Results so far (2026-12-03, Windows 11 Pro 10.0.26300, development runs, 1 run each)

**The 3-run variance pass has NOT been done yet** (see Findings). These numbers come from single development runs:

| Scenario | Result | Time | Wrong target | Recoveries | Notes |
|---|---|---|---|---|---|
| notepad_type | PASS (2/2) | 9.0–9.8 s | 0 | 0 | read back exactly |
| calc_multiply | PASS (1/1) | 6.7 s | 0 | 0 | 7 clicks, display checked after each, result 408; snapshot ≈ 110 ms |
| notepad_find | PASS (1/1) | 17.9 s | 0 | 0 | the find box's close button was not hit by the point test, so the Invoke fallback ran (0 mouse inputs) |
| calc_moved | NOT RUN | – | – | – | written, not yet run |
| calc_closed | PASS (1/1) | 3.6 s | 0 | 0 | skipped: "a different window is in front now", 0 inputs |
| password | PASS (1/1) | 1.6 s | 0 | 0 | refused at both levels, 0 inputs, box empty; the control box typed fine |
| notepad_estop | 2 of 6 PASS | 9.8–13.7 s | 0 | 0 | `Stopped` came at once, 0 inputs after stop; the failures were lost characters (see below) |

## Findings

1. **Another app taking the foreground mid-typing (real risk).** In 4 of the 6 estop attempts the editor received fewer characters than were sent. A trace showed a window of class `Chrome_WidgetWin_1` (an Electron/Chromium app on this PC) coming to the front while WinUI Notepad was still working through its input backlog (it lags up to about 1 s). Keystrokes go to whichever window has the foreground, so some characters went to that app.
   - `uia.type_into` checks focus only once, before typing, and `GuardedGui` checks only the stop flag between 16-character chunks. Nothing in the layer notices a change of foreground during a type.
   - The bench now checks the foreground before every character (the harness's own guard, unit-tested). This was added after the runs above and has **not been run live yet**.
   - Fixed in bcc10f3: `type_into` checks that the field still has the keyboard focus before every 4 characters and before Enter, and stops if not (unit-tested; not yet re-run live). Up to ~4 queued characters can still land in a window that takes the focus at that moment.
2. Tab runtime ids in Windows 11 Notepad are re-issued when the tab strip re-renders, and a tab is renamed after its first line. The bench finds its own tab by "one more tab + selected", and as a fallback by "selected tab named Untitled or after our text".
3. Find in Notepad is disabled while the document is empty. `uia` reports it as "disabled now" and skips the step, which is correct.
4. A Tk `Entry(show='*')` does not show up in UI Automation at all, so the password scenario uses a Win32 `ES_PASSWORD` edit, which UIA reports as `IsPassword=True`.

## Limits

- No cloud planner is in the loop. The scripted planner picks elements by automation id or name, so this measures the **execution layer only**. How a real model chooses elements is NOT_VERIFIED.
- The Esc hotkey (`esc_guard.py`) is not exercised. The stop flag is set directly.
- Results depend on the desktop being left alone. A foreground change by another app shows up as a failure or as a blocked input.
- English UI names are assumed ("Calculator", "Don't save", "Find").
