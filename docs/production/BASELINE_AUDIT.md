# Baseline audit (production readiness, mission 1)

Written 24 Dec 2026 on branch `production-readiness-final`, started from `main` at `a94bafd`. Read-only for source code:
only this file and [ARCHITECTURE_AUDIT.md](ARCHITECTURE_AUDIT.md) were added. Nothing in `docs/qa/` was changed; the
claims there are checked against the code below, not rewritten.

Rules followed: no packaged `Jarvis.exe`, no real profile, nothing read from `%APPDATA%\Jarvis`, no key printed, no
microphone or camera, no tool installed. Other agents were working in other worktrees at the same time, so `main` may
move after `a94bafd`; every finding here is as of that commit.

**Bottom line.** The code base is large, well tested and carefully guarded. Automated suites are green apart from two
timing-flaky tests. The product is **not releasable**: the blockers are legal (reference-derived material, trademark,
model terms), operational (no signing, no update channel, sign-in app in Testing mode, never installed on a clean PC)
and a few policy edges found here (sign-in gate fails open, installed-build smoke override). About a third of the
earlier QA claims checked are now stale, mostly because fixes landed after the QA was written.

---

## 1. Repository state

| Item | Value |
|---|---|
| Remote | `origin https://github.com/saimunprince/NEMESIS.git` |
| HEAD | `a94bafd` "ITACHI adoption plan: owner settled all remaining decisions as recommended" (= `origin/main` at fetch time) |
| This branch | `production-readiness-final` (local only, not pushed) |
| Working tree | clean at start. Note: a full vitest run rewrites `src/renderer/services/tools/__snapshots__/surface.test.ts.snap` (line endings only); restored with `git checkout` after the run |
| Commits on main | 599; 2,340 tracked files (src 749, tests 447, jarvis-voice 428, electron 360, docs 131, tools 78, android 45, jarvis-computer 31) |
| Stash | empty |

**Branches** (42 refs). Merged into `origin/main` (tip reachable): `main`, `aura-orb`, `bangla-english-and-fixes`,
`electron-45`, all 30 `worktree-agent-*` branches but one, and remote `linux-cosmic-apps`, `linux-fixes`,
`linux-production`. **Not merged:**

| Branch | Last commit | What it is |
|---|---|---|
| `local-history` | 1 Dec 2026, 12 commits ahead | old local history; review before any cleanup |
| `worktree-agent-ae4294fcf95fa7f7c` | 23 Dec, `9083d48` | memory clean-room stage 1 spec; superseded by the squashed `3ea66de` on main (memory note) |

**Recent merges on main:** `37af880` (engine-b clean-room), `20985f7` (memory), `ce7c9dd` (engine-a), `2c9f71f`
(services-b), `ce65d39` (stores), `806c88f` (ipc-misc), `3b8d61b` (services-a), `0cf1f5b`, `4670296`, `e6d0b42`,
`a08104e`, `82b3344`, `20308f0`, `e4e4188`. All nine clean-room groups are on main.

**Worktrees** (`git worktree list`, reported only, nothing removed): the main checkout `C:/ai-agent/NEMESIS` on `main`;
29 agent worktrees under `.claude/worktrees/` (4 locked, including this one; several are active agents of the current
round); and one outside the repo, `C:/Users/sanmu/.local/share/kilo/worktree-pool/nemesis-db5ec764e3dd/radical-cinnamon`
(detached at `ecb9f87`). Most agent worktrees point at commits already on main and can be removed once their agents
finish (needs the owner's permission prompt).

**Installer on disk:** `C:/ai-agent/NEMESIS/release/Jarvis-Setup-1.0.0.exe`, 371,552,699 bytes, 23 Dec 18:46. It
predates the 24 Dec clean-room merges, so it is **not** built from HEAD.

## 2. Manifests, build and CI

| Item | Finding | Evidence |
|---|---|---|
| App | `jarvis` 1.0.0, `UNLICENSED`, `main: electron/main.js`, CommonJS, pnpm 10.33.2 | `package.json` |
| Runtime deps (14) | robotjs, better-sqlite3 13.2.0, dotenv, js-yaml, mammoth, mime-types, pdf-parse, qrcode, screenshot-desktop, selfsigned, serialport 13, systeminformation, web-push, ws | `package.json` |
| Dev deps that ship | Electron 45.6.0; React 18.3, three 0.170, maplibre 6.23, mediapipe, pipecat client are bundled by Vite into the UI although listed as devDependencies | `package.json`; `tools/audit-shipped.js` handles this |
| Overrides | semver, tar, minimatch floors | `package.json` `pnpm.overrides` |
| Stale config | `pnpm-workspace.yaml` `allowBuilds` names `@google/genai`, `bytenode`, `protobufjs`: none is in `package.json` or `pnpm-lock.yaml` (0 matches) | `pnpm-workspace.yaml` |
| Scripts | `dist` (Windows NSIS), `dist:linux`, `dist:arch`, `dist:mac`, `smoke`, `test`, `ui:test`, `test:py`, `test:computer`, `test:all` (now includes tsc and vitest), `ipc:check`, `sbom:check`, `package:check`, `audit:deps`, `py:lock` | `package.json` |
| Builder | asar, fuses on, NSIS x64, Linux tar.gz + deb, Arch pacman, mac config; `publish: null`; no Windows signing | `electron-builder.yml:11-27,97-100,140-150` |
| Python | two engines with hashed locks: `jarvis-voice/requirements.lock.txt`, `jarvis-computer/requirements.lock.txt`; runtimes built by `tools/setup-runtimes.js` | |
| CI `ci.yml` | on PR and push to main: node (Windows: syntax, unit, IPC, tsc, vitest, build, lock/SBOM check, shipped audit **non-blocking**), python (Windows), linux (Ubuntu + xvfb), arch (container), package (Linux unpacked + `check-package`), smoke (Linux xvfb, throwaway profile), secrets (gitleaks) | `.github/workflows/ci.yml` |
| CI `macos.yml` | manual only (`workflow_dispatch`), macOS 14 Apple Silicon | `.github/workflows/macos.yml` |
| CI results | not checked: `gh` is not installed on this PC, so the last CI runs could not be read | |
| CI gaps | no Windows package build or smoke run (the shipping platform); the dependency audit does not fail the build; no Python CVE scan | |

## 3. Architecture overview

| Layer | What | Size |
|---|---|---|
| Electron main | `electron/main.js` (2,756 lines) + 146 service entries + 41 IPC handler files; platform layer `electron/platform/` | about 43.6k lines |
| Preload | `electron/preload.js`, allowlist of 437 channels | 490 lines |
| Renderer | React 18 + Vite, own page state, lazy pages, i18n en/bn | 482 non-test files |
| AI/voice engine | Python FastAPI on loopback (`jarvis-voice/server.py`), Pipecat voice, Claude Code CLI agent via `claude_agent_sdk`, providers Anthropic / OpenRouter / Gemini relay / Ollama / Groq / Jarvis Cloud | about 62.8k lines |
| Screen HUD | `jarvis-computer` (only the on-screen HUD and portal helpers now; agent screen control is in the engine) | 31 files |
| Wake word | `wake_word_bg.py`, offline sherpa KWS | 799 lines |
| Other | Chrome extension, GNOME wallpaper extension, phone PWA (`phone/`), Android app (`android/`), Supabase (`supabase/`), Arduino (`hardware/`) | |

Details per subsystem: ARCHITECTURE_AUDIT.md.

## 4. Working functionality (code path plus automated test)

Only items with both a code path and a passing test are listed; none of them has been seen on a real device at HEAD.

| Area | Evidence |
|---|---|
| Window and IPC security walls | sender check `electron/main.js:45-82`; allowlist = handlers (`check-ipc.js`: 437/437/0/0); `app-window-prefs.test.js`, `cleanroom-sa-frame-guard.test.js` |
| Encrypted key store, no plain-text fallback | `electron/services/key-store.js:214-236`; `key-store*.test.js` |
| Engine start, token auth, supervisor restart | `voice-beta-manager.js:550,598`; `server.py:237,256`; `supervisor.test.js` |
| Agent safety chain (deny list, taint, SA-04 upload question in all modes, power actions ask) | `jarvis-voice/jarvis_voice/agent.py:1796-1822`; `test_release_gates.py` |
| Provider fallback ladder and circuit breaker | `brain_ladder.py`, `provider_health.py`; their tests |
| Local-only mode (engine and wake word) | `local_only.py`, `electron/services/wake-local-only.js`; `test_local_only`, `wake-local-only.test.js` |
| Memory DB: migrations, quick check, damaged-file recovery, backups | `electron/services/memory/db.js:67-237`; `memory-migrations.test.js`, `memory-db-recovery.test.js` (on a `node:sqlite` stand-in) |
| Chat store with cap and archive | `electron/services/chat-store.js`; `chat-store.test.js` |
| Screen control off by default with a switch | `electron/services/voice-beta/config.js:225-229`; `screen-control-default.test.js` |
| Emergency stop (shortcut → engine stop-all → hands latched) | `emergency-stop.js`, `stop_all.py`; `emergency-stop.test.js`, `test_stop_all.py` |
| Delete all my data (local) | `electron/services/data-wipe.js`; `data-wipe.test.js` |
| Uninstall cleanup of scheduled tasks and Run values | `build/installer.nsh`; `installer-uninstall.test.js` (compiled, never run in a real uninstall) |
| Package content check (no dev tools, no Claude CLI) | `tools/check-package.js:317` |

## 5. Incomplete, abandoned, unreachable or wrongly wired

| Item | Kind | Evidence |
|---|---|---|
| Auto-update | half-built: verifier exists, no updater, no keys | `electron/services/update-signature.js:39` (`RELEASE_KEYS = []`), `electron-builder.yml:27` |
| "Ways that worked" (procedures) | flag with no app switch | `jarvis-voice/jarvis_voice/procedures.py:35` |
| Workflows | flag `False`, no setting anywhere | `jarvis-voice/jarvis_voice/config.py:244` |
| Skill saves through the app's confirm | env-only switch `JARVIS_SKILLS_VIA_APP=1` | `electron/services/voice-beta/config.js:651` |
| Meeting gesture check | env-only switch, default off | `electron/main.js:805-806` |
| Memory backup mirror | built, never wired (`mirrorRoot` not passed) | `electron/services/memory/service.js:155,561` |
| Emergency-stop `sidecar` target | dead: nothing wires it | `electron/services/emergency-stop.js:17,35` |
| Device requests of kind `computer` | always `not_supported` ("reserved in v1") | `electron/main.js:1182-1191` |
| `close-window` IPC channel | handler with no renderer caller | `electron/main.js:1045` |
| 124 allowlisted channels | never invoked by a literal string in `src/renderer` (some by variable); needs a caller audit | renderer scan |
| Recall retry I14, screen prefetch F14 | engine flags off, no app switch | `agent_gate.py:646`, `agent_voice.py:254` |
| `unchanged_claims`, `input_watch` | safety-relevant engine settings default `false` | `jarvis-voice/settings.toml:163,195` |
| `agent-browser` | named in project notes, not present in this repo | no match in `electron/`, `jarvis-voice/`, `package.json` |
| macOS | configured, never built or run; no engine hands on macOS | `electron-builder.yml:140`; `capabilities.js:175,264` |
| Clean-room leftovers | config group (requirements, settings.toml, server.py, preload.js, package.json, wake_word_bg.py), the `agent_*` sibling modules (PROV-08) and `command_rules.json` not yet rewritten; 6 rewritten files still over 8 % (library 16.6, visual service 10.5, photos 9.4, aim 25.2, ears 12.0, life 11.7) with a reword agent running | `docs/SOURCE_PROVENANCE.md` last update; `docs/cleanroom/*.md` |

## 6. Claim check against the code

Sources: `docs/qa/FINAL_QA_REPORT.md` (FQ), `docs/qa/KNOWN_LIMITATIONS.md` (KL), `docs/REMEDIATION_PLAN.md` (RP),
`docs/IPC_CHANNELS.md`. Labels: **FIXED** (the claimed fix is in the code), **VERIFIED** (the claim is still true as
written), **STILL OPEN** (the defect is still in the code or the item still needs an action), **STALE** (the document
says something the code no longer matches).

| # | Claim (source) | Label | Evidence at `a94bafd` |
|---|---|---|---|
| 1 | Verdict: "the fifth high is SA-04, owner must settle" (FQ §Verdict, §6 item 1) | STALE | fixed on the safe side: `agent.py:1809-1812` asks for every send, no Full trust check |
| 2 | QA-INV-02 / HS-05 fixed (FQ §5) | FIXED | `agent.py:1809-1822`; `test_release_gates.py` `UploadAlwaysAsks` |
| 3 | INS-01 never installed clean, upgraded or uninstalled (FQ) | STILL OPEN | installer of 23 Dec exists but predates HEAD; no clean-PC record |
| 4 | INS-02 Google sign-in app in Testing mode (FQ) | STILL OPEN | external setting; nothing in code can change it |
| 5 | LIC-REL-01 nothing cleared for distribution (FQ) | STILL OPEN | narrowed by the clean-room work; leftovers in section 5; no lawyer review |
| 6 | LIC-NAME no trademark view (FQ) | STILL OPEN | `package.json` `productName: Jarvis` |
| 7 | QA-INV-06 screen control off by default (FQ) | FIXED | `voice-beta/config.js:225-229` |
| 8 | QA-SEC-02 download folders count as outside content (FQ) | FIXED | `download-folders.js:12`, `taint.py:168-177` |
| 9 | QA-SEC-06 People guards personal channels (FQ) | FIXED | `main.js:67-70` → `identity/channel-rules.js:17` |
| 10 | QA-SEC-08 approve needs a real gesture (FQ) | FIXED | `main/ipc/voice-beta-handlers.js:38` (`approval-gesture`) |
| 11 | QA-SEC-10 meeting screen grant has no gesture check by default (FQ) | STILL OPEN | `main.js:805-806` (`JARVIS_MEETING_REQUIRE_GESTURE === '1'`) |
| 12 | UI-03 World brief stop before start (FQ) | FIXED | `voice-beta/world.js:75-101` |
| 13 | UI-04 Phone page starts only on press (FQ) | FIXED | `PhoneSection.tsx:26` |
| 14 | PS-02 chat store cap and archive (FQ) | FIXED | `chat-store.js:12,33`. Its test is timing-flaky (section 9) |
| 15 | PS-03 damaged memory DB restored from backup (FQ) | FIXED | `memory/db.js:221` `recoverDamagedDb` |
| 16 | PS-06 memory at rest above 350 MB (FQ) | STILL OPEN | not re-measured; no change that would fix it |
| 17 | HS-06 terminal quick command gated by People (FQ) | FIXED | `voice-beta/identity-quick.js:142-146` |
| 18 | INS-03 uninstall removes reminder tasks (FQ) | FIXED (code) | `build/installer.nsh:20-23`, wired `electron-builder.yml:192`; never run |
| 19 | INS-06 venv Python refused as bundled Python (FQ) | FIXED | `tools/setup-runtimes.js:167`, `tools/python-home.js:32` |
| 20 | INS-07 computer runtime from the hashed lock (FQ) | FIXED (detail stale) | now `pip sync --require-hashes` (`setup-runtimes.js:91`), not `uv pip install --no-deps` as FQ says |
| 21 | LIC-FREEFALL notice ships (FQ) | FIXED | `licenses/freefall-MIT.txt` |
| 22 | REL-PRIVACY drafted (FQ) | STILL OPEN | `docs/legal/*.md`, `site/legal/*.html` exist; placeholders, lawyer review and hosting open |
| 23 | QA-SEC-07 menu part (FQ) | FIXED | `main.js:2583` (`app-menu`) |
| 24 | HS-09 shutdown asks in Full trust (FQ) | FIXED | `agent.py` power-action branch; `test_release_gates.py:120` |
| 25 | QA-SEC-09 show saved key trusts the page confirm (FQ) | STILL OPEN | `main/ipc/key-reveal-handlers.js` (People gate only) |
| 26 | HS-07 workflows have no switch (FQ) | STILL OPEN | `config.py:244` |
| 27 | HS-11 typed PINs stay in chat history (FQ) | STILL OPEN | no masking in `chat-store.js` or `chatPersist.ts` |
| 28 | HS-12 skill saves skip the confirm (FQ) | STILL OPEN | `voice-beta/config.js:651` |
| 29 | QA-INV-04 no switch for "Ways that worked" (FQ) | STILL OPEN | `procedures.py:35` |
| 30 | QA-INV-05 reorder-tabs, screenshot, automation-status have no caller (FQ) | FIXED | the channels no longer exist (grep of `electron/`, `src/renderer`) |
| 31 | QA-INV-14 owner to decide on removing the old computer sidecar (FQ §6 item 11) | STALE | sidecar already removed (`CODE_CLEANUP_REPORT.md`); only the HUD uses `computer-runtime` |
| 32 | QA-INV-16 Problems keeps 400 chars of each request (FQ) | STILL OPEN | `problems.js:28` |
| 33 | Owner decisions §6 items 3, 4, 5, 8, 11, 12 still open (FQ) | STALE | all decided and built (QA-SEC-06, QA-SEC-02, QA-INV-06, UI-04, QA-INV-14, QA-SEC-07) |
| 34 | `npm audit` blocked by ENOLOCK; `pnpm audit --prod` 0 (FQ §4) | VERIFIED | re-run 24 Dec: same (section 8) |
| 35 | IPC `allowlist 433 · handled 433` (FQ §2) and 422 (`docs/IPC_CHANNELS.md:27`) | STALE | now 437 / 437 / 0 / 0 |
| 36 | Computer helper suite 698 tests (FQ §2) | STALE | 315 tests now (sidecar removed); run 24 Dec: 315 OK |
| 37 | Known failures on main: 2 GNOME Node tests, 2 Linux voice tests (FQ §2) | STALE | Node run 24 Dec has neither GNOME failure (section 9); voice suite not re-run |
| 38 | "No current installer" (KL 1.1) | STALE | installer of 23 Dec exists (still not from HEAD) |
| 39 | Installer carries a 342 MB Claude Code program, 893 MB (KL 1.4) | STALE | CLI no longer ships (`check-package.js:317`); installer 371 MB |
| 40 | Full trust does not ask before a send (KL 3a.1) | STALE | see row 2 |
| 41 | The user's own folders do not count as outside content (KL 3a.2) | VERIFIED | still true, by decision (row 8) |
| 42 | Data hidden in a URL or DNS name is not seen (KL 3a.3) | STILL OPEN | regex detection only (`safety.py:2355-2398`); not re-probed |
| 43 | People leaves mail, switches, chat list open (KL 3a.4) | STALE | row 9 |
| 44 | Approval answers come from the page (KL 3a.5) | STALE | still in-page, but bound to a real gesture (row 10) |
| 45 | Meeting screen grant without gesture (KL 3a.6) | STILL OPEN | row 11 |
| 46 | Default app menu unchanged (KL 3a.7) | STALE | row 23 |
| 47 | Shutdown runs with no question in Full trust (KL 3a.8) | STALE | row 24 (the PIN half is row 27) |
| 48 | "Ways that worked" has no switch (KL 3a.9) | STILL OPEN | row 29 |
| 49 | Opening Settings > Phone starts the server (KL 4.9) | STALE | row 13 |
| 50 | No licence texts in the installer except freefall (KL 5.3) | STALE | generated notices staged as `resources/licenses` (`electron-builder.yml`, `tools/gen-notices.js`; `check-package.js` fails without them) |
| 51 | No privacy policy, terms or EULA (KL 5.5) | STALE | drafts exist (row 22) |
| 52 | Memory v3→v4 never run on a real file (KL 4.4) | STILL OPEN | tests only, on a `node:sqlite` stand-in |
| 53 | Piper Lessac may not be sold (KL 4.5) | STILL OPEN | `offline_voice.py:1-24` still uses it |
| 54 | D01 phone page loads a library from esm.sh (RP) | FIXED | `phone/app.js` has no `https://` import; `phone/vendor/` |
| 55 | T01 `test:all` skips the UI tests (RP) | FIXED | `package.json` `test:all` runs tsc and vitest |
| 56 | DOC01 IPC count in docs matches the tree (RP) | STALE | `docs/IPC_CHANNELS.md` says 422, tree has 437 |

**Counts:** 56 claims checked. **FIXED 19**, **VERIFIED 2**, **STILL OPEN 18**, **STALE 17**.
No claimed fix was found to be missing from the code. The stale lines are in `KNOWN_LIMITATIONS.md` (10),
`FINAL_QA_REPORT.md` (6) and `IPC_CHANNELS.md` (1); they should be corrected in a later docs pass (this audit leaves
`docs/qa/` untouched as historical evidence).

## 7. Known bugs (found or confirmed in this audit)

| ID | Bug | Evidence | Severity |
|---|---|---|---|
| BL-01 | Sign-in gate opens when the account status cannot be read, against the owner's "login required" rule | `src/renderer/features/signin/logic.ts:43-50` | High (needs owner call) |
| BL-02 | `AXE_SMOKE` + `AXE_SMOKE_APP_CONFIG` override the server's payment config in an installed build | `electron/services/app-config.js:48-51` (no `isPackaged` check) | Medium |
| BL-03 | Wake word stopped without a tree kill; real interpreter can survive | `electron/main.js:868-873` | Medium |
| BL-04 | Emergency stop: one engine POST without retry; Chrome control not stopped | `emergency-stop.js:35-36`; `voice-beta/screen.js:84-104` | Medium |
| BL-05 | Delete all my data misses `axe` leftovers, Linux portal token, `JARVIS_DATA_DIR` folder, keychain entry | `data-wipe.js:43-55` | Medium |
| BL-06 | TOML syntax error in `settings.toml` reported as "the JSON could not be read" | `jarvis-voice/server.py:394-399`, `config.py:698-702` | Low |
| BL-07 | Past-chat delete/rename can overwrite a concurrent live save (from code, not reproduced) | `src/renderer/features/history/pastChats.ts:65-73,95-104` | Low |
| BL-08 | `learnedWake.timer` never cleared | `electron/main.js:2270,869` | Low |
| BL-09 | Window listener per media element never removed | `src/renderer/services/audioDevices.ts:87` | Low |
| BL-10 | Two timing-flaky tests (fail under load, pass alone) | `tests/node/chat-store.test.js:72-84` (20 ms wait); `src/renderer/features/people/voice.test.tsx:385` (5 s timeout) | Low (CI noise) |
| BL-11 | Full vitest run rewrites a committed snapshot's line endings | `src/renderer/services/tools/__snapshots__/surface.test.ts.snap` | Low |

## 8. Dependency risks

| Check | Command | Result |
|---|---|---|
| npm | `npm audit --omit=dev --json` | not possible: `ENOLOCK` (the project uses pnpm, no `package-lock.json`) |
| pnpm, production | `pnpm audit --prod --json` | 0 vulnerabilities, 137 dependencies |
| Shipped set incl. Vite-bundled dev deps | `node tools/audit-shipped.js --level high` | "pnpm audit: 0 findings; shipped (195 packages): 0" |
| Python voice engine | `.venv-dev/Scripts/pip-audit -r jarvis-voice/requirements.lock.txt --no-deps --disable-pip` (already installed in the dev venv) | **1 finding: pillow 13.0.0, CVE-2026-137940, no fixed version listed** |
| Python computer HUD | same for `jarvis-computer/requirements.lock.txt` | **same pillow finding** |

Other dependency risks:
- Native modules (`better-sqlite3` 13.2.0, `serialport`, `@jitsi/robotjs`) must be rebuilt per Electron ABI; memory
  tests do not use the real `better-sqlite3` (`tests/node/_memory-sqlite-shim.js`).
- The agent depends on the Claude Code CLI, fetched at run time on the user's yes; its redistribution terms are a
  licensing question (mission 4).
- Licence-sensitive runtime parts: sherpa-onnx with GPL espeak-ng, PyAV x264/x265 (stand-ins staged), model data terms
  (Piper Lessac LIC-05, People models LIC-16 to LIC-22). Filters exist in `electron-builder.yml:43-96`.
- CI runs the shipped audit with `continue-on-error: true` and has no Python CVE scan.

## 9. Test coverage (counts and the runs made today)

| Suite | Files | Tests | Run on 24 Dec | Result |
|---|---|---|---|---|
| Node (`tests/node/*.test.js`) | 356 | 3,949 top-level results | `node --test --test-reporter=dot "tests/node/*.test.js"` | 3,948 pass, **1 fail**: `chat-store.test.js` "PS-02 upsert refuses …" (timing). Re-run of that file alone: 9/9 pass |
| Renderer (vitest) | 204 | 2,241 | `node node_modules/vitest/vitest.mjs run --config src/renderer/vite.config.mts` (159 s) | 2,240 pass, **1 fail**: `features/people/voice.test.tsx:385` timed out at 5 s. Re-run of that file alone: 39/39 pass |
| Types | | | `node node_modules/typescript/bin/tsc -p src/renderer/tsconfig.json` | exit 0 |
| IPC contract | | | `node tools/check-ipc.js` | `allowlist 437 · handled 437 · owed 0 · unreachable 0` |
| Computer HUD (Python) | 16 | 315 | `node tools/run-py-tests.js computer` | Ran 315 tests in 44.9 s, OK |
| Voice engine (Python) | 252 | about 5,636 `def test_` | not run (about 6 minutes; other agents are using the CPU) | last recorded: engine-b merge, "voice OK" (memory note, 24 Dec) |
| Eval (scripted) | 182 scripts | | not run | last: FQ §2 |

Coverage gaps: no Windows package build or smoke run in CI; no real-device tests (by policy); memory DB tests on a
stand-in driver; no automated accessibility scan; voice suite not re-run at HEAD in this audit.

## 10. Technical debt

- `electron/main.js` is 2,756 lines and still holds 65 direct handlers, window setup, wake word and memory wiring.
- IPC input validation is hand-written per handler; 26 memory handlers pass raw payloads (`main/ipc/memory-handlers.js:91-117`).
- CSP keeps `'unsafe-inline'` scripts and `connect-src *` (`electron/main.js:711-734`).
- Duplicated window preferences (`main.js:443-453` vs `app-window-prefs.js`).
- `agent.py` re-exports five sibling modules for test patching; `providers.py` duplicates provider calls.
- Many tests pin source text (noted in `docs/cleanroom/services-b.md` work), which makes rewrites expensive.
- Stale comments and docs: `memory/db.js:21-22` (12.x), `preload.js:10`, `IPC_CHANNELS.md`, 17 stale QA lines (section 6).
- 29 leftover agent worktrees and 2 unmerged branches.

## 11. Security concerns (for mission 3)

| Concern | Evidence |
|---|---|
| Sign-in gate fail-open (BL-01); Face Lock fail-open by design (`useFaceLock.ts:16-17`) | renderer |
| Installed-build smoke override (BL-02); `AXE_LOCAL_EMAIL` read without a dev check (`main.js:413`, low) | main |
| SA-04 covers shell and screen typing only; regex detection; data in URLs/DNS not seen | `safety.py:2355-2414` |
| Meeting display-media grant without gesture by default (QA-SEC-10) | `main.js:805-806` |
| Show saved key trusts the page confirm (QA-SEC-09) | `key-reveal-handlers.js` |
| Typed PINs in chat history (HS-11); Problems keeps 400 chars (QA-INV-16) | `chat-store.js`, `problems.js:28` |
| Emergency stop gaps (BL-04); `input_watch` off by default | `settings.toml:163` |
| Pillow CVE in both Python runtimes | section 8 |
| `ipcRenderer.on` not allowlisted (documented choice) | `preload.js:485` |
| Unsigned installer, no update channel | `electron-builder.yml` |

## 12. Release blockers

| # | Blocker | Owner action? | Evidence |
|---|---|---|---|
| RB-1 | Reference-derived material still in the product and in pushed git history (config group, `agent_*` siblings, `command_rules.json`, 6 files over 8 %, logo/orb authorship unknown); no lawyer review | yes (lawyer) | `docs/SOURCE_PROVENANCE.md` §0.8-0.9 and last update |
| RB-2 | Third-party licence items: Claude Code CLI redistribution, GPL parts in runtimes, voice-model data terms (Piper Lessac), People models | yes (lawyer) | `LICENSING_AND_ATTRIBUTION.md`; KL 4.5 |
| RB-3 | Trademark view on "Jarvis" | yes (lawyer) | FQ LIC-NAME |
| RB-4 | Google sign-in app in Testing mode; legal pages need company details, review and hosting | yes | FQ INS-02, REL-PRIVACY |
| RB-5 | No code-signing certificate; no update channel (`publish: null`, empty release keys) | yes (certificate) | `electron-builder.yml:27,97-100`; `update-signature.js:39` |
| RB-6 | No installer built from HEAD; never installed on a clean PC, upgraded or uninstalled; no OS cell verified at HEAD | yes (second PC) | section 1; `PLATFORM_COMPATIBILITY_MATRIX.md` |
| RB-7 | No real-device evidence at HEAD for voice, wake word, push-to-talk, Face Lock, screen control, phone link | yes (hand tests) | KL section 3 |
| RB-8 | Sign-in gate fail-open conflicts with the login-required rule | yes (decide), then a small fix | BL-01 |
| RB-9 | Installed-build smoke override of payment config | no (small fix) | BL-02 |
| RB-10 | Pillow CVE in shipped Python runtimes | no (upgrade when a fix exists, or confirm not reachable) | section 8 |

Verdict for this baseline: **NOT READY** (RB-1 to RB-7 need the owner; RB-8 to RB-10 are engineering fixes for the
next missions).

---

## Round 3 baseline, 30 December 2026

Taken before any change of this round, on the Windows 11 dev PC.

| Item | Value |
|---|---|
| Branch at start | `cockpit-link`, clean working tree |
| HEAD | `6cbf5c2c` ("Cockpit: a page stands in its frame as soon as the frame has seated ...") |
| `main`, `origin/main`, `origin/cockpit-link` | all the same commit, `6cbf5c2c`: the cockpit (second interface, off by default) is on main |
| Remote | `origin` = github.com/saimunprince/NEMESIS (public: the Actions API answers without sign-in) |
| Work branch of this round | `production-readiness-r3`, made from `6cbf5c2c`; main is not touched |
| Node / pnpm here | Node 26.10 (CI uses Node 24; the reproductions below used Node 24.21), pnpm 10.33.2 |

### Claims of the earlier reports, checked against what runs

| Claim (29 and 30 December reports) | Checked | Result |
|---|---|---|
| Node suite 4650 tests, 4637 pass, 0 fail, 13 skipped | `node --test "tests/node/*.test.js"` on `6cbf5c2c` | True here: 4650 / 4637 / 0 / 13 |
| "CI: UNKNOWN ... the run on GitHub has not been read" | GitHub Actions API, runs for `6cbf5c2c` and the eleven before it | **Every run since 29 December failed.** Four jobs: Windows unit tests, voice-engine tests on Windows and on Arch, and the Windows installer job (in `pnpm install`). Ubuntu, the Linux package build, the Linux smoke run and the secret scan passed |
| "Every automated check passes" | same | True on the dev PC only. It did not hold on a clean machine: see CI_CD_FINAL_REPORT.md, round 3 |
| `outbound_guard` built, off by default | `settings.toml`, `config.py` | True at the start of this round (now on, see SECURITY_FINAL_AUDIT.md section 8) |
| No known code-level finding of Medium or higher left open without a fix | independent review this round | Not true: this round found one High and eleven Medium defects that the earlier rounds had missed (sections 8 and 9 of the security audit, and FINAL_TEST_REPORT.md) |

### What the baseline showed that the reports did not

1. The dev PC hid three kinds of failure: an Electron binary that is already installed, a temp folder
   without an 8.3 short name, and a user name without a space. A clean Windows runner has none of the
   three, and two of the resulting failures were real safety bugs, not test problems.
2. The job logs on GitHub need a sign-in, and no earlier round could read them, so "CI red" stayed
   undiagnosed for eleven days. The test runners now put the failing test names into the job's
   annotations, which are public.
3. Two "fixed" security findings of the first audit were only half fixed (SA-05: approvals could still
   be switched off from the page; connectors: the confirmation was a line the page itself echoed).
