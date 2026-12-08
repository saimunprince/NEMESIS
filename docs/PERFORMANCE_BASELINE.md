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
