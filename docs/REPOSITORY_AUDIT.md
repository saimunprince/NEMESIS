# Repository Audit

Audit of 8 December 2026 at commit `f1226bc`, made for the "Master Engineering Upgrade" brief. It classifies every major feature and lists the findings by priority. It does not repeat the detailed audits that already exist; it points to them:

| Topic | Detailed document |
|---|---|
| Processes, ports, data stores, packaging | `ARCHITECTURE_MAP.md`, `SYSTEM_BOUNDARIES.md`, `DATA_FLOW.md` |
| Security findings and fixes | `SECURITY_REVIEW_ELECTRON.md`, `SECURITY_REVIEW_ENGINE.md`, `THREAT_MODEL.md` |
| IPC channels and their argument checks | `IPC_CHANNELS.md` |
| Where each file came from, licences | `SOURCE_PROVENANCE.md`, `LICENSING_AND_ATTRIBUTION.md` |
| History of the work so far | `MASTER_IMPLEMENTATION_STATUS.md`, `CHANGELOG.md` |

How this audit was made: the documents above were read, then checked against the code where a claim mattered; all test suites were run; the app was started once in the smoke profile. Anything not checked this way says so.

## Size

844 tracked files. Main process: `electron/main.js` (1,489 lines), `electron/preload.js` (2,143), 96 files in `electron/services`, 20 in `electron/main`. Voice engine: 58 Python modules in `jarvis-voice/jarvis_voice` (`agent.py` 3,281 lines). Computer sidecar: `jarvis-computer`. Own UI: 133 files in `src/renderer` (React 18, TypeScript, Vite). Classic UI: a prebuilt 4.2 MB bundle in `dist/assets` with no source.

## Test baseline (measured for this audit)

| Suite | Result |
|---|---|
| Node unit tests | 675 tests: 673 pass, 2 skipped |
| Python voice engine | 917 tests: OK, 13 skipped |
| Computer sidecar | 118 tests: OK |
| Own UI (Vitest) + typecheck | 233 pass; `tsc` clean |
| IPC contract | allowlist 294, handled 294, owed 0 |
| Smoke boot (after the changes of this session) | clean: every service probe answered, screenshot saved |
| `pnpm audit --prod` | 1 high, 2 moderate, all under `exceljs` (see S-3) |

There is no line-coverage measurement, so the "80 % coverage" goal of the brief cannot be judged yet (finding Q-1).

## Feature classification

Labels: **Full** = implemented and tested · **Partial** · **Unreliable** = implemented, known weak · **Missing** · **Risk** = security risk · **Slow** = performance bottleneck. "Not live-checked" means unit tests pass but nobody has seen it work on real hardware or a real account.

| Area | State | Evidence and limits |
|---|---|---|
| Electron main, preload, IPC | Full | context isolation, sandbox, exact-origin sender gate, 294 channels all with argument checks. Not typed: contracts are a JS allowlist plus `src/renderer/types/ipc.ts` for the own UI only |
| Classic UI | Full, cannot be maintained | compiled bundle without source, changed by string patches (`tools/patch-bundle.js`). Loads fonts from Google at start (finding P-3) |
| Own UI (`src/renderer`) | Partial | tested; not the default; some classic screens not rebuilt yet |
| Python process lifecycle | Full after this audit | engine watches the parent; sidecar exits when stdin closes; supervisor restarts with backoff. The wake word listener had no parent watch (fixed, T-001) |
| AI providers | Partial | Anthropic, Gemini (relay), OpenRouter, Groq, Ollama. Missing: generic OpenAI-compatible endpoint, DeepSeek, LM Studio, llama.cpp (LM Studio and llama.cpp could share one OpenAI-compatible adapter) |
| Model routing | Partial | `brain_ladder.route()` orders the user's brains by kind of work and provider health; used by background tasks. No processing modes (local only, cloud only, …), no routing by cost, latency or complexity |
| Commands without a model | Missing | every request goes through a brain; lean mode only gives small models an `open` tool |
| Token optimisation | Partial | lean mode, SDK compaction, tool results cut to fit, usage log with tokens. Cost is recorded for Anthropic only; no per-task token limit; no response cache |
| Voice (cloud) | Full, not live-checked this month | Gemini Live and STT/TTS pipeline, VAD, turn detection, barge-in, echo guard, push-to-talk |
| Voice (offline) | Unreliable for Bangla | sherpa-onnx Whisper + Piper/Mimic3 work for English; no offline model writes Bengali script (`VOICE_BENCHMARK.md`) |
| Wake word | Full for "Jarvis" in English | offline keyword spotter; sensitivity is fixed in code; offline mode does not capture the command after the wake word |
| Microphone / speaker choice, device recovery | Partial, not checked in depth | the own UI lists devices (`src/renderer/services/micManager.ts`); a search of `electron/`, the engine and the app-drawn classic pieces found no device picker or speaker choice. The classic bundle was not searched |
| Computer control | Partial | UI Automation first, pixels as fallback, stale-screen stop, emergency stop, 3 separate stacks with different safety rules. No dry-run mode. Benchmark: 6 of 7 scenarios run once |
| Browser automation | Full, not live-checked with a brain | hidden window, public sites only, asks before buy / pay / send |
| Face Lock | Full, hardware not checked | optional, PIN fallback (scrypt), templates local |
| Memory | Full | SQLite + FTS5, optional local embeddings, provenance, duplicates and contradictions handled, fact validity, entities, export / import. Missing: encrypted backups, expiry, explicit project memory |
| Background agents and tasks | Full, not live-checked | persistent store, checkpoints, budgets, caps, no recursive delegation, task panel |
| Automation | Partial | reminders (cron, also while the app is closed on Windows), hardware alerts with quiet hours, daily brief. Missing: file-system and app-event triggers, rules, workflow builder |
| Skills | Full | Markdown skills with version, permissions, platforms; permissions enforced in the engine; developer kit and guide |
| MCP | Missing for outside servers | only the engine's own in-process MCP servers; no way to connect a user's MCP server |
| Integrations (GitHub, Gmail, Calendar, …) | Missing | none |
| Vision | Partial | screenshots to a model, Visual Hub, OCR on Linux via tesseract. No change detection or region capture. Capture indicator (corrected 19 Dec 2026; on 8 Dec a search found none, and one was added since): `electron/services/look-sign.js` puts an edge glow and the label "Jarvis is looking at this screen" on exactly the screen(s) in a one-off picture (the screenshot tool and Awareness, through `desktop-manager.js` / `screen-shots.js`), for 2.6 s after the picture, and stays away while computer control's own capture-excluded glow (`overlay_hud.py`, driven by `computer-overlay.js`) is up; the privacy strip (`src/renderer/features/command/PrivacyStrip.tsx`) shows a screen flag while a screen-reading tool or a `mcp__computer__*` tool runs, or a work-desk job uses the screen. There is no continuous capture, so no indicator for one yet (DESKTOP_AGENT_PLAN Phase 2) |
| Security gateway | Partial, **Risk** | three policies kept in step by hand (`safety.py`, `command-policy.js`, `fs-policy.js`). "Ask before irreversible actions" is OFF by default by an owner decision; the taint gate has been ON in every tainted turn since 9 Dec 2026 (S-1 closed by SA-02; this cell said otherwise until 19 Dec 2026) |
| Windows | Full | primary platform |
| Linux | Partial | runs from source on one tested PC (Ubuntu 26.04, Wayland); no installer; several features absent (README) |
| Phone remote | Partial, not live-checked | hosted page, WebRTC, push, device list and revoke; no pairing confirmed on the PC |
| Packaging | Partial | Windows NSIS installer, fuses, ASAR integrity. Unsigned; no update feed; installer not rebuilt since 3 Dec; not tried on a clean PC |
| CI | Present, result unknown | `.github/workflows/ci.yml`; nobody has checked a run on GitHub |
| Licensing | **Blocker** | 387 of 604 files (at `e64eab8`) are a vendor's work or derived from it; no licence chosen (`DECISIONS.md` 0004, 0005) |

## Findings by priority

P0 = fix before anything else · P1 = next · P2 = planned · P3 = later.

### Security

| ID | Pri | Finding | State |
|---|---|---|---|
| S-1 | P0 (owner decision) | With default settings a hostile web page, file or screen text that the brain reads can reach the shell; only the deny list stands in between. The taint gate that stops this exists but runs only when "Ask before irreversible actions" is ON (`THREAT_MODEL.md` risk 1). Turning it on for tainted turns only would keep plain commands instant | closed 9 Dec 2026 (owner decision; `SECURITY_AUDIT.md` SA-02): the gate runs in every tainted turn |
| S-2 | P1 | Typed text and key presses from the brain's own screen tools skip `safety.py` (risk 2) | minimum fixed 9 Dec 2026 (SA-03: typed text gets the deny list); focus check and clipboard paste open |
| S-3 | P2 | `pnpm audit`: `unzipper` ≤ 0.12.3 (high, zip slip in extract), `uuid`, `glob` (moderate), all through `exceljs` 4.4.0. Checked: the app only calls `workbook.xlsx.load(buffer)`, which uses JSZip; `unzipper` is loaded only by the streaming reader and only its `Parse`, never `Extract`. Not reachable today. Fix: a pnpm override to `unzipper` ≥ 0.12.4 and a test read of a real `.xlsx` | open |
| S-4 | P2 | Engine files outside the asar are not verified at start; installer unsigned (risk 8) | open; signing blocked (no certificate) |
| S-5 | P2 | Face-recognition templates and the phone TLS key are stored unencrypted (risk 7) | open |
| S-6 | P2 | Phone: an account password alone gives remote voice control; no pairing confirmed on the PC (risk 6) | open |

### Reliability

| ID | Pri | Finding | State |
|---|---|---|---|
| R-1 | P0 | The wake word listener keeps the microphone open and had no parent watch: if the app crashed or was ended in Task Manager, it stayed behind listening | **fixed** (T-001) |
| R-2 | P0 | `test_ollama_provider.py` called the owner's own LAN server (`192.168.10.249`) by default, on any PC and in CI | **fixed** (T-002) |
| R-3 | P1 | README and `PLAN.md` describe a manual Electron extract step written for Electron 34; not re-checked on 45 | open (needs a fresh `pnpm install`) |
| R-4 | P1 | Installer on disk is from 3 Dec; nothing built from current code | open |
| R-5 | P2 | The wake word restarts forever (2 s to 60 s backoff) and never reports a give-up to the user | open |

### Architecture

| ID | Pri | Finding | State |
|---|---|---|---|
| A-1 | P1 | Two renderers; the default one has no source | open (own UI in progress) |
| A-2 | P1 | Very large files: `agent.py`, `voice-beta-manager.js`, `preload.js`, `main.js`, `config.py` | open |
| A-3 | P1 | Three command / path policies and three screen-control stacks with different rules | open |
| A-4 | P2 | No typed IPC contract shared by main, preload and both renderers | open |
| A-5 | P2 | Duplicate logic: cron parsing (JS and Python), public-address rules (4 places) | open |
| A-6 | P3 | Private LAN address of the owner's server still appears in test fixtures and one docstring (harmless strings, no network call) | open |

### Features against the brief

| ID | Pri | Gap |
|---|---|---|
| F-1 | P1 | Processing modes for routing (automatic, local only, cloud only, …) with a real setting |
| F-2 | P1 | Simple commands ("open Calculator") answered without a model |
| F-3 | P1 | Cost estimate for providers other than Anthropic; per-task token limit |
| F-4 | P2 | OpenAI-compatible provider adapter (covers LM Studio, llama.cpp, DeepSeek) |
| F-5 | P2 | Outside MCP servers; first integrations |
| F-6 | P2 | Automation triggers beyond time (files, apps, system), rules, history |
| F-7 | P2 | Memory: encrypted backup, expiry, project memory |
| F-8 | P2 | Dry-run mode for computer control |
| F-9 | P3 | Workflow builder, Linux installer, phone pairing, macOS |

### Performance

Numbers are in `PERFORMANCE_BASELINE.md`.

| ID | Pri | Finding |
|---|---|---|
| P-1 | P1 | Memory at rest about 880 to 950 MB (6 Electron processes) against a 350 MB goal |
| P-2 | P2 | First paint about 3.3 s after the main process starts against a 3 s goal |
| P-3 | P1 | The classic UI fetches four font families from `fonts.gstatic.com` at start: a network call on every launch and broken type when offline |

### Quality

| ID | Pri | Finding |
|---|---|---|
| Q-1 | P2 | No coverage measurement in any suite |
| Q-2 | P2 | No end-to-end UI test beyond scripted smoke runs; no lint step in CI |
| Q-3 | P2 | Many features are TESTED but never seen working live (list in `OPEN_QUESTIONS.md`) |

## Consolidation audit, 9 Dec 2026, commit acd6f94

### File manifest

Made by the manifest auditor for the consolidation phase. `git rev-parse HEAD` gave `acd6f9493a2b…` (the baseline), and the working tree was clean at the start. Other agents changed files while this audit ran (`electron/main.js`, `electron/preload.js`, among others). For that reason:
- the scanner read every file from git (`git show acd6f94:<path>`);
- every line cited from `main.js` was checked again against the acd6f94 blob;
- the other files that were read by hand had no change in the working tree.

**Output:** `docs/audit/manifest-acd6f94.csv`, one row per tracked file, columns `path,class,area,lines,tested,depth,notes`.

**Scope.** `git ls-tree -r --name-only acd6f94` lists **1,328 files**, not the ~1,225 the brief expected. All 1,328 are in the manifest.

**Method.**
- Classes come from three sources: the per-file appendix of `SOURCE_PROVENANCE.md`, the origin notes in file headers (`Ported from the owner's … repo`), and file-type rules (media, lockfile, docs, benchmark output).
- `SOURCE_PROVENANCE.md` was measured at `e64eab8` (604 files). Its classes were carried over as they are; this audit did not measure them again.
- A file the provenance audit lists as `REFERENCE_*` stays vendor-derived, however much it has changed since.
- Line counts are newline counts of the blob. Binary files have no count.
- `tested`:
  - `yes`: a test file imports or requires the file. This was found by resolving every `require`/`import`/`from … import` in the tree, including `path.join(__dirname, …)` requires, Python sibling modules and `sys.path` scripts.
  - `indirect`: a test names the file's path or module name as a string, for example through a stand-in loader.
  - `no`: neither.
  - Coverage reached only through other modules is not counted, and no coverage tool was run.
- Unused files: a reachability walk over the same import graph. It started from these entry points:
  - `electron/main.js` and `electron/preload.js`;
  - `src/renderer/index.html` and the Vite config;
  - `jarvis-voice/server.py`, `jarvis-computer/runner.py` and `wake_word_bg.py`;
  - `dist/index.html`;
  - the phone page and its service worker;
  - the extension's scripts;
  - every script under `tools/`.
- Every file the walk did not reach was then grepped by name across the whole tree.
- The scanner scripts are kept outside the repo (scratchpad `scan.js`, `reach.js`, `gen.js`) and are not part of this commit. Test suites were not run again for this manifest; the lead's figures in the brief stand.

**How deep each file was read (column `depth`). Be careful with the word "reviewed".**

| Depth | Files | What it means |
|---|---:|---|
| full | 16 | The whole file was read. The security-boundary files were `url-guard.js`, `path-guard.js`, `signin-gate.js`, `frame-guard.js`, `process-policy.js`, `static-server.js`, `main/ipc/index.js`, `jarvis-computer/action_guard.py` and `i18n/index.ts`. The configs were `ci.yml`, `electron-builder.yml`, `.gitignore`, `.gitleaks.toml`, `cloud.json` and `tsconfig.json`, plus this document. |
| skim | 12 | Named ranges were read (listed in the row's notes). For example, `electron/main.js` was read at L1-60 and L610-760. |
| header | 965 | Only the file's opening doc comment was read, enough to state its purpose. Automated checks also ran on the whole file: size, TODO/FIXME, absolute user paths, model ids, duplicates and imports. **A problem inside the body of these files would not have been seen.** This covers all of `electron/`, `src/renderer/`, `jarvis-voice/`, `jarvis-computer/`, `tools/`, the tests, phone, extension, supabase and `dist/jv-*`. |
| none | 335 | Media, generated bundles, data files and docs. Nothing was read beyond type and size. |

**Counts by class** (blocked: 0. Every file could be put in a class, but see the depth caveat above).

| Area | reviewed | vendor-derived | generated | excluded | Lines (text files) |
|---|---:|---:|---:|---:|---:|
| electron main | 79 | 88 | – | – | 51,927 |
| preload | – | 1 | – | – | 2,303 |
| renderer new UI | 357 | 2 | – | – | 63,159 |
| classic UI (`dist/`, `dist-src/`, `videos/`) | 4 | 264 | 9 | 4 | 144,341 |
| engine (`jarvis-voice/`, `wake_word_bg.py`) | 47 | 41 | – | – | 35,547 |
| jarvis-computer | 11 | 5 | – | – | 7,096 |
| tests | 309 | 6 | – | – | 53,371 |
| tools | 21 | 5 | 8 | 2 | 79,909 (mostly benchmark JSON) |
| phone | 4 | – | – | 3 | 981 |
| extension | 7 | – | – | – | 729 |
| supabase | 5 | – | – | 1 | 428 |
| docs (`docs/`, `README.md`, `examples/`) | – | 1 | – | 35 | 5,398 |
| build (root config, `build/`, lockfile) | 4 | 1 | 1 | 3 | 6,902 |
| **Total** | **848** | **414** | **18** | **48** | |

- **Vendor-derived files.**
  - 392 are reference-vendor files by the provenance appendix: 50 `REFERENCE_UNCHANGED`, 319 `REFERENCE_MODIFIED` (including the 206 narration mp3s) and 23 `THIRD_PARTY`.
  - 22 are whole-file ports from the owner's repos (ERIX, red-hawk, Zoya, ai-os), marked in their headers. The brief allows these.
  - 15 more `reviewed` files carry part of a port or an idea from an owner repo. They are noted per row.
  - No file names a third-party reference repo (Mark-*, AI-Assistant-for-Computer) as its origin. `git grep` at acd6f94 found those names only in `docs/`.
- **Generated:** the 7 `dist/assets` chunks and 2 `dist-src` de-obfuscated copies (vendor build output), `pnpm-lock.yaml`, and 8 voice files under `tools/`: the 7 benchmark results and the `check-voice.py` output.

**Unused files** (reachability walk plus a whole-tree grep by name):

| File | Status |
|---|---|
| `dist/audio-processor-worklet.js` | **Unused.** No file in the tree names it, not even the classic bundle. Only `docs/SOURCE_PROVENANCE.md` mentions it. Finding MA-02. |
| `jarvis-computer/overlay_hud.py`, `esc_guard.py` | Not imported, but in use: `computer-overlay.js` starts `overlay_hud.py` as its own process, and `overlay_hud.py` imports `esc_guard.py`. |
| `jarvis-computer/bench/*` (4), `tools/voice-bench/*.py` (4) | Manual benchmarks, run by hand. Not in `package.json` or CI. |
| `tools/check-voice.py`, `narration-check.py`, `gen-voice.py`, `make-logo.py`, `pack-phone.js` | Manual scripts. Nothing calls them and they are not in `package.json` or CI. Keep them only while the narration and phone hosting need them. |
| `src/renderer/services/stubs/daily-js.ts` | Used through the Vite alias (`vite.config.mts` L23), not through an import. |
| `src/renderer/features/awareness/fakeIpc.ts` | A test helper: only tests import it. It sits under `features/`, not under `test/`. |

All media under `dist/`, `build/`, `phone/` and `videos/` is named by at least one other file. This was checked by basename for every non-narration asset. The 206 narration mp3s are named by pattern from the classic bundle and were not checked one by one.

**Test reach of source code.** These counts cover 599 non-test `.js/.ts/.tsx/.mts/.py` files outside `dist/`:
- 437 are imported by a test;
- 27 are named by a test as a string;
- 135 are reached by no test.

| Area | Not reached by a test, by name |
|---|---|
| electron main | 41. They include `shell-runner.js` (the `os_exec` runner), `facelock-core.js` and `facelock-manager.js`, `memory/normalize.js`, `memory/digest.js`, `memory/recall-agent.js`, `file-memory/*` (4), `visual-memory/*` (4), `world-feed.js`, `media-finder.js` and `desktop-presence-native.js`. |
| renderer new UI | 65. Mostly presentational components and CSS-side hooks. |
| engine | 4: `aim.py`, `life.py`, `loudness_guard.py`, `turns.py`. |
| jarvis-computer | 8: bench (3), `esc_guard.py`, `jarvis_overlay.py`, `linux_windows.py`, `portal_screenshot.py`, `x11_auth.py`. |
| tools, phone, extension | 14, 2, 1. |

The full list is the `tested=no` rows of the CSV.

**Automated checks that came back clean.**
- No `TODO`/`FIXME`/`XXX`/`HACK` comment exists in any tracked source file. The 11 hits in `honesty.py` are its `TODO` constant, not markers.
- Every absolute user path outside tests was read. Each is an example inside a comment or docstring, or a policy pattern. None is a live path.
- Not one file outside `docs/`, tests or the vendor bundle names a third-party reference repo.

### Findings (manifest)

Severity count: **Critical 0 · High 0 · Medium 2 · Low 7 · Info 4.**

The format follows the brief: ID · file path · line range · severity · root cause · user impact · proposed fix · acceptance criteria · verification result.

**MA-01 · Personal identifiers of the owner in tracked files · Medium**
- **Where:**
  - `tests/node/diagnostics.test.js` L55, L130, L137, L163: the owner's real e-mail address and first name, used as test data;
  - `tests/node/jv-polish-consistency.test.js` L23-33: the owner's Windows user name;
  - `dist/jv-polish.js` L480: a comment with the same user name;
  - `docs/SECURITY_REVIEW_ENGINE.md` L83-92: the same user name inside example paths of the form `C:\Users\<user>`.
- **Root cause:** real values were typed in as test data and examples.
- **User impact:** `SOURCE_PROVENANCE.md` §2 records that the repository is public. These identifiers are published, and they also stay in the pushed history.
- **Proposed fix:** replace them with placeholders (`user@example.com`, `Alex`, `C:\Users\<user>`). The `.md` file belongs to the security-review owner. Whether to rewrite history is the owner's decision.
- **Acceptance criteria:** `git grep -i` for the e-mail, the first name used in the tests and the Windows user name returns nothing outside history.
- **Verification:** Open. Found with `git grep -n -i` at acd6f94.

**MA-02 · Unused vendor file · Low**
- **Where:** `dist/audio-processor-worklet.js` (whole file, 1,218 bytes, `REFERENCE_UNCHANGED`).
- **Root cause:** a reference asset was left behind when the bundle stopped loading it.
- **User impact:** none at run time. It is reference-vendor material that ships for no use.
- **Proposed fix:** delete it, after the owner agrees (this audit does not delete).
- **Acceptance criteria:** the file is gone, `pnpm ui:build` passes, and a smoke boot is clean.
- **Verification:** Open. `git grep -n audio-processor-worklet acd6f94` hits only `docs/SOURCE_PROVENANCE.md` L132 and L297.

**MA-03 · Per-feature string tables duplicate the shared i18n tables · Low**
- **Where:** 25 files in `src/renderer/features/**/{strings,*Strings}.ts`, listed per row in the CSV. The lookup is at `features/mail/strings.ts` L140-145 and the same pattern is in the others.
- **Root cause:** each feature first shipped its own English and Bangla table. The shared `i18n/en.ts`, `en-screens.ts`, `bn.ts` and `bn-screens.ts` later took the same keys, and the feature lookup prefers them (`if (key in english) return t(...)`).
- **Size:** 1,181 of 1,346 English keys in those files are also in the shared tables. That text, and its Bangla twin, is never shown. Whether the two copies' wording has already drifted apart was not checked.
- **User impact:** none today. An editor who changes the feature copy sees no change, which slows fixes and hides wording drift.
- **Proposed fix:** drop the keys that are in the shared tables from the feature files, and keep only the 165 that are not (mostly in `billing`, `awareness` and `feedback`).
- **Acceptance criteria:** the duplicate count is 0; `tsc`, `ui:test` and `i18n.test.ts` pass.
- **Verification:** Open. Measured with a key comparison (grep of `'key':` lines) at acd6f94.

**MA-04 · Legacy model id hard-coded outside the model catalogue · Low**
- **Where:** `electron/main.js` L1195 (`fetch-dashboard-data`) and `electron/main/ipc/system-handlers.js` L352 (web search through the stored Gemini key).
- **Root cause:** these paths predate `web-search.js`'s model ladder and `jarvis_voice/model_catalog.py`.
- **User impact:** both break when Google retires `gemini-2.5-flash`, and the user can neither see nor change the choice.
- **Proposed fix:** route both through the same ladder or catalogue that `web-search.js` uses (L36-48), or remove them if the classic dashboard no longer calls them.
- **Acceptance criteria:** no literal model id is left in those two places, and a test covers the chosen route.
- **Verification:** Open. The lines were read.

**MA-05 · Media streams without an error listener in the page server · Low**
- **Where:** `electron/services/static-server.js` L120 and L141.
- **Root cause:** only the non-media branch (L174) listens for the read stream's `error`.
- **User impact:** if a media file cannot be read after `stat` (removed, locked, or a directory with a media extension), the error becomes an uncaught exception. `electron/main.js` L146 logs it, and the HTTP response is never ended, so the player hangs.
- **Proposed fix:** add the same `stream.on('error', …)` listener that L174 has.
- **Acceptance criteria:** a unit test that removes the file between `stat` and the read gets a closed response and no uncaught exception.
- **Verification:** Not verified. Found by reading; not reproduced.

**MA-06 · Stale references in comments and headers · Info**
- **Where:**
  - `electron/main.js` L9-13 says there is no Supabase, sign-in or telemetry and no Vite source. `cloud-account.js`, `events.js`, `billing.js` and `src/renderer` all exist.
  - `electron/services/frame-guard.js` L6 and `visual-page-capture.js` L22 point at `src/lib/visual/frame.ts`.
  - `tools/patch-bundle.js` L3 says to run after `tools/rebrand.js`.
  - `electron/services/voice-runtime.js` L7, `jarvis-voice/server.py` L360 and `jarvis-voice/requirements.txt` L1 name `scripts/setup-voice-runtime.js`.
  - `jarvis-voice/characters/*.toml` L1 name `src/config/soul-config.ts`.
- **Root cause:** files were moved or removed, or the comments were inherited from the reference app.
- **User impact:** none. Readers are misled.
- **Proposed fix:** point the comments at the current files (`tools/setup-runtimes.js`, `src/renderer/features/visual/VisualFrame.tsx`, …) or delete them.
- **Acceptance criteria:** each named path exists at the fixing commit.
- **Verification:** Open. `git cat-file -e` reports all four named files missing at acd6f94.

**MA-07 · Claude Code CLI text carried word for word, not recorded as a source · Low**
- **Where:** `electron/services/file-memory/official.js` L1-12 (header, and the text below it) and `file-memory/rules.js`.
- **Root cause:** the reference app copied Anthropic's Claude Code CLI 2.1.318 "# Memory" instructions and limits. `SOURCE_PROVENANCE.md` records both files only as `REFERENCE_UNCHANGED` and does not name this second-level source.
- **User impact:** none at run time. It is a licensing and attribution gap.
- **Proposed fix:** the licensing auditor records the source and its terms in `LICENSING_AND_ATTRIBUTION.md` and `THIRD_PARTY_NOTICES.md`.
- **Acceptance criteria:** both files are listed there with their source.
- **Verification:** Open.

**MA-08 · Files over 1,500 lines · Info**
- **Source:**
  - `jarvis_voice/agent.py` 3,778;
  - `voice-beta-manager.js` 3,073;
  - `preload.js` 2,303;
  - `main.js` 1,807;
  - `config.py` 1,751;
  - `lean.py` 1,665;
  - `overlay_hud.py` 1,560;
  - `src/renderer/styles/app.css` 6,710, with 8 `polish-*.css` override files on top.
- **Data:** `i18n/en.ts` 2,662 and `i18n/bn.ts` 2,631 are string tables and acceptable. The benchmark JSON files run to 34,986 lines.
- **Generated:** `pnpm-lock.yaml` and the bundles.
- This extends A-2. **Proposed fix:** split them along the existing section headers, outside this phase. **Verification:** Open.

**MA-09 · Byte-identical duplicates · Low**
- **Where:**
  - `tools/voice-bench/results/tts-latest.{json,md}` equal `tts-20261207-181141.{json,md}` (two copies of 34,986 lines);
  - `build/icon.{ico,png}` equal `dist/icon.{ico,png}`;
  - `dist/logo.png` equals `phone/logo.png`, and `dist/logo_withoutbackground.png` equals `phone/emblem.png`;
  - 6 fonts in `dist/facelock/fonts/` equal their copies in `dist/onboarding/fonts/`.
- **Root cause:** files were copied instead of referenced, and the "latest" result is committed as a copy.
- **User impact:** a bigger repo and installer.
- **Proposed fix:** make `tts-latest` a pointer, or stop committing it. Share one font folder.
- **Acceptance criteria:** `git ls-tree -r` shows no duplicate blob hashes outside deliberate ones.
- **Verification:** Open. Found from `git ls-tree -r acd6f94` blob hashes.

**MA-10 · Python tests and benchmarks ship in the installer · Low**
- **Where:** `electron-builder.yml` L33-38.
- **Root cause:** `extraResources` copies `jarvis-voice/` and `jarvis-computer/` with only `__pycache__` filtered out.
- **User impact:** the installer carries:
  - `jarvis-voice/tests/` (81 files);
  - `jarvis-computer/tests/` (8) and `bench/` (4);
  - fixture text such as the owner's local checkout path in `test_safety.py` L225 and L298-317.
- **Proposed fix:** add `!tests/**` and `!bench/**` to both filters.
- **Acceptance criteria:** a built `release/win-unpacked/resources` has no `tests/` or `bench/` folders, and the engine still starts.
- **Verification:** Not verified. This was read from the config; no installer was built.

**MA-11 · Security-relevant modules that no test imports · Medium**
- **Where:**
  - `electron/services/shell-runner.js`: the `os_exec` runner, with a fallback to `cmd.exe`.
  - `electron/services/facelock-core.js`: the PIN and face-match maths. Its header (L3) names `facelock-core.test.js`, which is not in the repo.
  - `electron/services/facelock-manager.js`: `ipc-facelock.test.js` uses a stand-in manager instead of it.
- **Root cause:** these are reference-derived modules whose tests were never brought over.
- **User impact:** a regression in command execution or in Face Lock would pass CI.
- **Proposed fix:** add node tests:
  - shell-runner: argument passing through the environment, the cmd fallback rule and timeout tree-kill;
  - facelock-core: PIN hash and verify, lockout, template match threshold.
- **Acceptance criteria:** both files show `tested=yes` in a re-run of this manifest, and the new tests pass on Windows and Linux CI.
- **Verification:** Open.

**MA-12 · Third-party local paths inside vendor audio metadata · Info**
- **Where:** 10 of the 16 `dist/audio/*.wav` files.
- **Root cause:** the reference vendor's audio tool wrote a Windows path under `C:\Users\<user>` into the file metadata. That user is not the owner.
- **User impact:** none. These are vendor-derived files and already fall under the `SOURCE_PROVENANCE.md` §2.G replacement.
- **Proposed fix:** none beyond replacing them.
- **Verification:** Open. Found with `git grep -a`.

**MA-13 · File counts have moved since the earlier audits · Info**
- **Where:** `docs/SOURCE_PROVENANCE.md` (604 files at `e64eab8`) and this document's "Size" section (844 at `f1226bc`), against 1,328 at acd6f94.
- **Root cause:** since `e64eab8`, 733 files were added (the new UI, the ports, tests) and 9 were deleted (`git diff --diff-filter=D e64eab8 acd6f94`).
- **User impact:** none. Provenance figures for files added after `e64eab8` are not measured. For those 733 files this manifest rests on header origin notes and the type rules only.
- **Proposed fix:** the provenance owner runs the comparison again at acd6f94.
- **Verification:** Open.
