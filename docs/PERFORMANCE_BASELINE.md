# Performance Baseline

Measured numbers only. A row that was not measured says so. Re-measure before and after any change made for speed or memory, on the same PC, and add a dated row instead of replacing the old one.

## Test PC

| | |
|---|---|
| CPU | AMD Ryzen 7 5700G (8 cores, 16 threads) |
| RAM | 15 GB |
| OS | Windows 11 Pro 10.0.26300 |
| App | commit `f1226bc` plus the wake word and test changes of 8 Dec 2026; Electron 45.6.0; run from the source tree (`electron .`), not the installer |
| UI | classic (the default) |
| Models | none loaded: voice engine, computer sidecar and wake word were not started |

## Method

`AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_MS=45000`, one run. Memory and CPU: the sum over every `electron.exe` of that run (`Win32_Process`, matched by command line), sampled at 20, 30 and 38 seconds after launch; CPU is the process time used during a 2 second window, as a share of all 16 threads. Start-up times: timestamps in `%APPDATA%\jarvis-smoke\logs\axe-main.log`.

Limits: one run, so no spread is known. The smoke run probes every service and takes a screenshot, and the window is in front, so this is "just started", not a long idle. The time from the double-click to the first log line (Electron's own start) is not included.

## Results, 8 December 2026

| Metric | Goal in the brief | Measured | Verdict |
|---|---|---|---|
| Memory at rest, no AI models | ≤ 350 MB | working set 948 / 938 / 881 MB; private 637 / 640 / 559 MB (at 20 / 30 / 38 s), 6 Electron processes, no Python | not met |
| CPU at rest | ≤ 2 % | 8.2 % / 4.7 % / 2.4 % of all threads (at 20 / 30 / 38 s), still falling | not met at 38 s; a longer idle is not measured |
| Start-up | ≤ 3 s warm | main process start to first paint: 3.26 s (static server after 0.17 s, first DOM ready after 1.34 s) | just above the goal; second-launch (warm) time not measured separately |
| Local command without a model | ≤ 500 ms | not measurable: the feature does not exist (every request goes through a brain) | — |
| First voice response | ≤ 1.5 s | NOT MEASURED (needs a microphone session and a provider key) | — |
| Task success rate | ≥ 95 % | NOT MEASURED. The old sidecar's screen-control benchmark (6 of 7 scenarios run once, `history/COMPUTER_BENCHMARK.md`) was retired with the sidecar on 22 Dec 2026 | — |
| Critical vulnerabilities | 0 | 0 known critical. `pnpm audit --prod`: 1 high and 2 moderate under `exceljs`, not reachable from the app's code (`history/REPOSITORY_AUDIT.md` S-3) | — |
| Test coverage of core modules | ≥ 80 % | NOT MEASURED: no suite collects coverage | — |

Test run times on this PC: Node 9 s, Python engine 63 s, computer sidecar 7 s, own UI 22 s.

## What the numbers point at

1. Memory is the largest gap. Six Electron processes are running with nothing but the home screen; the classic home screen runs animated canvases (avatar, globe, particles worker). Next step: measure per process (`app.getAppMetrics()`), then the same run with the own UI (`ui:set`), before changing anything.
2. The classic UI requests fonts from `fonts.gstatic.com` during start-up (seen in the log as cache misses). Bundling the fonts removes a network call from every launch.
3. Start-up is close to the goal; 1.9 s of the 3.3 s is between the first DOM ready and first paint (the 4.2 MB classic bundle).

## Per process, classic UI against the own UI, 8 December 2026

Same method, 75 s runs, CPU as a share of one thread over a 4 s window. `JARVIS_UI=classic|next`. The own UI build in `dist/next` was the one of 3 Dec 2026 (its core animation source had not changed since).

| UI | At | GPU process | Renderer | Main | Other | Total working set / private |
|---|---|---|---|---|---|---|
| classic | 40 s | 310 MB, 21 % | 232 MB, 13 % | 127 MB, 1 % | video capture service 108 MB, audio service 90 MB, network 57 MB | 923 / 555 MB |
| classic | 65 s | 282 MB, 0 % | 208 MB, 0 % | 128 MB, 1 % | same three | 872 / 525 MB |
| own | 40 s | 218 MB, 33 % | 172 MB, 12 % | 119 MB, 0 % | network 54 MB | 562 / 462 MB |
| own | 65 s | 217 MB, 27 % | 158 MB, 13 % | 121 MB, 0 % | network 54 MB | 550 / 447 MB |

What this shows:

- The own UI uses about 320 MB less working set than the classic one. Part of it: the classic UI starts Chromium's video capture and audio services on the home screen (198 MB of working set, 28 MB private) with no camera or microphone feature in use.
- Neither UI is near the 350 MB goal. Main (about 120 MB) plus the GPU process (about 220 MB) already reach it.
- In this run the own UI kept the GPU process at about 30 % of a thread and the renderer at about 12 % with nothing happening: the core animation redrew on every display frame in every state.

## Core animation frame rate (T-014), 8 December 2026

Change: `src/renderer/components/Core.tsx` draws the calm states (ready, offline, error) at 30 frames a second, and a window that is not in front at 12 (calm) or 30 (active); active states in a focused window still draw every frame.

All runs: own UI, window not focused (`document.hasFocus()` false in every run), CPU as a share of one thread.

| Run | Build | Window | GPU process | Renderer |
|---|---|---|---|---|
| 1 (table above) | before | on screen | 33 % / 27 % | 12 % / 13 % |
| 2 | after | on screen (page reported visible) | 9.9 % / 4.2 % | 2.3 % / 4.9 % |
| 3 | before | covered by other windows (page reported hidden) | 0 % / 0 % | 0 % / 0 % |
| 4 | after | covered, kept "visible" by the smoke screenshot step | 1.3 % / 0.3 % | 1.0 % / 0 % |
| 5 | before | covered, kept "visible" the same way | 1.8 % / 1.8 % | 0 % / 0.8 % |

Verdict: **not proven.** Runs 1 and 2 show the expected drop, but whether the window was really on screen was not under control (it depends on what else was open on the desktop), and runs 3 to 5 show that a covered window costs almost nothing in either build because Chromium stops delivering frames. A fair pair needs the app in front on a quiet desktop: open the own UI, leave it on the home screen, and read the GPU and renderer rows in Task Manager before and after the change.

## Idle cost and the resting orb, 13 December 2026

Why: the first Ubuntu run measured about 40 % of one core with the app idle (31 % after the HUD ring fix `b70be98`); see [CROSS_PLATFORM_TESTING.md](CROSS_PLATFORM_TESTING.md) section 9.

Method: as above (smoke run on the `jarvis-smoke` profile, own UI, no models), 75 to 95 s runs, CPU as a share of one thread over a 4 s window, summed over the four Electron processes. Two things were brought under control that the 8 December runs lacked:

- The window was started with `--disable-features=CalculateNativeWinOcclusion`, so Chromium keeps drawing as if the window were on screen, whatever covers it. Without the switch a covered window draws nothing and reads 0 %.
- A smoke step logged `document.hasFocus()` next to each sample, so every figure is known to be "window in front" or "not in front".

Quality level: cinematic (what "auto" picks on this PC: 16 threads, 8 GB or more).

| Build | Window | CPU, one thread | Renderer / GPU process | Working set |
|---|---|---|---|---|
| before (`3334d29`) | in front, idle (30 frames a second) | 31.6 % | 16.4 % / 15.2 % | 591 MB |
| before | not in front, idle (12 frames a second) | 19.9 % | 12.1 % / 7.8 % | 546 MB |
| before, lightweight level | focus not logged | 11.3 % and 16.4 % | 7.8 to 10.5 % / 3.5 to 5.9 % | 506 to 511 MB |
| orb rests, HUD loops still running | not in front, idle | 8.2 % and 3.2 % | 2.7 to 1.6 % / 5.5 to 1.6 % | 556 to 561 MB |
| orb rests, HUD loops paused, HUD re-render skipped | not in front, idle | 0 % and 0 % | 0 % / 0 % | 534 to 539 MB |

What was found: each drawn orb frame costs about 1 to 1.5 % of a thread at the cinematic level, so no frame rate above about one a second meets the 2 % goal.

What was changed first (commit `afbb15b`), and then taken back in part:

- `afbb15b` stopped the orb whenever the state was calm and the window was not in front. That met the CPU goal (the 0 % row above) but the orb froze the moment the pointer clicked another window. **The owner rejected this on 13 Dec 2026: the orb is always in motion while it can be seen.**
- Now: the orb rests only when the state is calm (idle, offline, error, approval) **and a page covers the home**, so it cannot be seen at all (`orbShouldRest` in `components/Core.tsx`, applied in `features/home/OrbLayer.tsx`). Focus plays no part. It never rests in the first 4 s after it is built.
- A rest is never sudden: the scene has its own clock that runs at a pace from 1 to 0; a rest eases the pace to a standstill over about 2.5 s and only then stops drawing; a wake eases it back in (`Orb.setRest`, `stepPace` in `features/home/orbScene.ts`).
- Once the orb is at its standstill the home's CSS loops pause (`html[data-orb-rest='true']` in `app.css`). The HUD no longer re-renders five times a second when its place has not changed (`samePlace` in `features/home/Hud.tsx`); this part helps in every state.

Check after the change (one run): window in front and visible, idle: 18.3 % of a thread, rest flag off, frame callbacks arriving. The window was then minimised by hand and read 0 % (Chromium stops a hidden page by itself). The "not in front but visible" case was not measured again after the change; the rule has no focus input, which the unit tests cover.

Verdict: **the 2 % CPU goal at rest is not met while the orb is on screen, by the owner's choice.** Where things stand:

- Orb on screen, idle: about 20 % of a thread not in front (12 frames a second), about 18 to 32 % in front (30 frames a second), at the cinematic level. Lightweight: about 11 to 16 %.
- Orb not on screen (window minimised or fully covered on Windows, or a page over the home): about 0 %.
- Linux: Chromium does not detect a covered window on Wayland, so a covered window keeps drawing there. Not measured.
- The only levers left that keep the orb moving are a cheaper frame (fewer points, no bloom: the lightweight level) or fewer frames while idle. Neither was changed.
- Memory is not improved: about 530 to 590 MB against the 350 MB goal (two later runs read 720 to 800 MB working set with the same private bytes; shared pages, not looked into). The GPU process alone holds about 225 to 285 MB.
- One run per row; no spread is known.
- The flat (no WebGL) core in `Core.tsx` keeps its own loop; it was not changed.

## Prompt size and cache reads (plan M2), 15 December 2026

Test profile, Gemini brain (gemini-3.5-flash-lite through the relay), typed turns, commit 9b122f0 plus the
size log. Mail and Home Assistant are not connected there, so their tools are not offered (S6).

| What | Value |
|---|---|
| System prompt | 16,100 characters |
| App tools offered | 24, schemas 18,880 characters |
| Built-in tools | 10 (their schemas come from the SDK) |
| Estimate before the SDK's own part | about 8,700 tokens |
| Input of one turn, as billed | 23,791 tokens (first session after the tool list changed: cache 0) |
| Next session, same turn | 3,627 new + 20,164 read from cache (85 %) |
| Cost of that turn | $0.122 cold, $0.036 warm |

The engine logs the first two rows when a brain starts ("Agent: prompt surface") and the input and
cache split at the end of every turn ("Agent: turn ended").

## Idle memory, CA-10, 15 December 2026 (later)

Method: smoke runs on the `jarvis-smoke` profile, own UI, home screen, no models, voice engine path set
(`JARVIS_VOICE_PYTHON`, so no error state), commit `6fc5488` before. Memory per process from the smoke
step `metrics` (`app.getAppMetrics()`: working set / private, MB), read 20 to 60 s after launch; the step
now also logs `cpu` (Electron's `percentCPUUsage` since the previous step). The network service already
ran inside the main process in every row. The desktop was shared with other work, so the window was not
always in view; runs marked "in view" were started with `--disable-features=CalculateNativeWinOcclusion`
and the page reported `visible` at every step. Two to three runs per row; ranges, not averages.

| Build | Main | GPU process | Window (renderer) | Audio service | Total working set |
|---|---|---|---|---|---|
| before, no sound played yet (3 runs) | 128-140 / 86-99 | 169-211 / 232-240 | 152-169 / 89-104 | none | 457-503 |
| before, after the first sound (3 runs) | 126-138 / 84-97 | 167-233 / 234-241 | 137-173 / 77-110 | 94-95 / 10 | 525-615 |
| after, in view, a sound context open (2 runs) | 129-142 / 86-97 | 208-218 / 231-234 (other run 293-315 / 328-347) | 135-159 / 73-86 | none (in main) | 472-500 (581-614 with the GPU outlier) |
| after, default start (3 runs) | 128-138 / 85-99 | 183-206 / 219-252 | 129-138 / 66-75 | none | 440-482 |

Changes kept (`electron/main.js`, next to the network service switch):

1. **Audio service inside the main process** (`disable-features=AudioServiceOutOfProcess`). Before, the
   first sound of any kind (a UI click or hover tone is enough; seen in runs where nothing was played on
   purpose) started a separate audio process of 94-95 MB working set (10 MB private) that stayed for the
   whole session; closing the sound context did not end it (still there 16 s later). After: no audio
   process; main grows by about 3-5 MB. A silent test tone in the page ran normally (`AudioContext`
   state `running`, its clock advanced 46 s in 46 s). Same rule as the network service: separate after
   an unclean exit or a crash loop; `JARVIS_SEPARATE_AUDIO=1` keeps it separate. Effect: about -90 MB
   working set and -10 MB private for the process that is gone, once any sound has played; main's own
   private memory stayed inside its run-to-run spread. Linux and macOS not measured.
2. **V8 keeps its heaps small** (`js-flags=--optimize-for-size`, applies to the windows). Before, the
   window's JavaScript heap grew from about 35 to 47 MB within a minute while 16-29 MB was in use; after,
   it stays at 17-27 MB. Paired runs with the window in view (per-run averages): renderer private 73-87 MB after
   against 81-101 MB before (about 15 MB less on average); renderer CPU 1.0 / 1.0 after against 1.4 / 0.8
   before, GPU process 0.7 / 0.7 against 1.1 / 0.7: no change seen. `JARVIS_V8_DEFAULT_HEAP=1` turns it off.

Tried and not kept (no measurable effect, so taken back):

- Releasing the WebGL test context the home screen opens to check for WebGL: GPU private 227-233 MB
  against 232-245 MB before, inside the run-to-run spread.
- Loading 13 pages and Settings only when first opened (`React.lazy`): the main script went from 2,512 to
  2,258 kB, but the window process read 151-165 MB working set / 89-99 MB private against 148-163 / 85-99
  before.
- `js-flags=--max-semi-space-size=4`: window private 84-94 MB against 84-105 MB; smaller than item 2.

Looked at, nothing to change:

- Hidden windows: none at idle. The floating Jarvis, wallpaper, gesture ring, info panel and browser
  window are created only when used (`wins` in every metrics line lists the main window alone).
- Compositor layers of the home screen (DevTools LayerTree): 13 drawing layers, 5.2 megapixels in all,
  about 21 MB at 4 bytes a pixel. They are not where the GPU process's 215-240 MB private goes. The rest was
  not broken down (Chromium's GPU process itself, the graphics driver, the orb: about 40 MB by the
  measurement in commit `807b757`).
- A window that is covered or minimised reads far less (one run: GPU 57 MB private, renderer 56 MB),
  because Chromium stops drawing it. Compare only runs with the same window state.
- One run of about 25 showed a "Video Capture" process (113 MB working set, 17 MB private) appear between
  15 and 24 s with no camera in use. Followed up below ("Video Capture process").

**Video Capture process (followed up the same day).** Most likely cause: the Status page's Self-check, run
by hand during that run. The run's last screenshot was not the home screen: the window was 1872x1080 (the
other runs: 1280x820) and showed Status, Self-check, a finished check ("Checked 1 min ago", "Microphones
found: 1"). The self-check runs only on a click, so the window was used during the run (the desktop was
shared); the GPU process grew by about 120 MB at the same moment, which fits a larger window and a page
change. The self-check counts microphones with `navigator.mediaDevices.enumerateDevices()`. That call lists
every kind of device, cameras included, and Chromium starts its video capture service to list cameras.
Checked with one smoke run (`jarvis-smoke`, home screen, Awareness held): a step that only called
`enumerateDevices()` at 12 s (it returned 3 microphones, 4 speakers, no camera; no device was opened).
Result: no Video Capture process at 10 s, then a "Video Capture" process of 110 MB working set / 18 MB
private at 16 s and 24 s, which stayed until the run ended. In the first run it also stayed until the end
(about 40 s).

What can list or open a camera or microphone, read from the code (none of it runs at start-up or on a
timer unless the user turned that feature on):

| Where | Call | When |
|---|---|---|
| Status, Self-check (`StatusPage.tsx`) | `enumerateDevices()` | the Run button only |
| Settings, Voice, sound devices (`AudioGroup.tsx`) | `enumerateDevices()` and a `devicechange` listener | while that part of Settings is open |
| Camera choice (`CameraSelect.tsx`) | `enumerateDevices()` and a `devicechange` listener | Settings, Face Lock; Awareness menu open with its Camera switch on |
| Face Lock (`services/face/engine.ts`) | list cameras, open one | lock screen with Face Lock on, and enrolment |
| Awareness thought "look camera" (`brain.ts`) | list cameras, open one for one picture | only with the Awareness Camera switch on and the model asking; the test profile's `awareness.log` has no webcam look at all |
| Awareness Camera "Test", Memory face photo | list cameras, open one | on click |
| Gesture control (`trackerLoader.ts`) | camera opened | when the user turns gestures on |
| Voice conversation (`micManager.ts`, `audioDevices.ts`) | microphone only | when a conversation starts; the device lists `micManager.ts` offers the voice client are not called by the app or the client library |
| Feedback voice note, meeting notes | microphone; meeting notes also the PC's sound (`getDisplayMedia`) | on click; meeting notes lists devices on Linux only |
| Main process `desktopCapturer` | screen pictures | only when asked (Awareness "look screen", the screenshot tool, meeting notes' system sound) |

Nothing changed in the code for this: no start-up or timer path lists devices, so there was nothing to make
lazy. Cost when it happens: about 110 MB working set and 18 MB private for the rest of the session (only
runs up to 40 s long were seen). Not checked: whether `desktopCapturer` also starts this process. Not tried:
keeping Chromium's video capture service inside the main process as was done for audio (a camera driver
fault would then reach the main process).

**Smoke runs no longer start Awareness** (`electron/services/smoke-gates.js`). Awareness is on in the
`jarvis-smoke` profile, so smoke runs sent Awareness thoughts to Gemini. Now a smoke run (`AXE_SMOKE=1`)
keeps Awareness off unless `AXE_SMOKE_AWARENESS=1` is set: the main process does not start its senses and
tick, so the brain in the page gets no tick and calls no model; the saved setting is not changed. The smoke
log says `[Awareness] Held (...)` and the summary shows `awareness: {"running":false}`. Outside smoke runs
nothing changes. Set smoke variables with `export` first: started as `env VAR=... electron.exe .`, Electron
exited at once.

Verdict: **the 350 MB goal is not met.** The app reads about 440-500 MB working set at idle on the
home screen, and it no longer rises to about 525-615 MB after the first sound. The GPU process (about
170-215 MB working set) plus main (about 130 MB) already reach the goal; the only large lever left is
the GPU process inside main, which left the owner's window blank grey and stays opt-in.

## Interface measurements (plan P1 performance), 19 December 2026

Tool: `node tools/perf/measure.js` (smoke harness, `jarvis-smoke` test profile, own UI, home screen, nothing pressed, no models loaded; started with `--disable-features=CalculateNativeWinOcclusion`, so a covered window keeps drawing). Every number below is from its JSON result; the raw files are not kept in the repository.

| | |
|---|---|
| PC | AMD Ryzen 7 5700G (8 cores, 16 threads), 15 GB, AMD Radeon integrated graphics (driver 31.0.12002.92), display 1920x1080; Windows reports 60 Hz for the adapter, but the page's `requestAnimationFrame` ran at 75 a second in every run with the window in front |
| OS | Windows 11 Pro 10.0.26300 |
| App | worktree at `a97ed09` plus the uncommitted wave 2 changes of 19 Dec 2026 (several streams), Electron 45.6.0, run from the source tree; page bundle `index-CyY6W_o7.js` (built with `pnpm ui:build` just before). Earlier runs the same day: `index-CrwqoiND.js` (before the glyph change below) and `index-uwHGTDtk.js` (the A/B build) |
| Window | 1280x820, orb canvas 880x820, device pixel ratio 1, quality "auto" = cinematic on this PC |

What limits these numbers. The desktop was shared with the owner and seven other work streams: the whole PC's CPU (Windows `Processor(_Total)`) read 40 to 100 % during most windows, and the app's window was minimised, maximised to 1872x1080 or covered by someone else in several runs. Rows are kept only for the time spans in which the page reported `visible`, the focus state is given, and the window size was 1280x820. One to four runs per row: ranges, not averages. CPU is the Windows "% Processor Time" of the process, a share of ONE thread (100 % = one full thread). Memory is Electron's `app.getAppMetrics()`: working set / private, MB.

### Start-up

From process spawn to the home shown (app present, not booting, orb canvas in place; polled every 100 ms). "First" is the first launch after a new build and a few minutes of other work; it is not a cold start after a reboot (the OS file cache was not cleared, so a true cold start was not measured).

| Run | Main log line | DOM ready | First contentful paint | Home ready | Memory at 6.5 s (total working set / private) |
|---|---|---|---|---|---|
| first after the build | 1,355 ms | 2,610 ms | 3,024 ms | 4,754 ms | 489 / 421 |
| repeat launches, 4 runs | 225-500 ms | 736-1,302 ms | 1,095-1,866 ms | 1,722-2,875 ms (median of 4: 2,023 ms) | 419-436 / 381-409 |
| earlier the same day, old bundle: first / 4 repeats | 295 / 202-923 ms | 1,070 / 673-2,273 ms | 1,446 / 982-2,848 ms | 2,088 / 1,612-4,867 ms | 446 / 443-500 |

The 3 s warm goal is met in 7 of the 8 repeat launches; the slow one (4.9 s) coincides with a busy PC. Start-up inside the four longer runs of the current build read 3.9, 5.8, 8.3 and 11.6 s with the PC busy; those are not counted in the table.

### Idle on the home screen, 20 to 60 s after launch

Every range in this table is the lowest to the highest single sample of all the runs in the row (CPU from the Windows counters, about every 6 s; memory from Electron, every 5 s). The middle value of each run (median) is given after "runs' medians" where it helps.

| Window | Runs | Renderer CPU | GPU process CPU | Main CPU | Main / renderer / GPU process memory, sample min-max | Total, sample min-max |
|---|---|---|---|---|---|---|
| in front, visible, cinematic (75 frames a second) | 2 (current build), 18 samples | 28-65 % | 41-74 % | 0-0.8 % | 128-141 / 132-150 / 113-168 working set; 88-101 / 72-87 / 175-219 private | 375-450 working set / 338-403 private (runs' medians 402 and 425 / 340 and 381) |
| not in front but visible, cinematic (30 a second cap; 24 measured) | 1 (A/B build, glyph change in), 9 samples | 12-29 % | 12-32 % | 0-3 % | 114-141 / 124-154 / 97-197 working set; 85-99 / 77-90 / 154-222 private | 337-488 / 316-407 (median 393 / 323) |
| minimised (Chromium stops drawing) | 2 (current build, 7-8 min each), 1 sample a minute | all processes together 0-0.1 % of the whole PC (Electron's figure; at most about 1.6 % of one thread) | | | 86-87 / 62-67 / 133-198 private | 284-348 private |

In the minimised row the first sample after the window was minimised is left out: Electron's CPU figure for it still covers visible time (2.1 %, renderer 68 MB).

Verdict against the goals: memory at rest (goal 350 MB) is not met while the window is in front: 375-450 MB working set (the two runs' medians 402 and 425 MB). CPU at rest (goal 2 %) is not met while the orb is visible, by the owner's choice (the two upper quality levels draw every display frame, `services/quality.ts`); it is met when the window is minimised.

### The orb's quality levels

Window in front and visible, 20 s per level, orb frames counted by WebGL draw calls per animation frame. "Frame time" is the main-thread time of the orb's frame callback divided by the frames it drew (wall time, so a busy PC reads higher). GPU memory: Windows `GPU Process Memory` counters of the GPU process.

| Level | Build | Runs | Orb frames a second | Draw calls a frame | Frame time | Renderer / GPU process CPU | GPU process private | GPU dedicated memory |
|---|---|---|---|---|---|---|---|---|
| cinematic | before (sprite glyphs) | 2 | 56.5-73.9 | 1,353-1,358 | 9.6-13.5 ms | 75.8-90.7 % / 70.4-75.5 % | 191-213 MB | 95.7-103.4 MB |
| cinematic | after | 4 | 59.9-74.9 | 455-463 | 3.5-7.9 ms | 29.5-59.8 % / 30.3-55.4 % | 159-203 MB | 72.5-103.6 MB |
| balanced | before | 1 | 74.2 | 820 | 7.2 ms | 45.8 % / 41.9 % | 209 MB | 94.0 MB |
| balanced | after | 3 | 60.1-75 | 403-406 | 2.9-7.8 ms | 31.7-67.9 % / 30.1-68.6 % | 155-201 MB | 90.1-99.5 MB |
| lightweight | before | 1 | 15 | 435 | 4.8 ms | 18.6 % / 19.4 % | 199 MB | 81.0 MB |
| lightweight | after | 3 | 4.9-15 | 298-301 | 3.6-19.8 ms | 17.8-20.1 % / 15.5-20.9 % | 107-181 MB | 42.9-82.4 MB |

Lightweight is capped at 15 frames a second when calm (`BUDGETS.lightweight.calmFps`); the 4.9 reading is from a run with the PC at 100 %. The "before" cinematic rows from two more runs (14.5 and 10.6 ms a frame) are left out: in one the PC was at 100 % and the orb drew 6 frames a second, in the other the window was resized during the window.

### GPU process memory

- At idle, in front, 1280x820 (the two current-build runs of the idle table, sample min-max): 175-219 MB private, 113-168 MB working set (runs' medians 177 and 214 private, 133 and 151 working set); 94-113 MB dedicated GPU memory and 16-29 MB shared (Windows counters, 11 samples).
- The orb's own share, measured by releasing its WebGL context on purpose (`WEBGL_lose_context`, the probe at the end of the run), two runs with the window at 1280x820 (old bundle): GPU process private 223 -> 177 MB and 194 -> 148 MB (about 46 MB), dedicated GPU memory 103.5 -> 60.8 MB and 113.4 -> 75.3 MB (about 38-43 MB). The other 150-180 MB private is Chromium's GPU process itself, the driver and the page's compositor layers; it was not broken down further. The same probe in today's runs on the current build is not usable: the window had been maximised by then.
- Quality level: lightweight holds about 14-17 MB less dedicated GPU memory and 14-31 MB less GPU process private than cinematic in the same run (three runs); cinematic and balanced do not differ beyond the run-to-run spread.
- Window size matters more than the level: with the window maximised to 1872x1080 (orb canvas 1472x1080) the GPU process read 286-302 MB private and 144-165 MB dedicated.
- Minimised, the GPU process falls to 133-198 MB private within a few minutes and stays there.

### Ten minutes idle (growth)

One sample a minute, nothing pressed.

| Run | Window | Total private, minute 0 -> 10 | GPU process private | Renderer private | Main private | JS heap used | DOM elements |
|---|---|---|---|---|---|---|---|
| old bundle, 10:51 UTC | in front and visible all 10 minutes (cinematic, 75 frames a second) | 413 -> 319 MB | 228 -> 161 | 84 -> 69 | 101 -> 89 | 24 -> 18 MB (16-18 from minute 1) | 529 throughout |
| current build, 12:01 UTC | visible 2 min, then minimised by someone else | 395 -> 287 | 213 -> 133 | 82 -> 67 | 100 -> 87 | 23 -> 15 | 528 throughout |
| current build, 12:14 UTC | visible 3 min, then minimised by someone else | 381 -> 348 | 205 -> 198 | 76 -> 63 | 100 -> 87 | 22 -> 15 | 528 throughout |

No growth in any process: memory falls after the first minute and then stays flat, the JS heap stays at 15-18 MB and the DOM does not grow. A full 10 minutes with the window visible was measured only on the build before the glyph change; on the current build the window was visible for 2-3 minutes and minimised for the rest, twice.

### Change made: the orb's glyphs in one draw call per group

Found: at the cinematic level about 900 of the orb's about 1,370 WebGL draw calls a frame were its floating text glyphs, one `THREE.Sprite` each, and the frame's main-thread time follows the number of calls.

Changed (`src/renderer/features/home/orbScene.ts`): the glyphs are drawn as one `InstancedMesh` per group, from one texture holding all 16 strings in rows, with a small change to three.js's basic vertex shader that turns each quad to the camera the way a sprite is turned (`GLYPH_SHADER_PATCH`, `patchGlyphShader`). Same strings, places, sizes, colour, blending and motion; screenshots of the two builds side by side show the same orb. If a later three.js no longer has the shader parts the change replaces, the glyphs are not drawn (and a warning is logged) rather than drawn wrong; `features/home/orbGlyphs.test.ts` fails in that case. `localStorage['jarvis-next:orb-sprite-glyphs'] = '1'` draws them as sprites again, for comparison (`measure.js --local jarvis-next:orb-sprite-glyphs=1`).

Effect (table above): draw calls a frame 1,353-1,358 -> 455-463 at cinematic, 820 -> 403-406 at balanced, 435 -> 298-301 at lightweight (these counts do not depend on the PC's load). In the early window (6.5-14.5 s after the home is shown, default level, which is cinematic on this PC; not in the table) the counts are a little higher, 1,372 before (3 runs) -> 471-487 after (5 runs), because the orb draws more line strips in its first seconds; the glyph part (triangle draws, 981 before and 84 after) is the same in both windows. Main-thread frame time at cinematic 9.6-13.5 ms -> 3.5-7.9 ms. Renderer CPU at cinematic in the 20 s window 75.8-90.7 % -> 29.5-59.8 %; in the 20-60 s idle window the before and after runs overlap (before 65-95 %, after 46-68 %), because the PC's own load moved more than the change. Memory: no change beyond the spread. Nothing the user sees changed; the orb draws at the same rate.

Not changed: the frame rate at rest. The owner's rule is that the orb is always moving while visible and the upper levels draw every display frame; at 75 frames a second the orb costs about 30-65 % of a thread in the renderer plus about the same in the GPU process on this PC.

### Seen during the runs, not followed up here

- In two runs the voice engine started in the test profile (`[VoiceBeta] engine starting`, then `engine ready`); no voice session, no WebRTC connection and no media request were logged, so no microphone was opened. This is not caused by the probe that releases the orb's WebGL context. The more likely cause is someone else using the shared test window: in both runs the window was restored or focused, maximised to 1872x1080 and its DOM grew (full-2: 529 -> 611-687 elements before the probe ran; idle10b: hidden at 1280x820 during the probe, then 1872x1080, focused, 672-719 elements), which means a panel was opened. Typing into the home box starts the engine process on the first key, without a microphone (`features/stage/Stage.tsx`, `onTyping` -> `voice-beta:start`), and a Ctrl+R in a focused window would explain the reload. The independent check reproduced it without any context loss: a `--plan quick` run (no GPU probe) had its hidden window restored, focused and maximised by someone else, the DOM went from 528 to 686 elements and 3 s later the engine started; there was no reload. In full-2 Chromium's video capture service also appeared after that (about 117 MB working set), as when a settings part that lists devices is opened. The `jarvis-smoke` profile and its log are shared by every worktree on this PC (another worktree's run started the engine in the same log during the check). `measure.js` flags such runs ("the voice engine or wake word started", and now also "the window got the focus back"), and their later samples are left out above. No action is needed on the voice start path.
- Not measured: the first voice response time (needs a microphone session; not allowed in these runs), a true cold start after a reboot, Linux and macOS.

## The screen step (look, check, act, verify), 20 December 2026

First measurement of the engine's screen hands (`jarvis-voice/jarvis_voice/screen.py`, `hands.py`, `action_checks.py`, `vision/`). Until now the step had never been timed.

**What is and is not in these numbers.** Only this PC's own work and waits. **The model's time is not measured and is out of scope here**: there is no model in the benchmark (a fixed list of tool calls stands in for the brain), and no network. In real use the model's answer between two steps is expected to be the larger part of a step; that expectation is not a measurement. Nothing here was tried by hand on a real desktop: the whole-call figures use stand-in input (clicks and typing are only written to a list) and a generated desktop picture; only the "real screen" rows read this PC's screen, and they only read it.

### Machine and method

- PC: the Test PC above (AMD Ryzen 7 5700G, 16 threads, Windows 11 Pro 10.0.26300), two 1920x1080 screens side by side (desktop 3840x1128). Python 3.11.16 (the voice runtime), Pillow 13.0.0. Worktree `NEMESIS-gaps`, branch `skydive-gaps` from `4f9eda2`, uncommitted.
- Tool: `node tools/perf/screen-loop.js` (it runs `tools/perf/screen_loop.py` with the voice runtime's Python). Wall-clock `time.perf_counter()`. Each figure is the median of the runs, with the lowest and highest in brackets. One untimed run first.
- Three parts:
  1. **Picture stages** on generated desktops (1920x1080 and 3840x2160, windows with real text), 21 runs.
  2. **This PC's real screen, read only**, 21 runs (7 for the UI Automation read and OCR): the grab, the whole `Hands.capture`, the readers the checks use, one UI Automation read of the window in front, Windows OCR of the grab. No input, nothing saved, and only sizes, counts and times printed.
  3. **Whole tool calls** of `ScreenTools.call`, 7 runs each (5 in the 12:07 run): stand-in brain, stand-in input, a generated desktop in place of the grab; the real picture code, checks and waits run. The stand-in app changes the picture 80 ms after an input (a first value, `--effect-ms`). The UI Automation read and the focused-password read cost what the real ones cost in the same run.
- The PC was shared with other work during the runs (other test suites ran at the same time), so the spread is wider than on an idle PC. Compare rows inside one run, not across runs.
- Runs: 12:07 (before any code change of this section), 12:20 (after it, every variant in one run), 12:24 (whole calls again with 63 ms added to each stand-in grab, this PC's measured grab cost: `--grab-ms 63 --uia-ms 133 --no-real --no-ocr`).

### Picture stages, generated desktops (12:20 run)

| Stage | 1920x1080 | 3840x2160 |
|---|---|---|
| Fingerprint for the action checks (160x90 cells) | 3.0 ms (1.7-4.5) | 21.8 ms (9.9-39.2) |
| Fingerprint for live frames (192x108) | 4.8 ms (3.5-6.8) | 19.2 ms (15.6-32.9) |
| Downscale to 1366x768 (LANCZOS) | 34.1 ms (31.1-37.8) | 100.6 ms (84.6-128.1) |
| JPEG encode of the downscaled picture, quality 85 | 4.3 ms (3.4-6.0) | 4.2 ms (3.4-6.1) |
| base64 of the JPEG | 0.26 ms | 0.26 ms |
| The checks' compare of two fingerprints | 0.06 ms | 0.06 ms |
| Live frames' compare (grid and boxes) | 0.13 ms | 0.15 ms |
| Live frames' compare with tightened boxes | 0.72 ms | 2.9 ms |
| Windows OCR of the whole picture | 134 ms (119-217), 272 words | 303 ms (286-327), 273 words |
| Size of the whole picture as sent | 109,392 bytes | 108,950 bytes |

The 12:07 run gave the same picture with less load: fingerprint 1.3 / 8.8 ms, downscale 32.4 / 93.2 ms, JPEG 4.0 / 4.1 ms, OCR 124 / 263 ms.

### This PC's real screen, read only (12:20 run; 12:07 in brackets where it differs)

| Stage | Time | Note |
|---|---|---|
| Screen list | 0.09 ms | |
| Grab of the whole desktop (3840x1128) | 76.9 ms (62.1-92.7); 12:07: 63.2 ms | Pillow grabs the whole desktop, also when one screen is asked for |
| Private-window list | 1.1 ms | |
| `Hands.capture`: grab, fingerprint, downscale, JPEG | 123.4 ms (107.5-142.0); 12:07: 113.4 ms | picture 1366x401, 63,928 bytes; 0 private windows |
| `Hands.fingerprint`: grab and fingerprint (one read of a check) | 67.1 ms (60.6-84.6) | |
| Window in front | 0.11 ms | |
| The app's own visible windows | 0.23 ms | |
| Did the user move the mouse (cursor read) | 0.03 ms | |
| Is the focused box a password box (UI Automation) | 2.5 ms (1.9-4.9) | |
| UI Automation read of the window in front | 132.8 ms (123.1-144.9) with 83 controls; 12:07: 30.2 ms with 3 controls | depends on the window; not measured on a large app |
| Windows OCR of the grab | 168.7 ms, 198 words; 12:07: 349 ms, 426 words | depends on how much text is on the screen |

### Whole tool calls as shipped, generated 1920x1080 desktop (12:07 run, before any change)

| Call (stand-in brain) | Total | Of which |
|---|---|---|
| `screenshot` | 42.0 ms (39.2-48.9) | capture 40.0 |
| click, then the picture | 666.5 ms (655.2-668.7) | fixed wait before the picture 612.3; capture 39.8; checks before the click 6.1; effect check 0.3 |
| type, then the picture | 667.2 ms (658.6-689.3) | fixed wait 612.5; capture 38.9; checks before 7.8 (password read 2.6) |
| click + type + Enter in one reply | 1,101.0 ms (1,065.5-1,115.8) | fixed wait 612.6; settling between the actions 395.6 (two waits); checks before 22.7; capture 41.7 |
| click a control by name | 690.1 ms (684.1-698.7) | fixed wait 609.9; UI Automation read 31.2 (the 3-control window); capture 34.1 |

On the 3840x2160 desktop: 114.0, 740.0, 758.3, 1,270.9 and 792.8 ms; the capture is 100-118 ms there (the downscale).

**Where the time goes.** Of one "act, then look" call, about 610 ms of 667 (92 %) is the fixed wait `settle_ms = 600` before the picture. The work itself is about 55 ms on a 1080p picture: the capture about 40 ms (of which the downscale about 32 ms and the JPEG 4 ms), the checks before the action 5-8 ms, the effect check under 1 ms. On this PC's real two-screen desktop the grab adds 63-77 ms to every capture and to every fingerprint read. The checks' own arithmetic (compare, fingerprint) is 0.06-3 ms: the checks are not what makes a step slow.

### Changes, each behind a `[screen]` setting that is off by default

Both are in `jarvis-voice/settings.toml` (`[screen]`) and `config.ScreenLimits`. No check was changed, removed or relaxed: the same checks read the same things in the same order, and the fingerprint kept for the next "did the screen change since you looked" check is still made from the very grab the brain's picture is made from. Tests: `jarvis-voice/tests/test_screen_speed.py` (stops, the mouse halt, the password refusal and the fresh check with the settings on), `test_vision_frames.py` (`ChangedPartTests`).

1. **`quick_settle`** (with `quick_quiet_ms = 150`, a first value). After the hands' own action the picture is taken as soon as the screen has changed, compared with the fingerprint the checks took right before the action, and has then stayed still for 150 ms. The grab that was found still is itself made into the picture, so the screen is not grabbed a second time. If no change is seen, or the screen never goes still, or a read fails, or there is no fingerprint from before the action (`strict_checks = false`, `mouse_move`), the wait is `settle_ms` exactly as before. It never waits less than `between_ms`.
2. **`changed_part`**. After the hands' own action, when the brain already got a picture of the same view in this turn and only one part of the new picture differs from it, the brain gets that part and a 480-pixel overview in place of the whole picture, with the part's place in words. The two pictures are compared as the brain gets them (after the downscale), so what is outside the part is what the brain already has. Whole picture always: the `screenshot` tool, every refusal, the first picture of a turn, no change, a part over 35 % of the picture, the grid aim, and after three parts in a row. "No change" is the effect check's word, not only the pixel comparison's: when the effect check finds no visible change (it counts cells; the part is found by pixels, so a few changed pixels can be a part and still "no change"), or stops with "the last 3 screen actions changed nothing", the whole picture of the same grab goes with that message (`Hands.whole_of`; found in review, fixed 20 Dec 2026). All of these values are first values.
   A Gemini brain goes through the engine's relay (`gemini_relay.py`), which sends only the newest 3 pictures of a conversation (`KEEP_IMAGES`). It used to count a part and its overview as two, so after the second part the whole picture the parts refer to was replaced by a line of text while the tool text still said "everything outside the rectangle is as in the last picture you got" (found in review, fixed 20 Dec 2026). Now a screen tool result with two pictures counts as one, and while such a part is among the pictures sent, every part before it back to and including the last whole picture is sent too: at most 3 results more than before. With no part in the request the count is exactly the old one. Tests: `test_gemini_relay.py` (`KeptPicturesTests`), `test_screen_speed.py` (`RelayKeepsWhatAPartRestsOnTests`, the screen tools' own results through the relay). Not covered: what the Claude Code process itself does to old pictures when it compacts a long conversation.

### Before and after, whole calls (12:20 run, all variants in the same run)

Generated 1920x1080 desktop, stand-in grab (about 3 ms):

| Call | As shipped | `quick_settle` | `changed_part` | Both |
|---|---|---|---|---|
| click, then the picture | 661.5 ms (660.6-671.2) | 367.4 ms (351.7-373.8) | 697.6 ms (692.7-716.5) | 371.7 ms (366.4-383.9) |
| type, then the picture | 659.2 ms (652.6-672.6) | 360.5 ms (350.6-372.5) | 696.7 ms (674.3-728.4) | 380.9 ms (376.9-395.0) |
| click + type + Enter in one reply | 1,088.5 ms (1,049.2-1,102.2) | 854.3 ms (756.6-874.4) | 1,078.3 ms (1,060.1-1,111.2) | 786.3 ms (778.6-840.7) |
| click a control by name (UI Automation read 133 ms) | 788.4 ms (785.8-810.9) | 524.7 ms (501.7-562.0) | 796.3 ms (791.3-811.0) | 501.8 ms (491.8-520.9) |
| `screenshot` (not changed by either) | 50.9 ms (38.6-53.0) | 47.3 ms (37.5-52.6) | 63.9 ms (58.9-108.2) | 45.2 ms (42.6-47.2) |
| Picture bytes after a click | 112,002 | 112,002 | 22,881 | 22,881 |

Generated 3840x2160 desktop: click 789.1 -> 432.5 ms with `quick_settle`, 831.1 ms with `changed_part`, 447.8 ms with both; type 769.3 -> 425.9 / 854.0 / 435.3 ms; click + type + Enter 1,317.1 -> 1,023.7 / 1,374.9 / 1,037.2 ms; by name 908.5 -> 613.3 / 911.1 / 560.0 ms; picture bytes 111,582 -> 23,001 with `changed_part`.

With this PC's real grab cost added to every stand-in grab (12:24 run, 1920x1080 picture, 63 ms a grab):

| Call | As shipped | `quick_settle` | `changed_part` | Both |
|---|---|---|---|---|
| click, then the picture | 786.9 ms (771.3-800.2) | 550.3 ms (537.1-558.6) | 796.3 ms (790.1-807.3) | 581.9 ms (569.3-603.8) |
| type, then the picture | 787.6 ms (775.1-800.7) | 565.0 ms (553.8-567.2) | 796.2 ms (787.1-853.1) | 577.2 ms (574.1-587.6) |
| click + type + Enter in one reply | 1,566.5 ms (1,552.1-1,582.0) | 1,340.8 ms (1,332.3-1,357.4) | 1,571.8 ms (1,560.8-1,598.1) | 1,366.7 ms (1,320.2-1,398.4) |
| click a control by name | 922.1 ms (911.2-928.4) | 695.2 ms (683.3-702.0) | 929.4 ms (925.5-941.8) | 715.7 ms (690.8-797.6) |

**What helped.** `quick_settle`: an "act, then look" call is 225 to 300 ms shorter (661.5 -> 367.4 ms on the generated 1080p desktop, 786.9 -> 550.3 ms with this PC's grab cost). The gain depends on how soon the app reacts: here 80 ms, the only value measured. By the rule itself (not measured), an app whose change comes later than about 450 ms after the input gains nothing, and one that shows no change waits the full 600 ms as before (tested in `test_screen_speed.py`). With the settings off the figures match the 12:07 run from before the change (666.5 and 661.5 ms, 667.2 and 659.2 ms).

**What did not help this PC's own time.** `changed_part` makes the call slower, not faster: finding the changed box costs 6.6-9.2 ms and cutting and encoding the part and the overview 5.7-7.1 ms, against 4.3 ms for encoding the whole picture, so about 10 ms more a step by the stage figures (9 ms more in the 12:24 run; 36-42 ms more in the 12:20 run, where the PC was busier). What it does change is what is sent: 112,002 -> 22,881 bytes after a click (about 20 %). Whether that makes the model answer sooner, and whether a model still clicks in the right place when it gets a part and an overview, is not measured: it needs a real model and a real desktop (hand test 12 in `DESKTOP_HAND_TESTS.md`). It is kept, off, because fewer bytes was the point of it; if the hand test shows no gain it should be removed.

**Tried and not built, with the reason.**

- *A cheaper downscale.* Measured in a scratch script on the same generated desktops (not in the tree): BICUBIC in place of LANCZOS saves 13-22 ms on a 1080p-1440p picture (44-45 dB PSNR against the LANCZOS picture), HAMMING or BILINEAR 24-43 ms (36-39 dB), a two-step reduce on 3840x2160 about 43 ms (43 dB). Not built: it changes the picture the model reads, and whether small text is still read as well cannot be judged without a model. Pillow's `reducing_gap` gives nothing at 1920x1080 (the ratio to 1366 is under 2).
- *Reading in parallel.* Not built: the reads that could run side by side cost 0.03 to 2.5 ms each (window in front 0.11 ms, own windows 0.23 ms, password box 2.5 ms). The UI Automation read (30-133 ms) and the grab must come one after the other for the check they feed.
- *Using the fingerprint from the last look for the check right before an action, in place of a new grab.* Not built: that grab is the check. Without it the "screen changed since you looked" check would compare the look with itself.
- *A faster grab.* Not built: the grab is Pillow's `ImageGrab` (63-77 ms for 3840x1128 here). A grab of one screen only, or of a smaller area, would need new Windows code in the capture path; left for a later pass, with its own measurement.
- *Acting from UI Automation without a picture.* Not built: after `click_element` the brain still gets the screen, because it has no other way to see what the click did. With `changed_part` that picture is smaller; the picture itself was not removed.

### Not measured

- The model's time, the network and speech (out of scope here).
- Any real app: how soon real apps react after a click, how often `quick_settle` takes the picture too early (a second change after the 150 ms quiet time), and whether `changed_part` confuses a real model. See `DESKTOP_HAND_TESTS.md`.
- What a too-early picture costs was tried with stand-in hands only (`test_screen_speed.py`, `QuickSettleEarlyPictureTests`): a button highlight at once, the real dialog 1 s later. The picture is taken before the dialog and the effect check still says "changed" (the highlight). A next click where the dialog appeared is refused by the existing check ("what is at the place you aimed at changed since your last look") and a new picture goes back, which costs a round trip. A next click far from the dialog is carried out, and the brain first sees the dialog in the picture after that click. The same happens with the setting off when an app reacts later than `settle_ms`; `quick_settle` makes it more likely, because the picture is taken after 150 ms of stillness in place of 600 ms. That is the reason it stays off until hand test 12 is done.
- A single-screen PC, a 4K screen's real grab, Linux and macOS (the screen hands are Windows only today).
- UI Automation on a large window (a browser page, an IDE).
