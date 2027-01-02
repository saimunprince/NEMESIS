# Licensing and Provenance, Final Check (production readiness mission 4)

Date: 26 Dec 2026. Branch `production-readiness-final` at `7ea39b6` (main plus the security work), working tree. 637 commits, 2,394 tracked files.

This is an engineering record, **not legal advice and not a legal clearance**. Nothing below says that the product may be sold or published. Items marked **BLOCKED** stay blocked until the owner or a lawyer settles them. Earlier records this one builds on and does not repeat: `docs/SOURCE_PROVENANCE.md` (section 0 and the remeasure of 24 Dec), `docs/LICENSING_AND_ATTRIBUTION.md` (release-blocker list of 19 Dec), `docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md` (update of 23 Dec: what the installer no longer carries), `docs/THIRD_PARTY_NOTICES.md`, `docs/production/BASELINE_AUDIT.md`.

**Verdict.** The clean-room rewrite did what it was meant to do for the 29 files it covered: every one is now under 8 %. A full sweep of all tracked text files found **34 files at or over 8 %** against the reference. 3 are the known functional or boilerplate files, 11 are CSS, 1 is a third-party library, 12 are tests or repository tools that do not ship, and 7 are product code or prompt text that ships. One of those 7, `jarvis-voice/lean_prompt.md` (17.8 %, longest shared run 48 words), was not on any earlier list. The legal blockers stay: the reference material is still in the pushed git history, the name "Jarvis" has had no trademark check, the logo has no recorded author, the training-data terms of several models are unclear, and the terms for the Claude Code CLI download have not been reviewed by a lawyer.

## 1. Remeasure

### 1.1 Method

- `node tools/provenance/overlap.js --json` (the default set: three engine prompts, two character files, two prompt fixtures) against `6e16a03`: all seven at **0.0 %**, exit 0.
- That tool checks only its own seven files, so the full sweep was run with a new script, `tools/provenance/sweep.js`, which this commit adds. It uses the same measure as `overlap.js`: the share of a file's words that sit inside a run of 8 or more words found in the same order in the reference, product-name words made neutral. Under 8 % counts as background.
- Reference corpus: the 148 text files the 3 Dec audit classed REFERENCE_UNCHANGED, REFERENCE_MODIFIED or GENERATED (`SOURCE_PROVENANCE.md` Appendix B), read from git at `6e16a03` (or `e64eab8` where a path was missing there). This is the corpus of section 0.1 of that document: 1,252,107 distinct 8-word runs.
- Measured: 2,164 tracked text files (code, prompts, config, CSS, HTML, tests, tools; `docs/` left out; files under 20 words skipped).
- For each file the script reports: **same** (the same path in the corpus), **pair** (for the `voice-beta/` and `agent_*` splits, the two parent files taken together, as in the 24 Dec remeasure), **best** (the single corpus file that covers most of it) and **any** (all corpus files together). A file counts as at or over the line when max(same, pair, best) ≥ 8 %. The 24 Dec remeasure used only same and pair, plus a separate sweep for best, so this one is at least as strict.
- Only numbers were printed. To check what kind of match each file had, the script counted the shared segments and the longest one, and looked for whole segments in other current files. No reference text was printed or stored.
- Running it again: `node --max-old-space-size=8192 tools/provenance/sweep.js --min 8`. Two runs gave identical output for all 2,164 files.

### 1.2 The files the 24 Dec remeasure marked "still derived", now

All 29 (the 28 files over the line plus `command_rules.json`) are now **under 8 %**. Status: **changed from "still derived" to clean-room, below background.** "Now" is pair for the split files and same or best for the rest.

| File | 24 Dec | Now | Best single file | All corpus files together | Spec |
|---|---:|---:|---:|---:|---|
| `electron/services/voice-beta/files.js` | 87.5 % | 5.9 % | 5.9 % | 9.0 % | voice-beta |
| `jarvis-voice/jarvis_voice/agent_compact.py` | 85.2 % | 5.1 % | 5.1 % | 5.1 % | agent-parts |
| `electron/services/voice-beta/visual.js` | 84.0 % | 2.1 % | 2.1 % | 2.1 % | voice-beta |
| `jarvis-voice/jarvis_voice/agent_sdk.py` | 78.6 % | 4.0 % | 4.0 % | 4.0 % | agent-parts |
| `jarvis-voice/jarvis_voice/agent_stream.py` | 78.1 % | 7.1 % | 7.1 % | 7.4 % | agent-parts |
| `electron/services/voice-beta/world.js` | 72.9 % | 5.7 % | 5.7 % | 6.1 % | voice-beta |
| `electron/services/voice-beta/work.js` | 60.1 % | 3.2 % | 3.2 % | 3.2 % | voice-beta |
| `jarvis-voice/jarvis_voice/agent_labels.py` | 56.9 % | 5.6 % | 5.6 % | 5.6 % | agent-parts |
| `jarvis-voice/jarvis_voice/agent_config.py` | 54.1 % | 1.2 % | 1.2 % | 1.7 % | agent-parts |
| `jarvis-voice/jarvis_voice/agent_words.py` | 50.2 % | 5.6 % | 5.6 % | 6.3 % | agent-parts |
| `jarvis-voice/server.py` | 49.2 % | 7.1 % | 7.1 % | 7.7 % | server |
| `electron/services/voice-beta/shared.js` | 46.6 % | 3.6 % | 3.6 % | 3.6 % | voice-beta |
| `jarvis-voice/jarvis_voice/agent_runs.py` | 45.1 % | 6.2 % | 6.2 % | 6.2 % | agent-parts |
| `electron/services/voice-beta/providers.js` | 42.7 % | 3.4 % | 3.4 % | 3.4 % | voice-beta |
| `electron/services/voice-beta/runs.js` | 41.9 % | 1.7 % | 1.7 % | 1.7 % | voice-beta |
| `electron/preload.js` | 33.0 % | 1.1 % | 1.1 % | 1.1 % | preload |
| `jarvis-voice/jarvis_voice/agent_voice.py` | 30.2 % | 6.1 % | 6.1 % | 6.7 % | agent-parts |
| `electron/services/voice-beta/config.js` | 29.1 % | 7.0 % | 7.0 % | 7.0 % | voice-beta |
| `electron/services/voice-beta/screen.js` | 20.5 % | 4.3 % | 4.3 % | 5.1 % | voice-beta |
| `jarvis-voice/jarvis_voice/agent_gate.py` | 15.9 % | 6.4 % | 6.4 % | 6.9 % | agent-parts |
| `wake_word_bg.py` | 12.6 % | 0.7 % | 0.7 % | 2.0 % | wake-word |
| `electron/services/file-content-search.js` | 8.2 % | 5.8 % | 5.8 % | 5.8 % | extras |
| `jarvis-voice/jarvis_voice/command_rules.json` | 3.4 % | 1.0 % | 1.0 % | 1.0 % | command-rules |
| `electron/platform/adapters/macos/windows.js` | 73.7 % | 2.0 % | 2.0 % | 2.0 % | extras |
| `src/renderer/services/tools/labels.ts` | 37.2 % | 0.0 % | 0.0 % | 0.0 % | extras |
| `electron/services/identity/match.js` | 25.5 % | 7.0 % | 7.0 % | 8.0 % | extras |
| `jarvis-voice/jarvis_voice/agent_app_tools.py` | 14.0 % | 2.5 % | 2.1 % | 2.5 % | agent-parts |
| `jarvis-voice/jarvis_voice/input_watch.py` | 12.7 % | 4.1 % | 4.1 % | 5.3 % | extras |
| `electron/services/memory/llm-direct.js` | 9.8 % | 6.0 % | 6.0 % | 6.6 % | extras |

Also under 8 %: `jarvis-voice/settings.toml` 2.9 %, `jarvis-voice/jarvis_voice/agent.py` 6.3 %, `electron/services/voice-beta-manager.js` 7.1 %. Of the 112 tracked files that share a path with a corpus file, only two are at or over 8 % by same-path (`jarvis-voice/requirements.txt`, `package.json`).

Close to the line. These files are under 8 % against every single reference file, but at 8 % or more when all reference files are counted together. There are 35 of them: 17 in `electron/services`, 9 in `jarvis_voice`, 6 in `src/renderer`, 3 elsewhere. The highest are `src/renderer/features/visual/HandPanel.tsx` (13.6 % all together, 7.9 % best), `tests/node/preload-high-risk.test.js` (11.8 / 6.3), `electron/services/memory/timefmt.js` (11.0 / 6.9), `login-result-page.js` (10.6 / 7.6) and `machine-id.js` (10.2 / 6.6). The 3 Dec rules flag this pattern but do not reclassify on it. Listed here for the lawyer, not treated as open.

### 1.3 Every file still at or over 8 %

34 files. "Ships" means the file is matched by `files` or `extraResources` in `electron-builder.yml`, or is built into `dist/next/` from `src/renderer`. "Longest run" is the longest shared stretch in words; short runs spread over a file point to common idioms, and long runs point to copied text.

**A. Product code or prompt text that ships: OPEN** (not rewritten here, as the mission rules say)

| File | Overlap | Against | Segments / longest run | Note |
|---|---:|---|---|---|
| `jarvis-voice/lean_prompt.md` | 17.8 % | old `jarvis-voice/prompt.md` | 4 / 48 words | **New finding.** The compact system prompt for small local models (written 3 Dec, last changed 7 Dec), loaded by `jarvis_voice/lean.py`. It was not among the prompts rewritten on 23 Dec. It needs the same clean-room rewrite as `prompt.md` and should be added to `tools/provenance/overlap.js` `FILES` |
| `src/renderer/services/tools/media.ts` | 13.4 % | reference renderer bundle | 6 / 19 | interface tool labels or descriptions |
| `src/renderer/services/tools/webSearch.ts` | 11.8 % | reference renderer bundle | 2 / 8 | short phrases |
| `src/renderer/services/tools/followUp.ts` | 10.7 % | reference renderer bundle | 2 / 17 | |
| `src/renderer/features/lane/strings.ts` | 9.6 % | reference renderer bundle | 10 / 16 | interface strings |
| `src/renderer/features/todos/quickDue.ts` | 8.3 % | reference renderer bundle | 6 / 48 | the 48-word run is half numbers (a date or number list), so it is likely functional |
| `electron/services/identity/schema.js` | 8.2 % | old `electron/services/memory/schema.js` | 4 / 11 | SQL schema idioms |
| `site/legal/index.html` | 9.3 % | reference renderer bundle | 1 / 20 | written by `tools/build-legal.js` (the same 20 words are in that tool); one short phrase. Ships as `resources/legal` |

The reference renderer bundle (`dist-src/index-jctDx1f9.deob.js` at `6e16a03`) also contains third-party libraries (React, Supabase JS, the markdown stack). A match against it is not proof of a match with the vendor's own code. Each `src/renderer` row needs a person to check it against the matched span (as the specs did) before it is reworded or closed as functional.

**B. Functional lists or boilerplate (known since 24 Dec, low risk, lawyer to confirm)**

| File | Overlap | Note |
|---|---:|---|
| `src/renderer/index.html` | 46.7 % | the standard 45-word Vite entry page; ships |
| `jarvis-voice/requirements.txt` | 36.8 % | the pinned package list (15 segments, mostly version numbers). **Does not ship** (`!requirements*.txt` filter); `requirements.lock.txt` is 0.0 % |
| `package.json` | 13.7 % | name, scripts and dependency pins; ships |

**C. CSS (judgement call of 3 Dec: common idioms; at most 12 shared words in a row)**

`src/renderer/styles/mydocs.css` 14.6 %, `chrome-control.css` 13.2 %, `people.css` 12.8 %, `connectors.css` 12.3 %, `self.css` 11.9 % (1 segment of 8 words), `viewswitch.css` 11.2 %, `features/cards/cards.css` 10.2 %, `styles/camera-look.css` 9.1 %, `explore.css` 8.7 %, `features/browser/browser.css` 8.6 %, `styles/problems.css` 8.3 %. All are compared with the reference stylesheet, and all ship in the interface bundle. Longest runs are 8 to 13 words. No rewrite planned; listed for the lawyer.

**D. Third-party, not reference work**

`phone/vendor/supabase-js-2.120.1.umd.js` 28.8 % against the reference renderer bundle. That bundle contained its own copy of Supabase JS. This file is the MIT npm release fetched on 19 Dec, with its sha256 pinned. Not a provenance finding.

**E. Tests and repository tools that do not ship: OPEN, low**

| File | Overlap | Against | Longest run | Note |
|---|---:|---|---:|---|
| `jarvis-voice/tests/fixtures/prompt_surface_posix.txt` | 11.5 % | old `jarvis_voice/config.py` | 110 | **Stale golden file.** The Windows copy (`prompt_surface_nt.txt`) was regenerated after the engine-b rewrite on 24 Dec and is 1.7 %. The POSIX copy was last written on 23 Dec and still holds prompt text from the old `config.py`: 218 of its matched 8-word runs, of which only 7 are found in any current engine file. Regenerate it on Linux or macOS (`test_prompt_surface.py` only checks the copy for the running OS) |
| `jarvis-voice/tests/test_echo_guard.py` | 9.1 % | reference renderer bundle | 62 | test sentences; some also occur in `lean_prompt.md` |
| `jarvis-voice/tests/test_tts_directions_any_language.py` | 12.4 % | old `tts_gemini.py` | 11 | |
| `tests/node/cleanroom-memory-config.test.js` | 23.1 % | old `memory/config.js` | 31 (20 of them numbers) | black-box test asserting configuration values: a contract |
| `tests/node/cleanroom-ipc-index.test.js` | 17.9 % | old `preload.js` | 38 | channel-name lists: interface names |
| `tests/node/cleanroom-memory-schema.test.js` | 12.3 % | old `memory/store.js` | 31 | table and column names |
| `tests/node/pillow-accepted-risk.test.js` | 9.7 % | `file-content-search.js` at `e64eab8` | 11 | |
| `tests/node/provenance-overlap.test.js` | 9.0 % | reference renderer bundle | 8 | |
| `tests/node/mcp-stdio-kill.test.js` | 8.6 % | old `file-memory/service.js` | 9 | |
| `tests/node/voice-beta-trim.test.js` | 8.2 % | old `file-memory/migrate.js` | 14 | |
| `tools/eval/lib/memory-save.js` | 8.4 % | old `memory/service.js` | 11 | evaluation tool |

Tests, test fixtures and `tools/` are outside the installer (`electron-builder.yml`). They are still in the repository and in any publication of it.

## 2. Original

Measured as "not found derived". This is not proof of authorship.

- **2,130 of the 2,164 measured text files** are under 8 % against the reference corpus by every measure in 1.1 (2,095 of them also under 8 % against all reference files together). That includes the whole of `electron/main.js`, `electron/services/` (apart from `identity/schema.js`), `electron/main/`, `electron/platform/`, the Python engine `jarvis-voice/jarvis_voice/`, `jarvis-computer/`, `wake_word_bg.py`, the three engine prompts, the character files and `characterPresets.ts`.
- The 15 clean-room groups in `docs/cleanroom/` (pilot, services-a, services-b, ipc-misc, stores, memory, engine-a, engine-b, command-rules, server, agent-parts, preload, extras, wake-word, voice-beta) are all done and measured under 8 %.
- Taken from other projects under licence (third-party, section 3): parts of 11 engine files from freefall (MIT, notice shipped in `licenses/freefall-MIT.txt`).
- Ports from the owner's own repositories (zoya, ERIX, ai-os, red-hawk). Authorship rests on git identity only (PROV-05), and ERIX and red-hawk contain FatihMakes code (PROV-03). **Needs owner confirmation**, unchanged.
- No tracked audio or video is left. The only images are the logo set (UNKNOWN, PROV-06) and two macOS tray images, which are drawn by code in `tools/make-logo.py`.

## 3. Third-party (with licence)

Sources read on disk on 26 Dec: `node_modules/*/package.json` (567 packages in `node_modules/.pnpm`); `METADATA` of every `.dist-info` in `voice-runtime/venv`, `computer-runtime/venv`, `wake-runtime/venv` and `python-runtime`; and `node tools/gen-notices.js --list` (the generator of the shipped notices), which lists the 352 components that ship: 195 npm, 120 voice, 17 computer, 19 wake, 1 interpreter. No network was used.

### 3.1 npm, direct dependencies

| Package | Version | Licence | Ships |
|---|---|---|---|
| @jitsi/robotjs | 0.6.24 | MIT | app.asar |
| better-sqlite3 | 13.2.0 | MIT (SQLite inside: public domain) | app.asar |
| dotenv | 17.4.2 | BSD-2-Clause | app.asar |
| js-yaml | 4.3.3 | MIT | app.asar |
| mammoth | 1.13.0 | BSD-2-Clause (brings `jszip`, MIT OR GPL-3.0-or-later: used under MIT) | app.asar |
| mime-types | 3.0.2 | MIT | app.asar |
| pdf-parse | 2.4.5 | Apache-2.0 (brings `pdfjs-dist` 5.4.296 Apache-2.0, `@napi-rs/canvas` 0.1.80 MIT) | app.asar |
| qrcode | 1.5.4 | MIT | app.asar |
| screenshot-desktop | 1.15.8 | MIT (no licence file in the package) | app.asar |
| selfsigned | 5.5.0 | MIT | app.asar |
| serialport | 13.0.0 | MIT | app.asar |
| systeminformation | 5.33.31 | MIT | app.asar |
| web-push | 3.6.7 | **MPL-2.0** (file-level copyleft; used unmodified, so only the notice is owed) | app.asar |
| ws | 8.23.4 | MIT | app.asar |
| electron | 45.6.0 | MIT; Chromium (BSD-3-Clause and others, `LICENSES.chromium.html`); `ffmpeg.dll` **LGPL-2.1-or-later** | runtime |
| react, react-dom | 18.3.1 | MIT | interface bundle |
| three | 0.170.0 | MIT | interface bundle |
| maplibre-gl | 6.23.0 | BSD-3-Clause (map libraries ISC, BSD, MIT) | interface bundle |
| @mediapipe/tasks-vision | 0.10.35 | Apache-2.0 (no licence file in the package) | interface bundle and `dist/mediapipe/wasm` |
| @pipecat-ai/client-js, @pipecat-ai/small-webrtc-transport | 1.18.0, 1.11.4 | BSD-2-Clause (client-js has no licence file) | interface bundle |
| @fontsource/orbitron | 5.3.1 | OFL-1.1 | interface bundle |
| Build and test only (not shipped): @electron/fuses, @electron/rebuild, @testing-library/*, @types/*, @vitejs/plugin-react, @vitest/coverage-v8, cross-env, electron-builder, jsdom, vite, vitest | | MIT | no |
| typescript | 7.0.2 | Apache-2.0 | no |

Whole npm tree (567 packages, shipped or not): no GPL-only, AGPL, LGPL, SSPL, BUSL, non-commercial or unlicensed package. The one GPL mention is `jszip` 3.10.2 (MIT OR GPL-3.0-or-later; MIT applies). Nine `@napi-rs/canvas-*` platform packages that are not installed on Windows carry no licence string in the lock. Their parent is MIT, and the generated notices take the licence from each installed package's own `package.json`.

### 3.2 Python, direct dependencies (voice engine, `jarvis-voice/requirements.txt`)

All 108 direct entries were read from the voice venv. The 5 `pyobjc-*` entries are for macOS only and are not installed here; upstream they are MIT, which was not verified on disk.

- **Permissive**: aiofiles, aiosignal, distro, flatbuffers, frozenlist, google-api-core, google-auth, google-cloud-speech, google-cloud-texttospeech, google-crc32c, google-genai, googleapis-common-protos, grpcio, grpcio-status, multidict, openai, opentelemetry-api, propcache, proto-plus, pyopenssl, python-multipart, requests, tenacity, wait-for2 and yarl are Apache-2.0. aiohttp is Apache-2.0 AND MIT, cryptography is Apache-2.0 OR BSD-3-Clause, packaging is Apache-2.0 OR BSD-2-Clause, and sniffio is MIT OR Apache-2.0. aioice, aiortc, av, click, httpcore, httpcore2, httpx, httpx2, idna, lxml, markdown, protobuf, pycparser, pylibsrtp, pypdf, python-dotenv, soundfile, sse-starlette, starlette, uvicorn and websockets are BSD-3-Clause. colorama and pyasn1-modules are BSD. pipecat-ai, pipecat-resampler, pyasn1 and xlsxwriter are BSD-2-Clause. dnspython is ISC. aiohappyeyeballs and typing-extensions are PSF-2.0, and pywin32 is PSF. pillow is MIT-CMU. cffi is MIT-0. numpy is BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0. All other entries are MIT: anthropic, annotated-*, anyio, attrs, charset-normalizer, **claude-agent-sdk** (the wrapper only, see 4.3), docopt, docstring-parser, et-xmlfile, fastapi, h11, h2, hpack, hyperframe, ifaddr, jiter, jsonschema*, loguru, loudness, mcp, mcp-types, onnxruntime, openpyxl, pydantic*, pyee, pyjwt, python-docx, python-pptx, pyyaml, referencing, rpds-py, sentencex, truststore, typing-inspection, urllib3 and win32-setctime.
- **MPL-2.0**: certifi (notice only, unmodified).
- **LGPL**: `num2words` 0.5.14 (LGPL, version not stated) and `soxr` 1.0.0 (LGPL-2.1-or-later). Both ship unmodified and replaceable, with an LGPL text and a source offer in the generated notices.
- **Apache-2.0, not shipped**: `sherpa-onnx` and `sherpa-onnx-core` 1.13.8 link GPL-3.0-or-later espeak-ng. They are left out by filter and installed on demand (offline speech pack).
- Computer HUD: numpy, pillow (BSD/MIT-CMU; FreeType inside under FTL). Wake runtime: SpeechRecognition 3.17.0 (BSD-3-Clause; its GPL FLAC programs are left out), PyAudio 0.2.14 (MIT, PortAudio MIT), typing_extensions (PSF-2.0), packaging, pip, setuptools, wheel.
- **New finding, LGPL-3.0**: `autocommand` 2.2.2, which **setuptools vendors** (`setuptools/_vendor/autocommand`, "License: LGPLv3") in all four runtimes. It is pure Python and unmodified, used only by setuptools' own vendored `jaraco.text` scripts, and never imported by the app. `gen-notices.js` already lists it. Added to `THIRD_PARTY_NOTICES.md` section 7. Simplest fix: leave `setuptools` (and `pip`, `wheel`) out of the shipped venvs if the engines do not need them at run time. That needs a test run first.

### 3.3 Bundled binaries (inside wheels and Electron)

As listed in `THIRD_PARTY_NOTICES.md` section 7, re-read against the installer filters:

| Binary | Licence | In the installer |
|---|---|---|
| Claude Code CLI (`claude_agent_sdk/_bundled/claude.exe`, 342 MB) | proprietary, Anthropic | **no** (filter). Downloaded on the user's consent from npm `@anthropic-ai/claude-code-<os>-<cpu>` 2.1.318, integrity pinned (`electron/services/addons/brain-cli.js`) |
| espeak-ng linked into sherpa-onnx | GPL-3.0-or-later | **no** (filter, on-demand pack) |
| x264, x265 in `av.libs` | GPL-2.0-or-later | **replaced on Windows** by stand-in DLLs (`tools/pe-stub.js`); **Linux and macOS PyAV wheels still carry them** (`check-package.js` notes it as open, LIC-06) |
| FLAC programs in SpeechRecognition | GPL-2.0-or-later | **no** (filter) |
| FFmpeg libraries, LAME, libiconv (av.libs), libiconv in lxml, libsndfile, libsoxr | LGPL | yes, as separate DLLs or extension modules, unmodified; LGPL section and source offer in the generated notices |
| GCC runtime, gfortran runtime | GPL-3.0 with the GCC Runtime Library Exception | yes; the exception allows it |
| dav1d, libvpx, libwebp, Opus, SVT-AV1, opencore-amr, libvpl, zlib, ONNX Runtime, PortAudio, libxml2/libxslt | BSD, Apache-2.0, MIT, Zlib | yes |
| CPython 3.11.16 (python-build-standalone) with OpenSSL, Tcl/Tk, SQLite, bzip2, libffi, zlib | PSF-2.0 and the bundled libraries' licences (`LICENSE.txt`) | yes |
| MSVC runtime (`vcruntime140*.dll`) | Microsoft redistributable terms | yes |

### 3.4 Models and data

| Model | Licence of the model | Training data terms | In the installer |
|---|---|---|---|
| MediaPipe Face Landmarker, Hand Landmarker (`dist/facelock`, `dist/mediapipe`) | Apache-2.0 (model documentation; no licence file beside them) | not named | yes. They came in the reference's package. The WASM pair was verified against `@mediapipe/tasks-vision` 0.10.35. The `.task` files were not hash-matched upstream |
| SFace (`dist/facelock/sface.onnx`) | Apache-2.0 (OpenCV Zoo) | not named | yes. Came in the reference's package; **not hash-matched upstream** |
| ONNX Runtime Web (`dist/facelock/ort*`) | MIT | n/a | yes, version not identified |
| Pipecat Smart Turn v3.2, Silero VAD copy (inside the pipecat wheel) | BSD-2-Clause, MIT | Smart Turn data not named | yes |
| Whisper base, Whisper small | MIT | OpenAI's (not public) | no: offline pack, on demand |
| Silero VAD v5 | MIT | | no: offline pack |
| Piper `en_US-lessac-medium` | MIT (per the pack card) | **Lessac Blizzard 2013: research only, commercial use excluded** | no: offline pack; terms shown before the user agrees |
| Mimic 3 Bengali `bn/multi_low` | **CC BY-SA 4.0** | OpenSLR 37 CC BY-SA 4.0, CMU Indic permissive | no: offline pack; attribution and share-alike shown |
| espeak-ng data (in both voices) | **GPL-3.0-or-later** | | no: offline pack |
| KWS Zipformer GigaSpeech 3.3M (wake word) | Apache-2.0 | **GigaSpeech: non-commercial research** (terms not read) | no: offline pack; terms shown |
| 3D-Speaker CAM++ (People: who is speaking) | Apache-2.0 (model card) | **not named** (LIC-16) | no: developer fetch only, filtered |
| pyannote segmentation 3.0 (meeting speakers) | MIT (Hugging Face record) | **mixed; MSDWild research only, REPERE separately licensed** (LIC-18) | no: developer fetch only, filtered |

### 3.5 Fonts, icons, images, sounds

- Fonts: Barlow and Barlow Condensed (`dist/onboarding/fonts`, 4 files, from the reference's package, upstream OFL-1.1), Orbitron (`@fontsource/orbitron` in the interface bundle; `phone/orbitron-700.woff2`, byte-identical to it). All OFL-1.1. The generated notices carry the OFL text. No OFL text sits beside the files in `dist/` or `phone/`, which is fine as long as the notices ship with the installer.
- Icons: no icon library in the dependencies. Interface icons are inline SVG in the source (measured as code above). The macOS tray images are drawn by `tools/make-logo.py`.
- Logo set: `build/icon.ico`, `build/icon.png` (both first committed in the port commit `6e16a03`; no byte match in the reference on 3 Dec), `build/icon.icns` (made from the source), `build/logo-source.webp`, `dist/icon.*`, `dist/logo_withoutbackground.png` = `phone/emblem.png`, `phone/logo.png`. **Author and licence not recorded (PROV-06): UNKNOWN.**
- Orb design (`src/renderer/features/home/orbScene.ts`): credited as "refactored from the Ultron orb by Sagar Tamang (MIT)". The upstream licence text and copyright line were never read (LIC-09).
- Sounds and video: none tracked. The reference narration, music, videos and interface sounds were deleted between 14 and 23 Dec. They remain in history (section 5).

### 3.6 NOTICE requirements

- `tools/gen-notices.js` (run by `prepare-dist.js`) writes `resources/licenses/THIRD_PARTY_NOTICES.txt`. It holds each shipped package's own LICENSE, COPYING and NOTICE files (which covers the Apache-2.0 NOTICE duty), the standard text for the 12 components that carry none, an LGPL section with the source offer, a NOT INCLUDED section, and the model, font and WASM licences. `tools/check-package.js` fails a package without that file, or with a shipped package the file does not name. `licenses/freefall-MIT.txt` ships beside it.
- Still owed in the notices once the owner settles the open items: the exact MIT notice for the orb (LIC-09) and the logo's terms (PROV-06).
- No installer has been built since these changes (LIC-15). So "ships" here means "matched by the build config", not "seen inside a built installer".

`docs/THIRD_PARTY_NOTICES.md` (the reviewed overview, not the shipped file) was missing some entries. Filled in this commit from metadata: maplibre-gl and its 18 map libraries, `autocommand` inside setuptools, the phone page's Orbitron copy and Supabase JS client, a note that the 3 Dec prebuilt bundle (section 2.2) is gone, and the current state of the unlicensed media line.

## 4. Unresolved

| # | Item | Status |
|---|---|---|
| U-1 | `jarvis-voice/lean_prompt.md` at 17.8 % (ships) | **OPEN**: clean-room rewrite needed; add it to `overlap.js` `FILES` |
| U-2 | Five `src/renderer` files at 8.3-13.4 %, `identity/schema.js` 8.2 %, `site/legal/index.html` 9.3 % (ship) | **OPEN**: check each against the matched span; reword, or record as functional |
| U-3 | Stale `prompt_surface_posix.txt` (11.5 %, not shipped) | **OPEN**: regenerate on Linux or macOS |
| U-4 | 11 tests and tools at 8-23 % (not shipped) | **OPEN, low**: most assert contracts (configuration values, channel and column names). Reword the prose parts if the repository is ever published |
| U-5 | 11 CSS files at 8.3-14.6 % | judgement call (common idioms); lawyer to confirm |
| U-6 | Functional files: `index.html`, `package.json`, `requirements.txt` | low risk; lawyer to confirm |
| U-7 | Logo set and orb design authorship (PROV-06, LIC-09) | **BLOCKED** (owner supplies the source and terms) |
| U-8 | Owner-repo ports' authorship and FatihMakes code (PROV-03, PROV-05); four third-party repositories never compared (PROV-04) | **BLOCKED** (owner) |
| U-9 | Reference material in pushed git history (section 5) | **BLOCKED** (history rewrite forbidden; owner and lawyer) |
| U-10 | `autocommand` (LGPL-3.0) inside setuptools in every shipped runtime | OPEN, low: notice is generated; consider leaving setuptools out |
| U-11 | x264/x265 inside the Linux and macOS PyAV wheels (LIC-06) | OPEN for any Linux or macOS release |
| U-12 | No installer built from current code; contents not seen (LIC-15) | OPEN |
| U-13 | `docs/legal/EULA.md` section 3 still says the software "includes ... speech and voice models". Since 23 Dec only the face, hand, turn-end and VAD models ship, and the speech models come on demand | OPEN, small wording fix for the owner or lawyer |

## 5. Git history

The removed derived code is **still in git history**. All 9 remote branches known on this PC (`origin/main`, `aura-orb`, `bangla-english-and-fixes`, `electron-45`, `linux-cosmic-apps`, `linux-fixes`, `linux-production`, `prf-security`, `production-readiness-final`) contain the port commit `6e16a03` (`git branch -r --contains 6e16a03`, 26 Dec). So every reference-derived file, recording and media file from before the clean-room rewrite can still be downloaded from the pushed history. The deleted narration and videos are included. History was **not rewritten** (forbidden by the mission rules and by the decision of 9 Dec). Whether the GitHub repository is public was not checked (the owner reported it public on 3 Dec). If it is, the material has already been distributed. Publishing the source, or giving anyone a clone, distributes that history. The only clean route is a new repository built from clean files, which is the owner's and a lawyer's call. The provenance tools (`stand-in.js`, `overlap.js`, `sweep.js`) need `6e16a03` and `e64eab8`, so a history rewrite would also end the method.

## 6. Distribution limits

What may and may not happen with the product today, on the record above:

- **Private use on the owner's own machines**: the decided state (19 Dec). No open-source licence duty is triggered.
- **Giving or selling the installer to anyone**: **BLOCKED**. Reasons: the name (6.1), the logo and orb authorship (U-7), U-1 and U-2 still open, no lawyer review of the residual overlap, model data terms for anything offered for download in a paid product, and no installer listing (U-12).
- **Publishing the repository**: **BLOCKED**. It would publish the git history (section 5), the not-shipped tests and fixtures in E, and `electron/cloud.json` identifiers (section 6 of `LICENSING_AND_ATTRIBUTION.md`).
- **Project licence**: none (`package.json` `UNLICENSED`, no `LICENSE` file). Any future licence can cover only original files.
- **Offline speech pack in a paid product**: the Lessac voice is for research only and GigaSpeech is for non-commercial research only. Showing the terms before download does not settle whether a paid product may offer that download at all. The Bengali voice is CC BY-SA 4.0: attribution, and share-alike on adaptations.
- **People models**: stay out of every build until the owner's decision 6 and a legal review (LIC-16 to LIC-22).
- **Linux and macOS builds**: carry GPL x264/x265 inside PyAV until a stand-in or a PyAV build without them exists.
- **Online services** (Gemini, Anthropic, OpenRouter, Groq, Supabase, Google sign-in, DuckDuckGo result pages, Metered TURN): each has its own terms (`LICENSING_AND_ATTRIBUTION.md` section 4). Bring-your-own-key puts the user in the contract, which still needs saying in the terms.

### 6.1 The name "Jarvis"

`productName: Jarvis`, `appId: com.jarvis.desktop`, `author: Jarvis`, Linux `maintainer: Jarvis`, the macOS permission texts, `'app.brand': 'J.A.R.V.I.S.'` (`src/renderer/i18n/en.ts` line 7), Android `com.jarvis.companion`, and the extension names `jarvis-chrome` and the GNOME wallpaper extension all use the name. J.A.R.V.I.S. and Ultron are Marvel character names. The owner's decision of 14 Dec: Jarvis is the factory name, the customer can rename the assistant (one setting, plan R9), and a lawyer checks before the first sale. **BLOCKED** (trademark lawyer). A forced rename touches `productName`, the Linux maintainer, `APP_NAME` in `electron/main.js` and the brand string; the data folder does not move.

## 7. Needs a lawyer

1. Whether the residual overlaps (section 1.3 A to C), the file splits and the clean-room process are enough. Also what "independently written" must mean for code that was re-specified from a reading of reference-derived files (the specs were written by agents that read them; the implementers did not).
2. The git history that still holds reference-derived material on every pushed branch, and the repository's visibility (section 5).
3. The name "Jarvis" / "J.A.R.V.I.S." and the "Ultron" credit (6.1).
4. Claude Code CLI: the app no longer redistributes it, but it automates the download from Anthropic's npm package after the user agrees. Questions: whether Anthropic's Legal Agreements and Commercial Terms allow a third-party product to do that and to drive the CLI through the Agent SDK for its own customers; branding rules (a product may not present itself as Claude Code); and whether end users may sign in with consumer Claude plans inside a third-party product.
5. Whether a paid product may offer a download of models trained on research-only or non-commercial data (Lessac, GigaSpeech), even with terms shown and consent. Also the share-alike reach of CC BY-SA 4.0 on the Bengali voice.
6. The People models' training data (LIC-16, LIC-18).
7. GPL reach of espeak-ng once the user installs the offline pack into the app's data folder and the engine loads it in-process (it no longer ships, but the product installs and loads it).
8. LGPL compliance as shipped (separate DLLs, source offer in the notices), including `autocommand`. Codec patents for the FFmpeg builds (audio only, low).
9. Ownership statements in `docs/legal/EULA.md` (section 6, "Ownership") and the licence grant, set against the unresolved items above.
10. The logo and orb terms once the owner supplies them (U-7).

## 8. Not verified

- No installer was built or listed (LIC-15). Shipping is read from `electron-builder.yml` and `tools/package-rules.js`.
- The reference tree itself is not on this PC. The corpus is the repository's own copy at `6e16a03`, so it over-counts project edits that were already in the port commit and under-counts reference code that was never ported (`SOURCE_PROVENANCE.md` 0.1).
- Binary files (images, models, WASM) were compared by hash only in earlier audits. Nothing new was hashed against upstream here.
- Licences are as packages state them. Individual source-file headers were not scanned. pyobjc (macOS) metadata was not read.
- GitHub visibility, GigaSpeech terms, DIHARD III terms and the pyannote publisher's LICENSE file were not read (no network was used).

---

## Round 3 update, 30 December 2026

Engineering only; nothing here is legal clearance, and the BLOCKED items above are unchanged.

- **No dependency was added, removed or moved** in this round: `pnpm-lock.yaml`, the Python
  requirement files and locks, and `docs/sbom/` are unchanged from `6cbf5c2c`. `better-sqlite3` is no
  longer compiled at install (its own prebuilt binary is used); that changes how it is installed, not
  what is shipped or under which licence.
- **New source files are original work of this round**, with no reference counterpart:
  `electron/services/own-question.js`, `jarvis-voice/jarvis_voice/consent.py`,
  `src/renderer/services/localOnlyEvent.ts`, `tools/run-node-tests.js`, and the new test files.
- **The overlap check still passes** for every shipped file (`tests/node/provenance-overlap.test.js`,
  part of the Node suite; it now also runs on GitHub, where the full history is fetched).
- **Privacy policy corrected** (`docs/legal/PRIVACY_POLICY.md`, `site/legal/privacy.html`): the memory
  digest, Awareness, the phone link, screen pictures and usage records are now described as the code
  behaves. A lawyer should still read the whole policy, the terms and the EULA before a sale.
- **Still for a lawyer or the owner, unchanged:** the "Jarvis" name and logo, the Claude CLI download
  terms, the research-only speech models (Lessac, GigaSpeech), GPL encoders in the Linux and macOS
  PyAV wheels, the residual CSS and boilerplate overlap, and the git history that still holds the
  removed code (history was not rewritten, by rule).
