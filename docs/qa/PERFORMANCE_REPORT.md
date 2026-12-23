# Performance and stability report (final QA, phases 7-8)

Date: 22 December 2026. Worktree `NEMESIS-qa`, branch `final-qa`, commit `123d69d`. No code was changed for
this report. Raw numbers, commands and outputs: [TEST_EVIDENCE/perf-stability-2026-12-22.md](TEST_EVIDENCE/perf-stability-2026-12-22.md).
Earlier measurements: [../PERFORMANCE_BASELINE.md](../PERFORMANCE_BASELINE.md).

Every result is labelled **PASS**, **FAIL**, **BLOCKED**, **SIMULATED** or **N/A**. "Not measured" means exactly that.

## 1. Short version

- **Start-up:** on a quiet PC the window showed its first content 2.5 s after launch and the home screen was ready by
  3.1 s. With the PC busy (other work at 33-99 %) the home was ready after 5.1 to 11.3 s. One quiet run only.
- **Memory at rest:** 375-570 MB working set with the window on screen, 424-548 MB with it covered. The 350 MB goal is
  **not met** (as in the baseline).
- **CPU at rest:** with the orb on screen the app uses about half a CPU thread to one full thread (2.4-6.8 % of the whole
  16-thread PC). Covered: at most 1.4 % of the PC. The 2 % goal is **not met while the orb is visible**, by the owner's
  rule that the orb always moves.
- **Page code:** the main script is 3.1 MB (852 kB compressed), up from 2.5 MB on 15 December.
- **No leak seen** in 40-second runs (heap and page size flat); the baseline's 10-minute runs also showed none. Hours-long
  runs were not measured.
- **Recovery:** engine crash, app crash, chat file damage, People store failure and key saves on a full disk all have
  working code and passing tests. Four real gaps were found; the worst is that the user's own "never run" list can be
  silently emptied by a crash or a full disk during a save (finding PS-01, high).

## 2. Test PC and limits

| | |
|---|---|
| CPU / RAM | AMD Ryzen 7 5700G, 8 cores / 16 threads, 15 GB |
| OS | Windows 11 Pro 10.0.26300 (the only OS measured) |
| App | run from the source tree with `npx electron .` (Electron 45.6.0), not the installer; own UI (`dist/next`) |
| Profile | `jarvis-qa-perf`, a new empty test profile (no keys, no brain set up, no voice engine, no screen helper) |
| Load | the PC was shared with other QA streams; whole-PC CPU before the runs read 99 %, 13 %, 33 % and 99 % |

Limits that apply to every number here:

- Four app runs of 40 s each. Ranges, not averages; no spread can be claimed from so few runs.
- The window was sometimes covered by other windows (the page reported "hidden"). Such samples are reported apart.
- Times count from the moment the command started, so they include `npx` locating Electron (not measured on its own).
- Not measured at all: a cold start after a reboot, the voice engine's and screen helper's memory (they never start in an
  empty profile), the first spoken answer, the time a model takes, runs longer than 40 s, Linux and macOS.

## 3. Measurements

### 3.1 Start-up (launch to first window and home screen)

Method: `AXE_SMOKE=1 AXE_PROFILE=jarvis-qa-perf AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_MS=40000 npx electron .`, plus a
read-only steps file that asks the page for its own timestamps every 200 ms. The window is shown by Electron's
`ready-to-show`, which is not logged, so "page ready to draw" (DOM content loaded) stands in for "first window".

| Run | PC load | Main process log starts | Page load starts | Page ready to draw | First content painted | Home screen ready (at most) | Window |
|---|---|---|---|---|---|---|---|
| 1, first launch of a new profile | 99 % | 1.79 s | 2.93 s (reloaded at 3.32 s) | 3.53 s | not recorded (window covered) | 5.14 s | covered |
| 2, repeat | 13 % | 1.36 s | 1.87 s | 2.19 s | **2.50 s** | **3.09 s** | on screen |
| 3, repeat | 33 % | 2.97 s | 3.65 s | 4.15 s | not recorded | 5.45 s | on screen at ready |
| 4, repeat | 99 % | 6.48 s | 7.40 s | 8.02 s | not recorded | 11.33 s | covered |

Verdict against the 3 s warm-start goal: **PASS for first paint, borderline for the home screen** in the one run on a
quiet PC (2.50 s / 3.09 s, the latter an upper bound with 200 ms steps and `npx` included). **FAIL** in the three runs on a
busy PC. The 19 December baseline (same PC, `measure.js`) had a median of 2.0 s for "home ready" over four repeats; today's
runs are not comparable because of the load. First paint is missing in three runs because a page that is not visible
when it first draws records no paint time.

### 3.2 Memory and CPU at rest (home screen, nothing pressed, 12-40 s after launch)

Electron's `app.getAppMetrics()` every 5 s from 10 s after the page load. Memory: working set / private bytes, MB.
CPU: Electron's figure is a share of all 16 threads; "of one thread" is that figure x16.

| Window state (runs) | Main | GPU process | Window (renderer) | Total working set | Total private |
|---|---|---|---|---|---|
| on screen (run 2, run 3 first 4 samples; 10 samples) | 134-182 / 92-108 | 117-258 / 193-256 | 124-138 / 72-84 | 375-570 | 360-436 |
| covered (run 1, run 4, run 3 last 2 samples; 14 samples) | 158-188 / 88-107 | 129-243 / 61-208 | 125-148 / 53-81 | 424-548 | 207-380 |

| Window state | Main CPU | GPU process CPU | Window CPU | Whole app |
|---|---|---|---|---|
| on screen | 0.1-0.5 % of the PC (2-8 % of one thread) | 1.3-3.0 % (21-48 % of one thread) | 1.0-3.4 % (16-54 % of one thread) | 2.4-6.8 % of the PC (38-109 % of one thread) |
| covered | 0-0.7 % (0-11 % of one thread) | 0-0.3 % | 0-0.5 % | 0-1.4 % of the PC (the 1.4 is the first sample of run 4, just after start-up; the others are at most 0.9) |

Main process JavaScript heap: 17-21 MB used in every sample. Page heap 11-24 MB, page element count 324-331 and flat.

Verdicts: memory goal 350 MB **FAIL** (375-570 MB on screen). CPU goal 2 % **FAIL while the orb is on screen** (owner's
choice, see the baseline of 13 December), **PASS when covered** (at most 1.4 % of the PC). Run 3's GPU process was about
120 MB larger than run 2's with the same window size; the cause was not looked into (the baseline saw the same
run-to-run spread). Only the three Electron processes ran: no voice engine, wake word or screen helper.

### 3.3 Page code size (`dist/next`)

`npx vite build --config src/renderer/vite.config.mts` gave the same files as the `dist/next` already there.

| File | Size | Compressed (gzip) | Loaded |
|---|---|---|---|
| `index-*.js` (main script) | 3,135 kB | 852 kB | at start |
| `index-*.css` | 244 kB | 45 kB | at start |
| `orbFactory-*.js` | 67 kB | 20 kB | at start (fetched right after the main script) |
| `GeoMapPanel-*.js` + `.css` + map worker | 1,037 + 73 + 507 kB | 278 + 11 kB | only when the map opens |
| `vision_bundle-*.js` | 135 kB | 40 kB | only with gestures / face |
| whole `dist/next` | 5,141 kB | | |

Other `dist` folders (models and media, loaded only by their features): facelock 54 MB, mediapipe 18 MB, onboarding
12 MB, tour 3.3 MB. Vite warns that two chunks are over 900 kB. The main script was 2,512 kB on 15 December (baseline),
so it grew by about 25 % in a week. Start-up time is mostly spent before and around this script (baseline, 8 Dec).

### 3.4 Existing performance tools

| Tool | Result |
|---|---|
| `tools/perf/screen-loop.js --runs 7 --no-real` | **PASS** (ran, 107 s). Generated 1920x1080 desktop: "click, then the picture" 653 ms as shipped, 359 ms with `quick_settle`; 92 % of the shipped figure is the fixed 600 ms wait, as the baseline of 20 Dec found. The real screen was not read (`--no-real`). |
| `tools/perf/measure.js` | **BLOCKED**: the profile is fixed to `jarvis-smoke` (`tools/perf/measure.js:56`), which this QA pass may not use. Its own measurements are in the baseline (19 Dec). See finding PS-09. |
| `docs/PERFORMANCE_BASELINE.md` | Read. Today's numbers agree with it within its stated spread (idle memory 440-500 MB, orb cost, screen step). |

## 4. Failure and recovery

Read from the code; tests run on 22 Dec (all **PASS**: 140 Node tests in 12 files, 72 engine tests in 4 groups; see the
evidence file). "Live" means the failure was really caused on this PC.

| Failure | What the app does (where) | Tests | Live |
|---|---|---|---|
| Voice engine crashes | Restarted after 1, 2, 4 ... 30 s; gives up after 5 crashes in 2 minutes and says so in Status, Problems; 5 quiet minutes reset the count (`electron/services/supervisor.js`, `voice-beta-manager.js` `_engineDied`) | **PASS** `supervisor.test.js` (22), `voice-beta-self-heal.test.js` (3) | BLOCKED (the engine does not start in an empty profile) |
| Screen helper (computer sidecar) crashes | Own backoff plus the same supervisor; a task waiting for it ends with "could not start" (`computer-manager.js` `_scheduleRestart`, lines 518-560) | supervisor only; **no test of this manager's restart path** (PS-07) | BLOCKED |
| Window process crashes | Recorded, then a Reload / Quit dialog (`electron/main.js:557-565`) | crash records **PASS** (`doctor.test.js`); the dialog is not tested | not run |
| App killed or crashes | A "running" marker left behind is found at the next start; 3 crashes in 5 minutes start safe mode; helpers stay separate after an unclean exit (`crash-records.js`, `main.js:2464-2468`) | **PASS** (`doctor.test.js` crash-record tests) | not run |
| Network lost | Engine: a brain that cannot be reached is detected quickly and, when more than one brain is set up and nothing was said or done yet, the next one is tried (`agent.py` `_fall_back`, line 1483); a turn with no sign of life for 120 s ends with a plain message (`agent.py` `STALL_SECS`, `_fall_back`). Main process: cloud calls for billing and remote config have time limits; usage events are dropped when offline | **PASS** `test_unreachable_brain` (22), `test_turn_watch` (9), `test_cov2_agent_recover` (12) | not run (unplugging the shared PC was not allowed) |
| A model that times out | Same 120 s watchdog; 90 s watchdog for a brain that never gave any output (`agent.py:274, 299`). The clock pauses while a tool runs, so a tool that hangs is left to the tool's own limits (not checked here) | **PASS** as above | SIMULATED only (by the tests) |
| Disk full | Key saves report `write_failed` and keep the old file (**PASS** `key-store-durable.test.js`); chat file is written to a temp file and renamed, so the old file stays; main log quietly skips lines; Problems explains "The disk is full" (`problems.js:73`). **Several small settings files are written in place and are lost, not kept** (PS-01, PS-05) | partly | BLOCKED (filling the shared disk was not allowed) |
| Memory database damaged | Health check fails: memory switches off, an error goes to the log, other features keep working; daily/weekly/monthly backups exist (`memory/service.js:153-162`, `memory/db.js`). A file that is not a database at all ends as "could not start" (probe: "file is not a database"). No way in the app to restore a backup, the page shows only a general message, and the broken file stays locked by the app (PS-03, PS-04) | **no test of a damaged file** | probe on a temp copy only |
| People store damaged | When People was on, a store that cannot be opened is a "fault", not "People off": only talking is allowed and the last stage (log or enforce) is kept (`identity/service.js:297-330`) | **PASS** `identity-evidence.test.js` CORE-07 (driver removed; a garbage file goes the same way in the code but is not tested) | not run |
| App killed during a save | Most stores write a temp file and rename it (35 files in `electron/services`, and `main.js`), so a save is all or nothing. Chats: a damaged file is set aside and the temp file is tried (**PASS** `chat-store.test.js`). Long tasks left running are marked "interrupted" and wait for the user (`jarvis_voice/tasks/store.py`). About 20 files are still written in place: the ones that matter are the "never run" list (PS-01) and the assistant's name, window position, push-to-talk choice and browser site answers (PS-05) | partly | probe on a temp copy (PS-01) |

## 5. Growth over time

| Store | Limit | Verdict |
|---|---|---|
| Main log `axe-main.log` | 3 MB, one old copy | bounded |
| Engine log `voice-beta.log` | 5 MB, 3 old copies (`server.py:79`) | bounded |
| Security log | 2 MB, 3 old copies | bounded |
| Awareness log | 1 MB, one old copy | bounded |
| Problems list / crash records | 1,000 / 20 entries | bounded |
| Browser history | 5,000 rows | bounded |
| Self-awareness tables, tool stats | pruned by age (tool stats 90 days) | bounded |
| Memory backups | daily, weekly, monthly copies pruned; copies made before a schema upgrade are never pruned (one per upgrade) | bounded in practice |
| **Chat file `chats.json`** | newest 500 chats / 5 MB; older ones appended to `chats-archive.jsonl`; one debounced write per burst of turns (fixed 23 Dec 2026) | bounded; the archive grows (PS-02) |
| Memory tables `access_log`, `memory_events` | no limit; one row per memory used by voice, one per change | grows slowly (PS-08) |
| Task folders (`Documents/Jarvis Data/tasks`) | kept for ever | grows with use (PS-08) |
| Usage log (`Documents/Jarvis Data`, one file per month) | files kept for ever; a reader caps one month at 32 MB | grows slowly |

Chat save cost on this PC (scratch benchmark on synthetic files, Node not Electron, so **SIMULATED**): 39 ms for a
0.5 MB file, 90 ms for 2.4 MB, 259 ms for 9.6 MB, per saved turn, on the main process. The store's own comment says the
file reaches "MBs after a few weeks" (`chat-store.js:5`).

## 6. Findings

| ID | Severity | Finding | Evidence | Owner decision |
|---|---|---|---|---|
| PS-01 | **high** | The user's "never run" list (`blocked-commands.json`, part of the deny list) is written in place. A crash or full disk during a save leaves an empty or cut file; it is then read as "no phrases", so the block is gone with no notice, and the engine reads the same file at the next session. On a failed save the page is told "not saved", but the old list is already gone. | `electron/services/user-blocked.js:52-66`; `voice-beta/config.js:507`; probe A: after cutting the file `get()` gave `[]` and `blockedBy("format c: now")` gave `""` | no |
| PS-02 | medium | **Fixed 23 Dec 2026:** one chat per turn (`chats:upsert`), debounced atomic writes, newest 500 chats / 5 MB in the file, older ones appended to `chats-archive.jsonl` (`chat-store.js`, `chat-store.test.js`). Was: chat history has no limit in the own UI, and every saved turn reads, copies and rewrites the whole file on the main process. Cost grows with the file (39 / 90 / 259 ms at 0.5 / 2.4 / 9.6 MB, simulated). | `src/renderer/services/chatPersist.ts:40-58` (never drops a chat), `electron/services/chat-store.js:5`, evidence section 6 | yes: how much chat history to keep |
| PS-03 | medium | **Fixed 23 Dec 2026:** the damaged file is moved aside, the newest good backup restored (else an empty start), and the page shows a notice (`memory/db.js` `recoverDamagedDb`, `MemoryRecoveryBanner.tsx`, `memory-db-recovery.test.js`). Was: a damaged memory database: memory switches off safely, but the page shows only a general message (no text for `corrupt` or `open_failed`) and there is no way to restore one of the kept backups from the app. | `electron/services/memory/service.js:153-162`; `src/renderer/features/memory/logic.ts` `reasonText` has no case for them; `meeting.ts:112` lists them | yes, for an in-app restore; the message is not |
| PS-04 | medium | When the memory file cannot be opened, the database handle is not closed, so on Windows the broken file stays locked until the app quits (the user cannot put a backup in its place while it runs). The same happens if an upgrade step fails. | `electron/services/memory/db.js:100-132` (no close when `pragma` or `migrate` throws); probe B: `EPERM` deleting the folder until the process ended | no |
| PS-05 | low | Other small settings are written in place: assistant name, remote-config cache, window position, push-to-talk choice, browser site answers, web-safety switches. After a crash during a save they fall back to defaults. All defaults found are safe (web safety on, sites asked again), so this is lost settings, not lost protection. | `assistant-name.js:57`, `app-config.js:68`, `window-state.js:106`, `push-to-talk.js:298`, `browser/settings.js:75`, `web-safety.js:302` | no |
| PS-06 | medium | **Partly addressed 23 Dec 2026:** nine full pages are loaded on first open (start-up script 3,203.67 kB to 2,987.74 kB, measured with `vite build`; memory at rest not measured again). Memory goal (350 MB) not met: 375-570 MB with the window on screen. The GPU process and main already use about 300 MB between them. | section 3.2; baseline 15 and 19 Dec | yes: accept a new goal or fund a deeper change |
| PS-07 | low | The screen helper's own restart path (backoff, "failed to start N times", ending a waiting task) has no test; only the shared supervisor is tested. | `electron/services/computer-manager.js:518-560`; no test file names `computer-manager` restart | no |
| PS-08 | low | Slow, unbounded growth: memory `access_log` and `memory_events` rows, task folders, monthly usage files, pre-upgrade memory copies. Small per day; years of use not estimated. | table in section 5; `memory/store.js:194, 1023`; `jarvis_voice/tasks/store.py` (no delete of old tasks) | yes: retention for tasks and history |
| PS-09 | low | `tools/perf/measure.js` can only use the shared `jarvis-smoke` profile, so it cannot be run where that profile is off limits (as in this QA pass). | `tools/perf/measure.js:56` | no |
| PS-10 | low | The main script grew from 2,512 kB (15 Dec) to 3,135 kB and is loaded before the home shows. | section 3.3 | no |
| PS-11 | low | Usage events are sent with no time limit; on a network that hangs (not one that is down) each request waits for the system's own timeout. Fire and forget, so nothing waits for it. | `electron/services/events.js:22` | no |

## 7. What was not done, and why

| Item | Label | Reason |
|---|---|---|
| Voice engine and screen helper memory and CPU | BLOCKED | they do not start in an empty profile; setting up a brain needs a key, and keys were not to be touched |
| Killing the engine or helper while running | BLOCKED | same; covered by unit tests only |
| Real network loss, real full disk | BLOCKED | the PC is shared |
| Camera, microphone, first spoken answer | BLOCKED | not allowed in QA |
| Long idle (more than 40 s) | not measured | runs were kept to the given 40 s; the baseline's 10-minute runs found no growth |
| Linux, macOS, cold start after reboot | not measured | no run on them |
