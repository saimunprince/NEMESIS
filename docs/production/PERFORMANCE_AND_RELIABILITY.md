# Performance and reliability (production readiness, mission 7)

Written 26 Dec 2026 on a worktree of `production-readiness-final` (started at `7ea39b6`). Windows 11 Pro, 16 logical
processors, Electron 45.6.0, development build (`dist/next` built with `npx vite build --config src/renderer/vite.config.mts`).

Rules followed: test profile only (`AXE_PROFILE=jarvis-smoke`), never the real profile or the packaged `Jarvis.exe`, no
key printed or copied, no camera, no microphone (the wake word is off in the test profile and the voice runtime is not
installed in this worktree, so no engine or listener ran). Only processes started by these runs were stopped, by id.

**Load warning.** Other agents were running on the same PC the whole time. The whole-PC CPU load just before each idle
sample was **82 % to 100 %** (`Win32_Processor.LoadPercentage`). Times and CPU numbers below are therefore pessimistic
and noisy; memory and handle counts are not affected by the load.

**Bottom line.** Start to window is under 1 s and to the ready home under 3 s on a warm cache (10 s / 14 s on the first,
cold start under 100 % load). Memory is flat over 6 minutes (no growth in handles, private bytes, JS heap or DOM).
Every child process exits with the app; no orphans in any run, including after a renderer crash and three GPU-process
crashes. A quit takes about 0.3 to 0.6 s. Idle CPU is dominated by the orb (always moving, owner rule): the window and
GPU processes use about half a thread to one thread each. One harness bug was fixed (smoke screenshots, see section 6);
one logging aid was added (slow quit steps are named).

---

## 1. How to repeat

All from the repository root, in PowerShell:

```powershell
npx vite build --config src/renderer/vite.config.mts
powershell -ExecutionPolicy Bypass -File tools/perf/win-startup-idle.ps1 -Out $env:TEMP\jarvis-perf
```

`tools/perf/win-startup-idle.ps1` (added in this mission) starts
`AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_SKIP_SIGNIN=1 AXE_SMOKE_MS=100000 electron .`,
walks the process tree under the Electron main process with `Get-CimInstance Win32_Process` (by `ParentProcessId`),
times the first window (`Get-Process ... MainWindowHandle`) and the `[Main] First paint` log line, samples
`TotalProcessorTime`, `WorkingSet64`, `PrivateMemorySize64` and `HandleCount` per process over 10 s at 60 s, waits for
the harness to quit, and lists any child still alive 3 s after the main process ended.

The longer runs used the smoke harness's own step file (`AXE_SMOKE_STEPS`, see `electron/main.js`): a `metrics: true`
step (Electron `app.getAppMetrics()`) and a page script reading `performance.memory`, the DOM size and the
`requestAnimationFrame` rate, every 60 s for 6 minutes, while a PowerShell loop recorded handles, threads, private MB
and CPU seconds per process every 30 s.

## 2. Start-up

| Run | Whole-PC load | To first window | To ready (`[Main] First paint`) | Note |
|---|---|---|---|---|
| 1 | 99-100 % | 10.4 s | 13.7 s | first start after a new UI build: Chromium cache cleared, cold disk |
| 2 | 82-87 % | 0.97 s | 2.65 s | warm |
| 3 | 88-94 % | 0.82 s | 2.57 s | warm |

Times are from process spawn (`Start-Process electron.exe`), polled every 100 ms. "First paint" is logged 1.5 s after
the page's `did-finish-load` (`afterFirstPaint`), so the home is visible a little earlier than the second column.
The 22 Dec QA measured 3.1 s to the home on a warm, lightly loaded PC (`docs/qa/TEST_EVIDENCE/perf-stability-2026-12-22.md`);
the numbers agree.

## 3. Idle after 60 s (home screen, nothing pressed)

CPU is a share of **one** logical processor (100 % = one full thread) over a 10 s sample.

| Process | Run 2 CPU | Run 3 CPU | Working set | Private | Handles |
|---|---|---|---|---|---|
| Main (`electron.exe`) | 1.4 % | 1.6 % | 136 MB | 90 MB | ~1,100 |
| Window (renderer) | 50 % | 96 % | 135 MB | 70-72 MB | ~394 |
| GPU process | 42 % | 83 % | 162 MB | 220 MB | ~695 |
| Push-to-talk key helper (`powershell.exe` + `conhost.exe`) | 0 % | 0 % | 77 MB | 58 MB | ~590 |
| **Total** | **94 %** | **180 %** | **511 MB** | **440 MB** | |

- Network and audio services run inside the main process on a normal start (`[Main] network service: in the main
  process; audio service: in the main process`), so there are only these four processes. After an unclean exit or
  two recent helper crashes they run as separate utility processes (about +58 MB and +96 MB working set; seen in the
  long run, section 4, which followed the GPU-crash tests). That is the designed fallback (`electron/main.js`, "Lower
  memory"; `lastRunUnclean` in `services/crash-records.js`).
- No engine Python ran: the voice engine starts only for a conversation or typing (and the runtime is not installed in
  this worktree), the wake word is off in the test profile. The engine's own idle cost is not measured here.
- **The orb is the idle cost.** The page draws at the display rate (76 frames a second measured with
  `requestAnimationFrame`) on two canvases. The 22 Dec QA measured the same split (window and GPU about 1.5-3.5 % of
  all 16 threads each, i.e. 25-55 % of one thread). The orb is always moving by owner rule, so this was left as it is.
  The spread between run 2 and run 3 follows the PC load (the GPU was shared with other agents' windows).

## 4. Six-minute run: growth of timers, listeners and memory

One run, 6 min 10 s, home screen, nothing pressed. Samples every 30 s (process counters) and every 60 s (page).

| Measure | First sample (0:24) | Last sample (6:00) | Verdict |
|---|---|---|---|
| Main: handles / threads / private | 1,107 / 49 / 105 MB | 1,099 / 45 / 86 MB | flat |
| Window: handles / threads / private | 361 / 21 / 73 MB | 394 / 30 / 70 MB | flat after the first minute |
| GPU: handles / threads / private | 697 / 35 / 229 MB | 695 / 35 / 233 MB | flat |
| Page JS heap used | 24 MB (0:17) | 17 MB (5:52) | flat (falls after start-up) |
| DOM elements | 543 | 543 | unchanged |
| Canvases | 2 | 2 | unchanged |
| Orb frames a second | 76 | 76 | steady |

Window and GPU CPU over the whole run: about 16-17 CPU-seconds each per 30 s, i.e. 55 % of one thread each, steady.
One short-lived `powershell.exe` appeared once at 4:04 and was gone by the next sample (a periodic system read).

Static check of the main process timers: 29 `setInterval` calls in `electron/`. Each is either stopped in its
service's `stop()`/`shutdown()` (listed in `shutdownServices`) or `unref()`ed and created once (`afterFirstPaint` runs
once per launch, from `webContents.once('did-finish-load')`). No growing timer or listener was found, so nothing
needed fixing.

## 5. Child processes and orphans

| Case | Children seen | Alive 3 s after the main process ended |
|---|---|---|
| Normal quit, runs 1-3 | 4 (GPU, window, PTT helper + its console) | 0 |
| Renderer killed (`Stop-Process` on the `--type=renderer` child), then quit | 4 | 0 |
| GPU process killed three times, 2.5 s apart, then quit | GPU restarted each time | 0 |

Why none are left: the push-to-talk helper gets `-ParentPid` and ends itself when the app goes
(`electron/services/push-to-talk.js`); the wake-word listener and the voice engine get `--parent-pid` the same way;
Chromium's own children follow the main process. Restart loops are capped: wake word (`WAKE_MAX_TRIES`, then "gave
up"), push-to-talk helper (`TIMING.retries`, then error), desktop presence native helper (`MAX_RESTARTS`), Awareness
(`RESTART.max`), memory embeddings (exponential back-off 30 s to 30 min), routines (circuit breaker), boards (1/2/5/10/30 s).

## 6. Shutdown time

| Run | `[Shutdown] Started` | Services closed | Main process gone |
|---|---|---|---|
| 2 | 05:24:45.578 | 16 ms | ~0.32 s after start of shutdown |
| 3 | 05:49:17.648 | 11 ms | ~0.6 s after start of shutdown |

Every service step is capped at 2.5 s. **Changed:** `shutdownServices` now logs any step slower than 300 ms by name,
a step that hit the 2.5 s cap, and the total (`[Shutdown] services closed in N ms`), and it clears its cap timers.
Before, a slow quit could not be traced to a service from the log. (An early reading of 9.9 s in run 1 was the
measuring script itself polling CIM under 100 % load; the log time stamps show the quit took well under a second.)

## 7. SQLite integrity

| Store | Check | On failure |
|---|---|---|
| Memory (`electron/services/memory/db.js`, `service.js`) | `PRAGMA quick_check` when opened and in the upkeep (`consolidate.js`) | the damaged file and its `-wal`/`-shm` are moved aside (never deleted) and the newest backup that passes `quick_check` is put in its place (`recoverDamagedDb`); backups are verified read-only |
| Workspaces (`electron/services/workspaces/store.js`) | `quick_check` when opened | opens anyway, reported as `quick_check_failed`, a copy is made before the next upgrade (`workspaces/recovery.js`) |
| Self, embeddings | live in the memory database | covered by the memory check |
| People (`electron/services/identity/store.js`) | **none** | see open items |

Before a schema upgrade the memory database is copied (`copyBeforeUpgrade`), and on quit it is checkpointed
(`wal_checkpoint(TRUNCATE)`).

## 8. Crash recovery path (checked by hand in these runs)

- **Window crash.** `render-process-gone` logs `[Main] Renderer gone: crashed`, records `{kind: 'window'}` in
  `logs/crashes.json`, and shows Reload / Quit. Seen in the renderer-kill run; the app still quit cleanly with no orphan.
- **GPU crash.** Recorded as `{kind: 'helper', reason: 'crashed'}` (`child-process-gone`); Chromium starts a new GPU
  process and the page kept drawing. Seen three times in one run.
- **Unclean exit or recent crashes.** The next start finds the marker (`crashRecords.begin()`) or two recent crash
  records, and network/audio services run as separate processes for that start (seen in section 4).
- **Crash loop.** Three crashes in five minutes start the app in safe mode (optional services stay off). Not active
  in smoke runs by design (`safeMode = !SMOKE && crashRecords.loop()`), so not exercised here; covered by unit tests
  (`tests/node/doctor.test.js`, "crash records" and "crash loop").
- **New version.** `update-guard` copies the data before any service opens it and confirms the version after two
  crash-free minutes.

## 9. Fixes made in this mission

| Commit | What |
|---|---|
| `bed4945` | Smoke screenshots try again when the compositor drops the copy (`UnknownVizError`), see `docs/production/UI_UX_FINAL.md` section 1; the quit names slow steps (section 6). Test: `tests/node/smoke-capture.test.js` (7 tests). |
| `119d4b8` (+ id fix-up) | `tools/perf/win-startup-idle.ps1` and this report. |

## 10. Open items

1. **Idle CPU of the orb**: about 0.5-1 thread each for the window and GPU processes while the home is shown. Owner
   rule keeps the orb moving; a lower frame rate for the orb when the window is not focused would cut it without
   stopping it, but that changes how it looks and is the owner's call.
2. **People store has no integrity check** (`identity/store.js`). The feature is off by default. Suggest the same
   `quick_check` on open and a clear message, as the workspaces store does.
3. **Smoke runs write to the real Documents folder.** `ensureJarvisDirectories` creates `Documents\Jarvis Data` even
   with `AXE_PROFILE=jarvis-smoke`. Harmless (empty folders), but a test run should not touch the user's documents.
4. The voice engine's own idle CPU and memory, and its exit on quit with a real engine running, need a run on a PC
   with the voice runtime installed (`pnpm engines:setup`), outside this worktree.

## 11. Checks after rebasing on `production-readiness-final` (`7b1ba62`)

`node --test "tests/node/*.test.js"`: 4,328 tests, 0 failed. `npx vitest run --config src/renderer/vite.config.mts`:
211 files, 2,274 tests passed (snapshot file restored afterwards). `npx tsc -p src/renderer/tsconfig.json`: clean.
`node tools/check-ipc.js`: 439 handled, 0 owed.

---

## Round 3 update, 30 December 2026

Measured on the Windows 11 dev PC (16 logical processors) in the development build, test profiles
only, while three other work lanes were using the PC. The app was started with a script that polls
the log and the debugging port every 25 ms; processes were summed over the app's whole tree.

| Measure | Result | How |
|---|---|---|
| Start, warm (two runs) | window shown at 0.59 s and 0.60 s; home ready at 1.20 s and 1.22 s | time since process start |
| Start, fresh profile | window 0.49 s; home ready 1.73 s | same |
| Start, fresh profile with the cockpit | window 0.69 s; home ready 1.58 s | same |
| Start, cold, right after a rebuild, PC under load | window 6.8 s; home ready 8.4 s | one run; not a quiet-PC figure |
| Idle after 60 s (30 s window) | 15 processes; 28.8 % of one core (1.8 % of the PC): GPU process 12.7 %, page 12.6 %, Python 3 %; 1150 MB working set | CPU-time deltas per process |
| Shutdown | 0.2 to 1.1 s (3 to 15 processes); services closed in 485 ms by the app's own log line | window close until every process of the tree is gone |
| Processes left after quit | none, in every run | process list by tree |

Reading these honestly:

- Warm start and shutdown are good. The cold figure was taken under load and should be repeated on a
  quiet PC before it is quoted.
- Idle is not free: about a quarter of one core and about 1.1 GB, mostly the moving orb (the owner's
  rule: the orb never pauses) and the wake-word listener and engine that this profile keeps running.
  The 26 December figure (511 MB, four processes) was a profile without the engine and listener.
  This is a known cost, not a regression measured like for like.
- Not measured this round: a long session (hours), memory growth over time, a turn's latency against
  a cloud brain, database size effects, recovery after a power cut.

Reliability changes of this round (each with a test that failed first):

- Emergency stop ends a hung engine's process tree instead of giving up (R3-SEC-4).
- A tool step that never got a result closes as failed, and an engine that dies mid-reply leaves the
  reply marked stopped with a problem card, instead of a half reply that looks complete (R3-AI-3).
- An ordinary Stop declines the stopped turn's pending question (R3-AI-4); a stop that never reached
  the engine is said in the conversation (R3-AI-5).
- A cut-off reply stays marked after a restart (R3-AI-9).
- The wake listener no longer waits on a dead, uncollected parent (R3-CI-3).
- A new memory no longer shows the history of an erased one that had the same number (R3-UI-1).

Persistence across a real restart was checked from the UI this round: chats (new, renamed, deleted),
notes, to-dos, memory, 22 settings sections' toggles, language, approvals mode, brain choice and the
interface choice all came back as left.
