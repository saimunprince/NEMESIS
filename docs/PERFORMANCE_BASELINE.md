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
