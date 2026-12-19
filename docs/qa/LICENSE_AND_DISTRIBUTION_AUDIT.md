# Licence and Distribution Audit (final QA mission, DRAFT)

Status: **draft, discovery only.** Written 19 Dec 2026 on branch `qa` at commit `6507845` (equal to `origin/main` on that date). No application code was changed, nothing was deleted, nothing was built or run except the read-only checks named below. This is an engineering record, not legal advice.

Scope note: wave 2 of the desktop agent and the Roamies items are being built in other worktrees and are **not on this branch**. Desktop-agent wave 1 (`a33ce49`, `965f2d5`) and the People fixes (`fff4232`) are merged here and are covered. Anything those later merges add must be re-checked against this document.

## 0. How to read this

Status per dependency group:

| Status | Meaning here |
|---|---|
| **PASS** | Licence known from a file or metadata read on this branch, permits closed commercial redistribution, and what it requires is already met by what ships today. |
| **FAIL** | Licence known, but what ships today does not meet it (usually: notice, licence text or source offer missing), or the item contradicts a commercial release on its face. Fixable by engineering. |
| **BLOCKED** | Needs a human decision (owner) or a lawyer before it can be PASS or FAIL. Not cleared. |
| **N/A** | Not shipped in any installer from this branch (build or test tool, or not yet built). |

Rule used: nothing is PASS without evidence read on this branch or a dated record in the repository whose evidence is named. Where the only evidence is an earlier audit, that is said.

Sources read: `package.json`, `pnpm-lock.yaml` through `docs/sbom/*.cdx.json`, `electron-builder.yml`, `jarvis-voice/requirements.txt` and `.lock.txt`, `jarvis-computer/requirements.txt`, `requirements-nodeps.txt` and `.lock.txt`, `tools/sbom.js`, `tools/setup-runtimes.js`, `tools/fetch-offline-models.js`, `tools/check-package.js`, `tools/prepare-dist.js`, `tools/gen-voice.py`, `tools/make-logo.py`, `android/app/build.gradle.kts`, `docs/LICENSING_AND_ATTRIBUTION.md` (LIC-xx, R-xx), `docs/THIRD_PARTY_NOTICES.md`, `docs/SOURCE_PROVENANCE.md` (PROV-xx), `docs/NEXT_LEVEL_PLAN.md`, `docs/ROAMIES_IDEAS_PLAN.md`, `research_notes/Jarvis vision name and gaps/github_gitlab_projects.md`, and the runtimes present in this worktree (`voice-runtime`, `computer-runtime`, `wake-runtime`, `python-runtime`, `node_modules`).

Checks run on this branch (all read-only):

- `node tools/sbom.js --check` → "SBOMs match the lock files" (exit 0). The SBOM licence counts in this document come from the committed `docs/sbom/*.cdx.json`, summarised by a throwaway script kept outside the repository.
- File listings and `grep -a` on the runtimes for `claude.exe`, `av.libs/*x264*`/`*x265*`, `speech_recognition/flac-*`, `mouseinfo`, `pymsgbox`, `espeak_Initialize` in `_sherpa_onnx.cp311-win_amd64.pyd`, and the model folders.
- `git ls-files` for every font, image, sound, video and model file.

Not done: no installer was built (`LICENSING_AND_ATTRIBUTION.md` LIC-15 is still open), so "ships" below means "matched by `electron-builder.yml` `files` / `extraResources`", not "seen inside a built installer". The provenance comparison (`tools/provenance/stand-in.js`) was **not re-run** at `6507845`; its last figures are for `edb84bb`.

## 1. Headline

**No group can be cleared for distribution today.** The project is private by the owner's decision of 19 Dec 2026 (remediation plan, decision 5), so nothing below is a breach while nothing is given to anyone. For any release, these block first:

1. **Reference vendor's code and media** still in the tree and in pushed history (FAIL; BLOCKED on owner and lawyer). 363 of 1,645 files at `edb84bb`; not re-measured at `6507845`.
2. **No licence texts, notices or source offers in the installer** (FAIL). `electron-builder.yml`, `tools/prepare-dist.js` and `tools/check-package.js` contain no licence step (grep for `licen`/`notice` finds nothing). Affects every group.
3. **Anthropic's proprietary `claude.exe`** (342,408,352 bytes) inside the shipped voice runtime (BLOCKED, lawyer).
4. **GPL code in shipped runtimes**: espeak-ng linked into sherpa-onnx, x264/x265 in PyAV, FLAC executables, `mouseinfo`, `pymsgbox` (FAIL as shipped; reach of GPL is BLOCKED, lawyer).
5. **Speech models with research-only or unclear training-data terms**: Piper Lessac (English voice), GigaSpeech wake-word model (BLOCKED, lawyer).
6. **The name "Jarvis" / "J.A.R.V.I.S."** (BLOCKED, trademark lawyer). See section 6.

## 2. Project-level items

| # | Item | Evidence on this branch | Distribution risk | Status |
|---|---|---|---|---|
| P-1 | Project licence | `package.json` `"license": "UNLICENSED"`; no `LICENSE`, `NOTICE` or `COPYING` file is tracked (`git ls-files`, only `phone/vendor/supabase-js-2.120.1.LICENSE.txt` exists). | None while private. Any licence could cover only the original files (`LICENSING_AND_ATTRIBUTION.md` section 1). | **BLOCKED** (owner; private by decision 5) |
| P-2 | Reference vendor's code, prompts, personas | `SOURCE_PROVENANCE.md` section 0 at `edb84bb`: 19 byte-identical and 344 modified/derived files (69 `electron/services/`, 13 `electron/main/`, `preload.js`, 36 engine modules, prompts, `characterPresets.ts`, `package.json`). Commits since (`edb84bb..6507845`, 24 commits: remediation wave 1, desktop agent wave 1, People fixes) were **not** compared. | Cannot be licensed or sold by the owner at all. | **FAIL** for any release; clearing it is **BLOCKED** (replacement or written vendor permission; lawyer) |
| P-3 | Same material in pushed git history | `SOURCE_PROVENANCE.md` 0.7: every remote branch known on the PC contains port commit `6e16a03`. Repository visibility not checked here either. | If the GitHub repository is public, the vendor's material is already distributed regardless of decision 5. | **BLOCKED** (owner must confirm visibility; history rewrite is an owner decision) |
| P-4 | Product name, brand, identifiers | `productName: Jarvis`, `appId: com.jarvis.desktop` (`electron-builder.yml`); `'app.brand': 'J.A.R.V.I.S.'` (`src/renderer/i18n/en.ts` line 7); Android `applicationId = "com.jarvis.companion"`; Chrome extension folder `jarvis-chrome`; orb credited to an "Ultron" design (`src/renderer/features/home/orbScene.ts` lines 4-5). | Trademark, see section 6. | **BLOCKED** (trademark lawyer) |

## 3. Runtime dependency groups

### 3.1 JavaScript and Electron

| # | Group | How it ships | Licences (from `docs/sbom/node.cdx.json`, scope `required`, 228 of 576) | Distribution risk | Status |
|---|---|---|---|---|---|
| J-1 | npm production tree (`package.json` `dependencies`, 17 direct) | `app.asar` (`files: electron/**`, `package.json`; electron-builder packs production `node_modules`) | 164 MIT, 15 BSD-3-Clause, 12 Apache-2.0, 10 ISC, 8 BSD-2-Clause, 2 BlueOak-1.0.0, 2 0BSD, 1 each Python-2.0, BSD (`duck` 0.1.12, via `mammoth`), MIT AND Zlib (`pako`), MPL-2.0 (`web-push` 3.6.7), MIT OR GPL-3.0-or-later (`jszip` 3.10.2, MIT can be chosen). 9 with no licence: all `@napi-rs/canvas-*` platform binaries (Android, macOS, Linux; not installed on Windows); their parent `canvas` 0.1.80 is MIT. No GPL-only, AGPL, SSPL or non-commercial package. `buffers` (no licence) is gone since `exceljs` was removed (15 Dec). | Every licence permits closed commercial use, but every one needs its notice and none ships. `screenshot-desktop` 1.15.8 (MIT) ships no licence file, so its text must be supplied. On a Linux or macOS build an `@napi-rs/canvas-*` binary is installed with no licence in its metadata (not verified upstream). | **FAIL** (notices missing; LIC-03) |
| J-2 | `web-push` 3.6.7 (MPL-2.0) | `app.asar` | MPL-2.0, file-level copyleft; used unmodified | Notice and source-availability statement for MPL files only. | **FAIL** until notice ships (otherwise compatible) |
| J-3 | Interface bundle (`dist/next`, built by Vite from `src/renderer`) | `files: dist/**`. Built files are not tracked; on this worktree `dist/next/assets/` holds 6 JS/CSS chunks and 4 Orbitron font files | React 18.3.1, React DOM, scheduler (MIT); three.js 0.170.0 (MIT); `@pipecat-ai/client-js` 1.18.0 (BSD-2-Clause, **no licence file in the package**, checked in `node_modules`); `@pipecat-ai/small-webrtc-transport` 1.11.4 (BSD-2-Clause); `@mediapipe/tasks-vision` 0.10.35 (Apache-2.0, **no licence or NOTICE file in the package**); `@fontsource/orbitron` 5.3.1 (OFL-1.1); rxjs (Apache-2.0), tslib (0BSD) and other transitive MIT packages | The build drops licence comments: `grep -rlE "Copyright|@license" dist/next/assets` finds nothing. Two packages give the distributor no text to copy. | **FAIL** (notices missing; LIC-03) |
| J-4 | Electron 45.6.0 with Chromium 156.0.8078.114, Node.js, `ffmpeg.dll` | Installer binary | MIT (Electron), BSD-3-Clause and many others (Chromium), LGPL-2.1-or-later (FFmpeg) | electron-builder places `LICENSE.electron.txt` and `LICENSES.chromium.html` beside the executable: seen in the 3 Dec installer (LIC-15 note), and both source files are present in `node_modules/electron/dist/` on this branch. Not seen in a build from `6507845`. Whether Electron's `ffmpeg.dll` carries patent-encumbered decoders was **not verified**. | **PASS** for Electron's own notices (evidence: 3 Dec installer plus files present today); codec question **BLOCKED** (lawyer, low priority) |
| J-5 | Native npm modules: `better-sqlite3` 13.2.0 (MIT, SQLite public domain inside), `@jitsi/robotjs` 0.6.24 (MIT) | `app.asar` with `asarUnpack: **/*.node` | MIT / public domain | Notice only. | **FAIL** until notice ships (part of J-1) |
| J-6 | Phone page Supabase client `phone/vendor/supabase-js-2.120.1.umd.js` | `files: phone/**` and the hosted copy (`tools/pack-phone.js`) | MIT; licence text kept beside it (`supabase-js-2.120.1.LICENSE.txt`); sha256 pinned and both checked by `tests/node/devices-phone-page.test.js` | None beyond the notice, which ships. | **PASS** |
| J-7 | Phone page font `phone/orbitron-700.woff2` | `phone/**` and the hosted copy | OFL-1.1 (byte-identical to `@fontsource/orbitron`, `SOURCE_PROVENANCE.md` 0.2) | OFL requires the licence text with the font; no OFL file is in `phone/`. | **FAIL** (OFL text missing) |
| J-8 | npm devDependencies used only to build and test (348 entries, scope `excluded`) | Not shipped; `tools/check-package.js` fails a build whose `app.asar` holds one | Mixed, includes MPL-2.0 `lightningcss` and WTFPL items (9 Dec record) | None for the product. | **N/A** |

### 3.2 Python runtimes

All three venvs are copied whole by `extraResources` (`voice-runtime`, `computer-runtime`, `wake-runtime`), and CPython by `release/stage/python-runtime`.

| # | Group | How it ships | Licences (from `docs/sbom/python-*.cdx.json` and files on disk) | Distribution risk | Status |
|---|---|---|---|---|---|
| Y-1 | Voice engine packages (`jarvis-voice/requirements.txt`, fully pinned `==`, lock with hashes) | `resources/voice-runtime/venv` | 110 entries. Mostly MIT, BSD, Apache-2.0, PSF. MPL-2.0: `certifi`. LGPL: `num2words` 0.5.14 (LGPL, version unstated), `soxr` 1.0.0 (LGPL-2.1-or-later). Apache-2.0 packages that ship a `NOTICE` (`aiofiles`, `propcache`, `requests`, `wait_for2`, `yarl`; 9 Dec record) | Notices, Apache NOTICE files and LGPL texts plus source offer missing. | **FAIL** (notices; LIC-03, LIC-11) |
| Y-2 | `claude-agent-sdk` 0.2.178 with `_bundled/claude.exe` | `voice-runtime/venv/Lib/site-packages/claude_agent_sdk/_bundled/claude.exe`, 342,408,352 bytes, present in this worktree | Wrapper MIT; the binary is Anthropic's proprietary Claude Code under Anthropic's terms | Redistribution of a proprietary binary under terms not checked; branding and sign-in rules of the Agent SDK. | **BLOCKED** (lawyer; LIC-02). Engineering alternative: leave `_bundled/` out of the packaged venv |
| Y-3 | espeak-ng inside sherpa-onnx 1.13.8 (pinned 1.x on purpose) | `sherpa_onnx/lib/_sherpa_onnx.cp311-win_amd64.pyd`: `espeak_Initialize` present (grep, 19 Dec, this worktree) | GPL-3.0-or-later code linked in-process; sherpa-onnx itself Apache-2.0 | GPL text and source offer missing; whether GPL reaches the whole voice engine process is a legal question. | **FAIL** as shipped; reach **BLOCKED** (lawyer; LIC-04) |
| Y-4 | PyAV 17.1.0 FFmpeg build (`av.libs/`) | present: `avcodec-62`, ..., `libx264-165-*.dll`, `libx265-*.dll`, `libmp3lame`, `libiconv`, `libopencore-amr*`, `libvpx`, `libopus`, `libdav1d`, `libSvtAv1Enc`, `libwebp*`, GCC runtime | FFmpeg LGPL-3.0-or-later; x264 and x265 GPL-2.0-or-later; LAME and libiconv LGPL; rest BSD/MIT/Apache; GCC runtime GPL-3.0 with Runtime Library Exception | GPL encoders shipped for an audio-only use (via `aiortc`); codec patent pools; LGPL source offers. | **FAIL** as shipped (LIC-06); patents **BLOCKED** (lawyer) |
| Y-5 | Other LGPL natives: `libsndfile_x64.dll` (soundfile), libsoxr (soxr), libiconv inside lxml 6.2.1 | voice-runtime | LGPL-2.1-or-later | Replaceable (separate DLLs or open-source extension), so compatible with a closed app if texts and source offer ship. | **FAIL** until texts and offer ship (LIC-11) |
| Y-6 | Computer sidecar packages | `resources/computer-runtime/venv` | 55 SBOM entries (lock); 6 without licence are all for other systems (marker `linux`, `darwin`, `emscripten`; "installed-here: no"). GPL: `mouseinfo` 0.1.3 (GPLv3+), `pymsgbox` 2.0.1 (classifier GPLv3+). MPL-2.0: `certifi`; MPL-2.0 AND MIT: `tqdm`. `gui-agents` 0.3.2 Apache-2.0 by classifier only (no licence field) | GPL packages pulled in by `pyautogui`, not called by the sidecar (9 Dec record). **Install is not locked:** `tools/setup-runtimes.js` line 169 installs `jarvis-computer/requirements.txt`, which still uses `>=` ranges; the lock (`requirements.lock.txt`, new since `edb84bb`) is used by the SBOM, not by the installer of the runtime. So a rebuilt runtime can differ from the SBOM. The runtime here was built 1 Dec (`computer-runtime/runtime.json`). | **FAIL** (GPL packages shipped; LIC-07; install not pinned) |
| Y-7 | Wake-word runtime: `SpeechRecognition` 3.17.0, `PyAudio` 0.2.14 (PortAudio inside), plus `pip`, `setuptools`, `wheel`, `packaging`, `typing_extensions` | `resources/wake-runtime/venv`; no requirements file or lock (SBOM from the installed venv) | BSD-3-Clause, MIT, PSF; inside SpeechRecognition: `flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64`, `flac-mac` (GPL-2.0-or-later, all four present) and `pocketsphinx-data` (BSD-style per the library) | GPL FLAC executables (three for other systems) with no source offer. `wake_word_bg.py` line 607 calls `recognize_google`, the library's built-in Google key, which the library marks for personal or testing use. | **FAIL** (FLAC notice and offer; LIC-12); Google key use **BLOCKED** (lawyer or remove) |
| Y-8 | CPython 3.11.16 (python-build-standalone via `uv`) with OpenSSL 3.5.8, SQLite 3.53.1, zlib 1.3.2, expat 2.8.3, mpdecimal 2.5.1, Tcl/Tk 8.6, MSVC runtime DLLs | `resources/python-runtime` (`python-runtime/python/LICENSE.txt` present on disk) | PSF-2.0, Apache-2.0, public domain, Zlib, MIT, BSD-2-Clause, TCL; MSVC redistributable terms. SBOM marks these licences as "upstream project licence (not read from a file)" | CPython's own `LICENSE.txt` travels with the folder; the bundled libraries' texts are not collected. | **FAIL** until the bundled libraries' texts ship (low effort) |
| Y-9 | Python dev tools (`requirements-dev.txt`, coverage, pip-audit) | Excluded by `extraResources` filters and failed by `tools/check-package.js` | n/a | None. | **N/A** |

### 3.3 Models and data

`tools/fetch-offline-models.js` downloads every voice model from the `k2-fsa/sherpa-onnx` GitHub releases and checks a pinned sha256 for each. The People models are left out of the installer by two filter entries in `electron-builder.yml` (checked by `tests/node/people-models-not-shipped.test.js`).

| # | Model | Ships? | Licence (where read) | Distribution risk | Status |
|---|---|---|---|---|---|
| M-1 | Whisper base and small (sherpa-onnx int8) | yes, `voice-runtime/models/offline/` | MIT upstream; no licence file beside the export | Licence text must be added. | **FAIL** (text missing; LIC-14) |
| M-2 | Silero VAD v5 (two copies: models folder and inside the Pipecat wheel) | yes | MIT upstream; no file beside the model | as M-1 | **FAIL** (text missing) |
| M-3 | Pipecat Smart Turn v3.2 (`smart-turn-v3.2-cpu.onnx`) | yes, inside the Pipecat wheel | BSD-2-Clause (repo, Hugging Face card, package metadata; 15 Dec record). Training data licence not named | Notice; training data unknown but low risk on the record. | **FAIL** until notice ships; data terms **BLOCKED** (low) |
| M-4 | Piper `en_US-lessac-medium` (English offline voice) | yes | Weights: none stated in `MODEL_CARD`. Data: Lessac Blizzard 2013, research only, excludes commercial use | Plain case the data licence forbids for a paid product. | **BLOCKED** (lawyer; LIC-05). Engineering default: replace before any paid build |
| M-5 | Mimic 3 Bengali `bn/multi_low` | yes | CC BY-SA 4.0 (upstream repo and OpenSLR 37), CMU Indic permissive notice (read 15 Dec); no licence file beside the export | Attribution and share-alike on the voice and adaptations. | **FAIL** (attribution and licence missing); share-alike reach **BLOCKED** (lawyer) |
| M-6 | espeak-ng data inside both VITS voices | yes (`espeak-ng-data/` in both folders, present) | GPL-3.0-or-later | GPL text and source offer. | **FAIL** as shipped (part of Y-3) |
| M-7 | sherpa-onnx KWS Zipformer 3.3M (GigaSpeech) | yes | Apache-2.0 in its README; trained on GigaSpeech XL, terms not retrieved | Possible non-commercial restriction carried by training data. | **BLOCKED** (lawyer; LIC-10) |
| M-8 | 3D-Speaker CAM++ speaker print | **no** (filtered out; present on this PC) | Apache-2.0 by model card; training data not named | n/a while filtered. | **N/A** today; **BLOCKED** before it may ship (LIC-16, LIC-17) |
| M-9 | pyannote segmentation 3.0 | **no** (filtered out; present on this PC) | MIT (record, second-hand text); training sets include research-only MSDWild | n/a while filtered. | **N/A** today; **BLOCKED** before it may ship (LIC-18 to LIC-20) |
| M-10 | MediaPipe Face Landmarker (`dist/facelock/face_landmarker.task`), Hand Landmarker (`dist/mediapipe/hand_landmarker.task`) | yes, loaded by `services/face/mesh.ts` and `features/gesture/tracker.ts` | Apache-2.0 per MediaPipe docs; no file beside them; not hash-matched to upstream. They came with the reference's package (`SOURCE_PROVENANCE.md` 0.6) | Weak record; Apache text and notice required. | **FAIL** (text missing; provenance unverified) |
| M-11 | MediaPipe WASM (`dist/mediapipe/wasm/*`) | yes | Apache-2.0; byte-identical to `@mediapipe/tasks-vision` 0.10.35 (9 Dec check) | Apache text required; the npm package ships none. | **FAIL** (text missing) |
| M-12 | SFace (`dist/facelock/sface.onnx`) and ONNX Runtime Web (`ort.wasm.bundle.min.js`, `ort-wasm-simd-threaded.wasm`) | yes, loaded by `services/face/engine.ts` | SFace Apache-2.0 (OpenCV Zoo, read 3 Dec); ONNX Runtime MIT. Neither hash-matched to upstream; came with the reference's package | as M-10 | **FAIL** (text missing; provenance unverified) |
| M-13 | Wake-word "hey jarvis" openWakeWord model (CC BY-NC-SA 4.0 per `reports/Jarvis vision name and gaps.md`) | **no** (no openWakeWord or Porcupine model in the tree; 9 Dec record, folder list above agrees) | n/a | Must not be added. | **N/A** |

### 3.4 Fonts, images, sounds, video (tracked files)

| # | Group | Files (tracked) | Loaded by code? (read, not run) | Licence / provenance | Status |
|---|---|---|---|---|---|
| F-1 | Barlow, Barlow Condensed | `dist/onboarding/fonts/` (7), `dist/facelock/fonts/` (4) | Barlow 400/500 and Barlow Condensed 500/600 from `dist/onboarding/fonts` are inlined by `electron/services/login-result-page.js`. The `dist/facelock/fonts/` copies and Barlow Condensed 300/400 are referenced by nothing found | OFL-1.1 upstream; came with the reference's package; OFL text not shipped | **FAIL** (OFL text missing; unused copies ship) |
| F-2 | JetBrains Mono | `dist/onboarding/fonts/` (2), `dist/facelock/fonts/` (2) | no reference found in `src`, `electron`, `phone`, `extensions` | OFL-1.1; OFL text not shipped | **FAIL** (OFL text missing; unused) |
| F-3 | Orbitron | `dist/next/assets/` (build output), `phone/orbitron-700.woff2` | yes (`src/renderer/main.tsx` lines 4-5; phone page) | OFL-1.1, "Copyright 2018 The Orbitron Project Authors" | **FAIL** (OFL text missing) |
| F-4 | Logo set: `build/icon.ico`, `build/icon.png`, `build/logo-source.webp`, `dist/icon.ico`, `dist/icon.png`, `dist/logo.png`, `dist/logo_withoutbackground.png`, `phone/logo.png`, `phone/emblem.png` | yes (installer icon, windows, login page, phone page) | `tools/make-logo.py` derives the set from `build/logo-source.webp`; the author and origin of that source picture are not recorded (UNKNOWN, PROV-06). If it was made with an image generator, that service's output terms apply | **BLOCKED** (owner must state origin) |
| F-5 | Tour narration `dist/tour/voice/*.mp3` (57) | yes (`src/renderer/features/explore/script.ts` line 80) | Recorded with Gemini TTS (`tools/gen-voice.py`); the spoken text is a translation of the reference's narration (REFERENCE_MODIFIED, `SOURCE_PROVENANCE.md` item F, PROV-02) | **FAIL** (reference-derived text, P-2); Gemini output terms **BLOCKED** (lawyer) |
| F-6 | Onboarding narration `dist/onboarding/voice/*.mp3` (149), pictures `dist/onboarding/memory/*.webp` (5), music `dist/onboarding/music/onboarding-score.mp3` (1) | **no** code reference found (PROV-09, re-checked by grep on this branch) | narration as F-5; pictures and music byte-identical to the reference, no licence | **FAIL** (reference material shipped by `files: dist/**` while unused; PROV-09) |
| F-7 | Videos `videos/*.mp4` (6) | no code loads them by name; `electron/services/static-server.js` keeps a generic `/videos/` route | byte-identical to the reference installer's videos; `videos/README.md` (itself reference-derived) says they were made with Gemini | **FAIL** (reference material shipped by `extraResources: videos`; PROV-07, PROV-09) |
| F-8 | Orb design (`src/renderer/features/home/orbScene.ts`) | yes | Owner's design file, "refactored from the Ultron orb by Sagar Tamang (MIT)"; the MIT copyright line and text were never read from upstream; the design file is not in the repository | **BLOCKED** (owner must supply source; LIC-09, PROV-06) |

### 3.5 Other components

| # | Group | Evidence | Status |
|---|---|---|---|
| O-1 | Own code that is not reference-derived (`ORIGINAL` class: 1,249 files at `edb84bb`) | `SOURCE_PROVENANCE.md` section 0 | Ownership not in question; no licence chosen (P-1). **BLOCKED** (owner) |
| O-2 | Desktop agent wave 1 (merged): Windows OCR through `combase.dll`; Tesseract only if already installed | `LICENSING_AND_ATTRIBUTION.md`, update of 19 Dec; `computer-runtime/runtime.json` says `"tesseract": false` | No new third-party code or model ships. **PASS** (nothing added) |
| O-3 | Chrome extension `extensions/jarvis-chrome` (7 files) | ORIGINAL in `SOURCE_PROVENANCE.md` 0.3; no vendored library among its files | Licence-clean on the record; carries the name (P-4). **PASS** for licences; name **BLOCKED** (section 6) |
| O-4 | Android companion (`android/`) | "protocol core and unit tests, no UI yet" (`be9b331`); nothing in `electron-builder.yml` ships it. Declared dependencies: AndroidX/Compose (Apache-2.0), kotlinx-coroutines (Apache-2.0), OkHttp 5.5.1 (Apache-2.0), `io.github.webrtc-sdk:android` 150.7871.10 (BSD-3-Clause plus WebRTC's bundled third-party licences, not read). `android/app/build.gradle.kts` `packaging.resources.excludes += setOf("META-INF/AL2.0", "META-INF/LGPL2.1")` strips two licence files from the APK. `gradle-wrapper.jar` is a build tool (Apache-2.0), not in the APK | **N/A** today. Before an APK is given out: an in-app licence screen must replace the stripped texts, and the WebRTC SDK's third-party list must be read |
| O-5 | Supabase SQL (`supabase/*.sql`) | Not in `files` or `extraResources` | **N/A** |
| O-6 | Ideas taken from other projects (FatihMakes repos, Roamies) | `EXTERNAL_REPOSITORY_AUDIT.md` (2 Dec): ideas only, no code. `ROAMIES_IDEAS_PLAN.md`: Roamies is AGPL-3.0, README only read, nothing built on this branch | **PASS** on the record for this branch; Roamies items must be re-checked when merged (clean-room rule in that plan) |

### 3.6 Online services (not shipped code, but terms bind a distributed product)

Listed for completeness from `LICENSING_AND_ATTRIBUTION.md` section 4; spot-checked on this branch where noted.

| Service | Evidence on this branch | Status |
|---|---|---|
| Google Web Speech via SpeechRecognition's built-in key | `wake_word_bg.py` line 607 | **BLOCKED** (lawyer, or remove for a release) |
| DuckDuckGo HTML results read by code | `jarvis-voice/jarvis_voice/research.py` line 450; `electron/services/media-finder.js` line 575 | **BLOCKED** (lawyer, or a licensed search API) |
| Gemini, Anthropic, OpenRouter, Groq (user's own keys) | per section 4 of the licensing doc | **BLOCKED** (terms review before sale) |
| Supabase, Google sign-in, Cloudflare Pages, Metered TURN | per section 4 | **BLOCKED** (terms, data-protection duties) |
| Google Fonts at run time | no `fonts.googleapis.com` or `fonts.gstatic.com` reference in `src`, `electron`, `phone`, `extensions`, `jarvis-voice`, `jarvis-computer` (grep on this branch) | **PASS** (the 3 Dec item went with the classic interface) |
| Remote script CDNs (`esm.sh`, `unpkg`, `jsdelivr`, `cdnjs`) | none found by the same grep; the phone page's Supabase client is vendored (J-6) | **PASS** |

## 4. Licence tooling on this branch

| Tool | What it does | Implementation status | Tested |
|---|---|---|---|
| `tools/sbom.js` (`pnpm sbom`, `pnpm sbom:check`) | CycloneDX 1.6 for npm, the three venvs and CPython; scopes shipped vs build-only | **Fully implemented** (code read; `--check` run, exit 0) | `tests/node/ci-config.test.js` (script names, CI step, SBOM content checks from line 160); CI runs `--check` |
| `tools/check-package.js` (`pnpm package:check`) | fails a build that ships dev tools | **Implemented but untested here** (needs a built `release/*-unpacked`; none was built) | test file not searched beyond the CI config |
| `tools/provenance/stand-in.js` | provenance re-run against git history | **Implemented**; last run on `edb84bb`, **not re-run** at `6507845` | no automated test found |
| Licence-text collection step (LIC-03) | would write `licenses/`, notices and source offers into the installer and fail on GPL/unknown licences | **Missing implementation** (grep: no `licen`/`notice` in `electron-builder.yml`, `tools/prepare-dist.js`, `tools/check-package.js`) | n/a |
| `tests/node/people-models-not-shipped.test.js` | keeps the two People models out of the installer filter | **Fully implemented** (config-level only) | yes; installer listing still pending (LIC-21) |
| `tests/node/devices-phone-page.test.js` | vendored Supabase client hash and its licence file travel with the phone page | **Fully implemented** | yes |

## 5. What a release needs, in order (engineering view)

1. Owner and lawyer: P-2 and P-3 (reference material, history, repository visibility).
2. Lawyer: Y-2 (`claude.exe`), Y-3/M-6 (espeak-ng reach), M-4 (Lessac), M-7 (GigaSpeech), Y-4 (codec patents), M-5 (share-alike), section 3.6 services, section 6 (name).
3. Engineering, no legal question: build the licence step (LIC-03) covering J-1 to J-5, J-7, Y-1, Y-4 to Y-8, M-1 to M-3, M-10 to M-12, F-1 to F-3; leave `mouseinfo`, `pymsgbox`, the non-Windows FLAC binaries and (after a test) the x264/x265 DLLs out of the packaged runtimes; make `tools/setup-runtimes.js` install the computer runtime from its lock; stop shipping unused media and fonts (F-1, F-2, F-6, F-7) after an owner decision.
4. Owner: F-4 logo origin, F-8 orb source, P-1 licence choice.
5. Build an installer from a clean checkout and list `resources/` and `app.asar` (LIC-15), then re-run this audit and `tools/provenance/stand-in.js`.

## 6. The name "Jarvis" (trademark) — BLOCKED for a lawyer

| Point | Evidence | Note |
|---|---|---|
| Marvel's US mark | `docs/NEXT_LEVEL_PLAN.md` line 239: US Reg. No. 4737881 for JARVIS, live, renewed 2025, covering "software for use as a voice controlled personal digital assistant" (read in the USPTO registry during the 14 Dec research). Jasper AI renamed from Jarvis in 2022 after a cease-and-desist. | Not re-read for this audit. Registries outside the US were not searched. |
| Other projects using the name | `research_notes/Jarvis vision name and gaps/github_gitlab_projects.md` line 39 records `EricTechPro/jarvis` as **AGPL-3.0** ("sees your screen, points, draws, clicks"), and `jgm-source/jarvis-opensource` as a fork of a FatihMakes MARK repository; `docs/NEXT_LEVEL_PLAN.md` records Stanford's OpenJarvis (Apache-2.0) under almost the same name. | Read from the research notes only; the repositories themselves were not opened for this audit, and whether the AGPL project is itself a fork was not established. Their copyright licences do not grant or restrict the name; the risk is confusion with existing products and Marvel's mark. **No code from any of them is in this branch on the record** (O-6), and none must be copied: AGPL code would oblige publishing the whole app. |
| Where the name is in the product | `productName: Jarvis`, `appId: com.jarvis.desktop`, Linux `maintainer: Jarvis`, `copyright: ${productName}` (`electron-builder.yml`); `package.json` `name`, `productName`, `author`; `'app.brand': 'J.A.R.V.I.S.'`; Android `com.jarvis.companion`; extension `jarvis-chrome`; `NS*UsageDescription` strings; the "Ultron" orb credit. Since 15 Dec the assistant's name is one setting (plan R9). | Rename is cheap for the assistant's name, but the installer brand and identifiers still say Jarvis. |
| Owner decision on file | 14 Dec 2026: "Jarvis" stays as the factory name, the customer can rename; a trademark lawyer's view before the first sale (`NEXT_LEVEL_PLAN.md` lines 239, 289). | Residual risk recorded there: shipping a paid voice assistant named Jarvis is use of the mark on the registered goods, and the rename option does not remove that. |

**Status: BLOCKED.** Nothing here can be cleared from the repository; it needs a trademark lawyer's opinion, filed in `docs/DECISIONS.md`, before any sale or public listing (app stores, Chrome Web Store, website).

## 7. Not verified in this draft

- Contents of an installer built from `6507845` (none built; LIC-15).
- Provenance figures after `edb84bb` (24 commits not compared).
- Upstream hashes of `sface.onnx`, `face_landmarker.task`, `hand_landmarker.task`, ONNX Runtime Web.
- Licences of the `@napi-rs/canvas-*` platform binaries a Linux or macOS build would install.
- Whether Electron's `ffmpeg.dll` includes patent-encumbered decoders.
- GigaSpeech, DIHARD III and CMU Indic terms; the publisher's LICENSE of pyannote segmentation 3.0.
- Gemini TTS output terms for the narration.
- Whether the GitHub repository is public.
- WebRTC Android SDK's bundled third-party licences.
