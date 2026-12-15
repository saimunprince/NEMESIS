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
| Task success rate | ≥ 95 % | NOT MEASURED. Screen-control benchmark: 6 of 7 scenarios run once (`COMPUTER_BENCHMARK.md`) | — |
| Critical vulnerabilities | 0 | 0 known critical. `pnpm audit --prod`: 1 high and 2 moderate under `exceljs`, not reachable from the app's code (`REPOSITORY_AUDIT.md` S-3) | — |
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
