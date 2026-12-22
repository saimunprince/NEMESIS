# Evidence: performance and stability, 22 December 2026

Raw results behind [../PERFORMANCE_REPORT.md](../PERFORMANCE_REPORT.md). Worktree `NEMESIS-qa`, branch `final-qa`, commit `123d69d`.
PC: AMD Ryzen 7 5700G (16 threads), Windows 11 Pro 10.0.26300, Electron 45.6.0, Node 26.10.0, Python 3.11.16 (voice runtime).
The PC was shared with other work streams during every run. No key, key file or profile data is in this file; the
Windows user folder is written as `%USERPROFILE%`.

## 1. Renderer bundle (`npx vite build --config src/renderer/vite.config.mts`, 13:06 local)

The build gave the same file names (hashes) as the `dist/next` already there, so it matches commit `123d69d`.

```
dist/next/index.html                                           0.45 kB | gzip:   0.29 kB
dist/next/assets/orbitron-latin-700-normal-4jsRXGGJ.woff2      6.52 kB
dist/next/assets/orbitron-latin-600-normal-mazHmDYu.woff2      6.58 kB
dist/next/assets/orbitron-latin-700-normal-DmYOh-W9.woff       8.96 kB
dist/next/assets/orbitron-latin-600-normal-75H6acHo.woff       9.03 kB
dist/next/assets/maplibre-gl-worker-twojjfEQ.mjs             506.60 kB
dist/next/assets/GeoMapPanel-96bxSq-H.css                     73.26 kB | gzip:  10.75 kB
dist/next/assets/index-rlDM1tN5.css                          244.08 kB | gzip:  45.03 kB
dist/next/assets/meshLoader-cSjt5MWn.js                        0.82 kB | gzip:   0.49 kB
dist/next/assets/trackerLoader-CZ0pFWmS.js                     1.31 kB | gzip:   0.78 kB
dist/next/assets/orbFactory-CZEWtlGQ.js                       67.47 kB | gzip:  20.40 kB
dist/next/assets/vision_bundle-Ba-JcUrK.js                   134.96 kB | gzip:  40.44 kB
dist/next/assets/GeoMapPanel-CjUjm82c.js                   1,036.92 kB | gzip: 278.07 kB
dist/next/assets/index-CfnMXzHO.js                         3,135.08 kB | gzip: 852.26 kB
(!) Some chunks are larger than 900 kB after minification.
built in 1.14s
```

Folder sizes (`du -sk`): `dist/next` 5,141 kB, `dist/facelock` 55,596 kB, `dist/mediapipe` 18,856 kB, `dist/onboarding` 12,172 kB, `dist/tour` 3,376 kB.

## 2. App start and idle (four smoke runs, profile `jarvis-qa-perf` only)

Command, from `C:/ai-agent/NEMESIS-qa` in Git Bash:

```
export AXE_SMOKE=1 AXE_PROFILE=jarvis-qa-perf AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_MS=40000 AXE_SMOKE_STEPS=<scratch>/steps.json
echo "spawn $(date +%s%3N)" > runN.out; npx electron . >> runN.out 2>&1
```

The steps file (made by a scratch script, not in the tree) only reads: every 200 ms from 0.6 to 9 s after the page load a
page script returns timestamps (navigation start, DOM content loaded, first contentful paint, and whether the home is shown:
`.nx-app` present, not hidden, not booting, orb canvas present), and at 10, 15, 20, 25, 30, 35 s the smoke step
`metrics: true` (Electron `app.getAppMetrics()`: working set / private MB and `percentCPUUsage`) plus a page snapshot
(visibility, focus, JS heap, DOM size). Nothing is clicked or typed. Times below are from the `spawn` stamp, so they include
`npx` finding Electron (not measured on its own). Steps start only after the first page load finished, so "home ready" is
an upper bound (first probe that saw it, 200 ms apart). Whole-PC CPU load just before each run: `Win32_Processor.LoadPercentage`.

PC load before runs 1-4: 99 %, 13 %, 33 %, 99 %. Run 1 was the first launch of a new profile (memory schema made, one extra
page reload for the onboarding seed).

Parsed results (`node parse.js runN.out`; `cpu(allthreads)` is Electron's share of all 16 threads; Browser = main process, Tab = window):

```
{"file":"run1.out","spawn":1797923337909,"exit":"exit 0 1797923383392","pageOrigin_ms":3324,"dcl_ms":3532,"fcp_ms":null,"homeReady_ms_upperBound":5140,"firstProbe_ms":3586,"firstProbeAlreadyReady":false,"readyVis":"hidden","readyFocus":true}
sample 0: total_ws=437 priv=221 Browser 171/103 cpu(allthreads)=0 | GPU/GPU 129/61 cpu(allthreads)=0 | Tab 137/57 cpu(allthreads)=0 | vis=hidden focus=true heap=15 dom=324
sample 1: total_ws=438 priv=221 Browser 172/103 cpu(allthreads)=0.1 | GPU/GPU 129/61 cpu(allthreads)=0 | Tab 137/57 cpu(allthreads)=0 | vis=hidden focus=true heap=15 dom=324
sample 2: total_ws=438 priv=221 Browser 172/103 cpu(allthreads)=0.1 | GPU/GPU 129/61 cpu(allthreads)=0 | Tab 137/57 cpu(allthreads)=0 | vis=hidden focus=true heap=15 dom=324
sample 3: total_ws=438 priv=221 Browser 172/103 cpu(allthreads)=0.1 | GPU/GPU 129/61 cpu(allthreads)=0 | Tab 137/57 cpu(allthreads)=0 | vis=hidden focus=true heap=15 dom=324
sample 4: total_ws=424 priv=207 Browser 158/89 cpu(allthreads)=0.1 | GPU/GPU 129/61 cpu(allthreads)=0 | Tab 137/57 cpu(allthreads)=0 | vis=hidden focus=true heap=15 dom=324
sample 5: total_ws=431 priv=210 Browser 158/88 cpu(allthreads)=0 | GPU/GPU 139/69 cpu(allthreads)=0.1 | Tab 134/53 cpu(allthreads)=0.1 | vis=hidden focus=true heap=11 dom=324
{"file":"run2.out","spawn":1797923410107,"exit":"exit 0 1797923453552","pageOrigin_ms":1874,"dcl_ms":2191,"fcp_ms":2498,"homeReady_ms_upperBound":3093,"firstProbe_ms":2692,"firstProbeAlreadyReady":false,"readyVis":"visible","readyFocus":true}
sample 0: total_ws=505 priv=436 Browser 149/108 cpu(allthreads)=0.2 | GPU/GPU 221/256 cpu(allthreads)=1.7 | Tab 135/72 cpu(allthreads)=1.7 | vis=visible focus=false heap=19 dom=331
sample 1: total_ws=466 priv=382 Browser 149/108 cpu(allthreads)=0.1 | GPU/GPU 181/201 cpu(allthreads)=1.3 | Tab 136/73 cpu(allthreads)=1 | vis=visible focus=false heap=20 dom=331
sample 2: total_ws=458 priv=370 Browser 149/108 cpu(allthreads)=0.1 | GPU/GPU 171/187 cpu(allthreads)=1.5 | Tab 138/75 cpu(allthreads)=1.5 | vis=visible focus=false heap=21 dom=331
sample 3: total_ws=410 priv=385 Browser 148/107 cpu(allthreads)=0.2 | GPU/GPU 134/199 cpu(allthreads)=3 | Tab 128/79 cpu(allthreads)=3.4 | vis=visible focus=true heap=22 dom=331
sample 4: total_ws=402 priv=370 Browser 135/93 cpu(allthreads)=0.5 | GPU/GPU 134/193 cpu(allthreads)=3 | Tab 133/84 cpu(allthreads)=3.3 | vis=visible focus=false heap=24 dom=331
sample 5: total_ws=375 priv=360 Browser 134/92 cpu(allthreads)=0.1 | GPU/GPU 117/195 cpu(allthreads)=2.2 | Tab 124/73 cpu(allthreads)=2.3 | vis=visible focus=false heap=16 dom=331
{"file":"run3.out","spawn":1797923462520,"exit":"exit 0 1797923507682","pageOrigin_ms":3654,"dcl_ms":4145,"fcp_ms":null,"homeReady_ms_upperBound":5449,"firstProbe_ms":4291,"firstProbeAlreadyReady":false,"readyVis":"visible","readyFocus":true}
sample 0: total_ws=570 priv=395 Browser 182/106 cpu(allthreads)=0.2 | GPU/GPU 258/216 cpu(allthreads)=3 | Tab 130/73 cpu(allthreads)=3.4 | vis=visible focus=false heap=19 dom=331
sample 1: total_ws=565 priv=390 Browser 182/106 cpu(allthreads)=0.1 | GPU/GPU 251/208 cpu(allthreads)=1.7 | Tab 132/76 cpu(allthreads)=1.9 | vis=visible focus=false heap=20 dom=331
sample 2: total_ws=568 priv=392 Browser 182/106 cpu(allthreads)=0.1 | GPU/GPU 251/208 cpu(allthreads)=1.6 | Tab 135/78 cpu(allthreads)=1.5 | vis=visible focus=false heap=22 dom=331
sample 3: total_ws=570 priv=394 Browser 182/106 cpu(allthreads)=0.1 | GPU/GPU 251/208 cpu(allthreads)=1.7 | Tab 137/80 cpu(allthreads)=1.6 | vis=visible focus=false heap=22 dom=331
sample 4: total_ws=548 priv=380 Browser 168/91 cpu(allthreads)=0.3 | GPU/GPU 243/208 cpu(allthreads)=0.3 | Tab 137/81 cpu(allthreads)=0.3 | vis=hidden focus=false heap=22 dom=331
sample 5: total_ws=536 priv=357 Browser 168/90 cpu(allthreads)=0.1 | GPU/GPU 243/199 cpu(allthreads)=0 | Tab 125/68 cpu(allthreads)=0.2 | vis=hidden focus=false heap=15 dom=331
{"file":"run4.out","spawn":1797923515423,"exit":"exit 0 1797923564162","pageOrigin_ms":7401,"dcl_ms":8016,"fcp_ms":null,"homeReady_ms_upperBound":11332,"firstProbe_ms":8058,"firstProbeAlreadyReady":false,"readyVis":"hidden","readyFocus":false}
sample 0: total_ws=495 priv=275 Browser 188/107 cpu(allthreads)=0.7 | GPU/GPU 159/110 cpu(allthreads)=0.2 | Tab 148/58 cpu(allthreads)=0.5 | vis=hidden focus=false heap=13 dom=329
sample 1: total_ws=493 priv=272 Browser 188/107 cpu(allthreads)=0.1 | GPU/GPU 159/110 cpu(allthreads)=0 | Tab 146/55 cpu(allthreads)=0.1 | vis=hidden focus=false heap=13 dom=329
sample 2: total_ws=493 priv=272 Browser 188/107 cpu(allthreads)=0.1 | GPU/GPU 159/110 cpu(allthreads)=0 | Tab 146/55 cpu(allthreads)=0.1 | vis=hidden focus=false heap=13 dom=329
sample 3: total_ws=493 priv=272 Browser 188/107 cpu(allthreads)=0.1 | GPU/GPU 159/110 cpu(allthreads)=0 | Tab 146/55 cpu(allthreads)=0.1 | vis=hidden focus=false heap=13 dom=329
sample 4: total_ws=479 priv=258 Browser 174/93 cpu(allthreads)=0.1 | GPU/GPU 159/110 cpu(allthreads)=0 | Tab 146/55 cpu(allthreads)=0 | vis=hidden focus=false heap=13 dom=329
sample 5: total_ws=478 priv=256 Browser 174/92 cpu(allthreads)=0.1 | GPU/GPU 159/110 cpu(allthreads)=0 | Tab 145/54 cpu(allthreads)=0.1 | vis=hidden focus=false heap=12 dom=329
```

Main process heap per metrics step (`process.memoryUsage()`, MB; count of identical lines):

```
      1 {"rss":134,"heapTotal":20,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":135,"heapTotal":22,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":148,"heapTotal":36,"heapUsed":20,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":149,"heapTotal":36,"heapUsed":19,"external":4,"arrayBuffers":0} modules 352
      2 {"rss":149,"heapTotal":36,"heapUsed":20,"external":4,"arrayBuffers":0} modules 352
      2 {"rss":158,"heapTotal":20,"heapUsed":17,"external":4,"arrayBuffers":0} modules 329
      1 {"rss":168,"heapTotal":20,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":168,"heapTotal":21,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":171,"heapTotal":29,"heapUsed":21,"external":9,"arrayBuffers":0} modules 329
      3 {"rss":172,"heapTotal":29,"heapUsed":21,"external":9,"arrayBuffers":0} modules 329
      1 {"rss":174,"heapTotal":20,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":174,"heapTotal":21,"heapUsed":18,"external":4,"arrayBuffers":0} modules 352
      3 {"rss":182,"heapTotal":35,"heapUsed":19,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":182,"heapTotal":35,"heapUsed":20,"external":4,"arrayBuffers":0} modules 352
      3 {"rss":188,"heapTotal":36,"heapUsed":19,"external":4,"arrayBuffers":0} modules 352
      1 {"rss":188,"heapTotal":36,"heapUsed":20,"external":4,"arrayBuffers":0} modules 352
```

Main log time stamps (`%APPDATA%/jarvis-qa-perf/logs/axe-main.log`, UTC; spawn stamps in UTC: 07:08:57.909, 07:10:10.107, 07:11:02.520, 07:11:55.423):

```
--- Jarvis MAIN PROCESS LOG START: 2026-12-22T07:08:59.696Z ---
2026-12-22T07:08:59.971Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
2026-12-22T07:09:00.513Z WARN  [EmergencyStop] Ctrl+Alt+Esc could not be registered: another app may be using it, or this desktop does not a
2026-12-22T07:09:01.193Z INFO  [Main] Renderer dom-ready: http://127.0.0.1:47901/next/index.html
2026-12-22T07:09:01.364Z INFO  [Memory] schema v0 -> v4
2026-12-22T07:09:01.441Z INFO  [Main] Renderer dom-ready: http://127.0.0.1:47901/next/index.html
2026-12-22T07:09:02.697Z INFO  [Main] First paint — background work may start.
--- Jarvis MAIN PROCESS LOG START: 2026-12-22T07:10:11.471Z ---
2026-12-22T07:10:11.628Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
2026-12-22T07:10:12.298Z INFO  [Main] Renderer dom-ready: http://127.0.0.1:47901/next/index.html
2026-12-22T07:10:13.806Z INFO  [Main] First paint — background work may start.
--- Jarvis MAIN PROCESS LOG START: 2026-12-22T07:11:05.490Z ---
2026-12-22T07:11:05.734Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
2026-12-22T07:11:06.666Z INFO  [Main] Renderer dom-ready: http://127.0.0.1:47901/next/index.html
2026-12-22T07:11:08.171Z INFO  [Main] First paint — background work may start.
--- Jarvis MAIN PROCESS LOG START: 2026-12-22T07:12:01.898Z ---
2026-12-22T07:12:02.210Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
2026-12-22T07:12:03.439Z INFO  [Main] Renderer dom-ready: http://127.0.0.1:47901/next/index.html
2026-12-22T07:12:04.943Z INFO  [Main] First paint — background work may start.
```

## 3. Screen step benchmark (`node tools/perf/screen-loop.js --runs 7 --no-real`, 13:13 local, 107 s)

Generated desktops only (`--no-real`: this PC's screen was not read). Stand-in brain and input, no model. Excerpt:

```
Screen step benchmark, 2026-12-22 13:13:14, 7 runs a figure (median, lowest - highest)
Machine: os Windows 10 10.0.26300, python 3.11.16, cpu AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD, logical_cpus 16, pillow 13.0.0

Generated desktop 1920x1080 (downscaled to 1366x768, JPEG quality 85)
  fingerprint for the checks (160x90)                0.94 ms   (0.92 - 0.98)
  fingerprint for live frames (192x108)              3.15 ms   (2.88 - 4.65)
  downscale (LANCZOS)                               32.49 ms   (31.90 - 34.47)
  JPEG encode of the downscaled picture              3.29 ms   (3.23 - 3.58)
  base64 of the JPEG                                 0.26 ms   (0.25 - 0.28)
  checks' compare of two fingerprints                0.06 ms   (0.06 - 0.07)
  live frames' compare (grid + boxes)                0.25 ms   (0.25 - 0.28)
  live frames' compare, boxes tightened              0.90 ms   (0.62 - 0.94)
  JPEG size of the whole picture                   109392 bytes
  changed part: find the box                         5.82 ms   (4.72 - 8.14)
  changed part: crop + overview, encoded             5.35 ms   (5.14 - 5.75)   26149 bytes (23 % of the whole), part 325x206
  OCR (windows)                                    129.96 ms   (126.06 - 130.24)   57 lines, 272 words
...
Whole tool calls, stand-in brain and input, generated desktop 1920x1080, as shipped (settle 600 ms, between 120 ms; the app reacts 80 ms after an input)
  click, then the picture                          652.98 ms   (650.68 - 676.68)   112002 picture bytes
  type, then the picture                           659.74 ms   (656.27 - 870.92)   112002 picture bytes
Whole tool calls, stand-in brain and input, generated desktop 1920x1080, quick_settle on (settle 600 ms, between 120 ms; the app reacts 80 ms after an input)
  click, then the picture                          358.88 ms   (357.95 - 364.34)   112002 picture bytes
  type, then the picture                           362.00 ms   (360.13 - 362.20)   112002 picture bytes
Whole tool calls, stand-in brain and input, generated desktop 1920x1080, changed_part on (settle 600 ms, between 120 ms; the app reacts 80 ms after an input)
  click, then the picture                          655.59 ms   (652.52 - 681.65)   22881 picture bytes
  type, then the picture                           668.31 ms   (667.46 - 672.06)   22881 picture bytes
Whole tool calls, stand-in brain and input, generated desktop 1920x1080, all speed settings on (settle 600 ms, between 120 ms; the app reacts 80 ms after an input)
  click, then the picture                          380.25 ms   (373.04 - 381.80)   22881 picture bytes
  type, then the picture                           382.21 ms   (371.01 - 383.85)   22881 picture bytes
```

## 4. Recovery tests run

```
node --test tests/node/supervisor.test.js tests/node/voice-beta-self-heal.test.js tests/node/chat-store.test.js \
  tests/node/identity-evidence.test.js tests/node/update-guard.test.js tests/node/user-blocked.test.js tests/node/local-data.test.js \
  tests/node/key-store-durable.test.js tests/node/problems.test.js tests/node/security-log.test.js \
  tests/node/memory-migrations.test.js tests/node/doctor.test.js
ℹ tests 140
ℹ suites 0
ℹ pass 140
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 8919.1784

Selected test names from that run:
✔ disk space limits
✔ last crash
✔ crash records: unclean exit found at next start, clean quit leaves none
✔ crash records: only fixed kinds and short reason words; three in five minutes is a loop
✔ crash loop: "start normally" stops earlier crashes counting, the list is kept
✔ before start: a leftover marker or two recent crashes mean "keep GPU separate"
✔ CORE-15: before People was ever switched on nothing is made on the disk, and it can still be switched on
✔ CORE-07: a store that cannot be opened while People was on is a fault, not "People off"
✔ PAGE-03: status carries the spoken side, readiness, the watch, fault and keysLost
✔ resolves only once the file is on disk (async store)
✔ disk write fails: write_failed, earlier file untouched, earlier key read back, no temp file left
✔ two saves in a row, the first failing: the first value never reaches the disk
✔ quit during a write: flush() waits until the durable write is on disk
✔ audit S02 reproduction on the old sync API: writeKeys still answers before the disk (known limit); flush(file) tells the truth
✔ connectors IPC: add answers failed when the token never reached the disk
✔ a missing file is a first run; an unreadable one is set aside, not overwritten
✔ recent skips torn lines and returns [] for an empty log
✔ chain: survives rotation and a restart (new process reads the end from disk)
✔ recordRisk writes a risky_action to the default log; no-op without one
✔ unexpected exit restarts with exponential backoff 1s, 2s, 4s
✔ backoff is capped at maxDelayMs
✔ gives up after 5 crashes within 2 minutes
✔ crashes spread beyond the window do not trip the limit
✔ a run stable for 5 minutes resets the backoff
✔ start() throwing synchronously counts as a crash
✔ reset clears the failed state and crash history
✔ an engine that dies is restarted with backoff and the restart is in Problems
✔ a crash loop that is given up is in Problems as well

== test_turn_watch*
Ran 9 tests in 4.393s

OK
== test_unreachable_brain*
Ran 22 tests in 8.595s

OK
== test_cov2_agent_recover*
Ran 12 tests in 1.517s

OK
== test_engine_hardening*
Ran 29 tests in 2.512s

OK
```

## 5. Failure probes (scratch script on temp folders; no profile touched)

Probe A: the user's "never run" phrases (`electron/services/user-blocked.js`) when `blocked-commands.json` is cut short,
as a process killed during `fs.writeFileSync` or a full disk can leave it. Probe B: a memory database file that is not a
database, opened with the real `openMemoryDb` on the test SQLite shim.

```
A1 set: {"ok":true,"phrases":["format c:"]}
A2 get after a good save: ["format c:"]
A3 blockedBy("format c: now"): "format c:"
A4 get after the file is cut to 0 bytes: []
A5 blockedBy("format c: now") after: ""
A6 get after the file is cut mid-JSON: []
B1 garbage file: open threw (service reason open_failed): "file is not a database"
B2 backups listed: 0
```

After probe B the temp folder could not be deleted by the same process: `EPERM, Permission denied` on the folder holding
`memory.db` (the handle opened by `new Database(file)` in `electron/services/memory/db.js` was never closed when the first
`pragma` threw). It was deleted after the process ended.

## 6. Chat file save cost (scratch benchmark, temp folder)

One save of the own UI as the code does it: `load-chats` (`chat-store.load`), a copy to the page and back (`structuredClone`
as a stand-in for Electron IPC), one chat changed, `chat-store.save` (stringify, temp file, rename) and a parse of the whole
list (stand-in for `chatFeed.feed`). Synthetic chats of 60 messages each. Five runs per size, Node 26 (not Electron):

```
chats=30 file=0.5 MB one save: median 39.1 ms (min 24.6, max 45.2)
chats=150 file=2.4 MB one save: median 90.4 ms (min 77.6, max 124.8)
chats=600 file=9.6 MB one save: median 258.8 ms (min 221.3, max 360.5)
```
