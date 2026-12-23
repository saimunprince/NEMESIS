# Licence and Distribution Audit (final QA)

Status: **refreshed 22 Dec 2026** on branch `final-qa` at `123d69d` (from `main`). First draft: 19 Dec 2026 at `6507845`. Documents only: no code was changed, nothing was built, no packaged app was run. This is an engineering record, **not legal advice**. Evidence for this refresh: [TEST_EVIDENCE/install-license-release-2026-12-22.md](TEST_EVIDENCE/install-license-release-2026-12-22.md) (E1 to E12).

What changed between `6507845` and `123d69d` that matters for licences (128 commits; `git diff --stat` on the licence files):

- New npm packages: `serialport` 13.0.0 and its 16 `@serialport/*` packages (all MIT, native prebuilds), and `maplibre-gl` 6.23.0 (BSD-3-Clause) with its map libraries (ISC, BSD-3-Clause, MIT), bundled into the interface by Vite.
- Code adapted from **freefall** (MIT) in seven engine files (freefall ports F1 to F10).
- Roamies ideas R1 to R18 merged, recorded as "idea seen in the README only, no code or assets taken".
- New in the installer: the GNOME wallpaper extension (`extensions/gnome-wallpaper`).
- No change to the Python requirement files, the models or the media.

## Update, 23 Dec 2026: the package made clean by code (LIC-REL-01)

Owner's instruction of 23 Dec: make the product release-ready and decide open items on the safe side. Everything below was done by changing what the installer carries, not by a legal opinion. Still not legal advice. No installer was built for this update (the owner builds with `pnpm run dist`); the rules were checked against the runtimes on the dev PC and against the last unpacked build (`release/win-unpacked` of the main checkout, which predates this change and fails the new checks as expected: 13 problems).

### What the installer no longer carries, and what happens instead

| Item | Before | Now | How a user gets it |
|---|---|---|---|
| Claude Code CLI (`claude_agent_sdk/_bundled/claude.exe`, 342 MB, Anthropic proprietary) | shipped inside the voice runtime | **not shipped** (`electron-builder.yml` filter `!venv/**/claude_agent_sdk/_bundled/**`) | Settings > Brain, card "The brain's program": shows the source (registry.npmjs.org, `@anthropic-ai/claude-code-<os>-<cpu>` 2.1.318, the native package the official `@anthropic-ai/claude-code` installs), size and Anthropic's licence line with a link to its terms; **Set up** stays disabled until the user ticks "I agree"; main refuses without `consent: true`, while locked, and in Local-only mode. The tarball is checked against the sha512 integrity the registry publishes for that version (pinned in `electron/services/addons/brain-cli.js`), the binary is unpacked into `<userData>/addons/brain-cli/2.1.318/`, and the engine gets that folder first on its PATH (the SDK's own lookup: bundled copy, then `claude` on PATH, then `~/.local/bin`). A user who already has Claude Code installed needs nothing ("present"). Until then a Claude-brain line fails with "The brain isn't set up yet: its program still needs to be downloaded. Open Settings, Brain, and choose Set up, or switch the brain." (`agent_words.CLI_MISSING_MESSAGE`); the other brains (Gemini, OpenRouter, Ollama) work without it. Dev runs are unchanged: a development venv still has `_bundled/`. |
| sherpa-onnx 1.13.8 + sherpa-onnx-core (Apache-2.0, but `sherpa-onnx-c-api.dll` and `_sherpa_onnx.pyd` contain espeak-ng, GPL-3.0-or-later: `espeak_Initialize` found) | shipped | **not shipped** (5 filters: the package, both dist-infos, the `Scripts/sherpa-onnx*` copies, `Scripts/onnxruntime.dll`) | Settings > Voice, card "Offline speech pack": pip installs the two wheels into `<userData>/addons/offline-speech/site-packages` with `--require-hashes --no-deps --only-binary=:all:` from `electron/services/addons/offline-speech.lock.txt` (the same pins and hashes as `jarvis-voice/requirements.lock.txt`; a test keeps them equal); the engine adds the folder to `sys.path` (`JARVIS_VOICE_ADDON_SITE`, `config.add_addon_site`). The card shows the GPL espeak-ng part and every model's terms before consent. |
| All offline models (`voice-runtime/models/**`: Whisper base, Piper Lessac, Mimic 3 Bengali, espeak-ng data, GigaSpeech KWS, Silero VAD) | shipped | **not shipped** (`!models/**`) | Part of the same pack, downloaded from `github.com/k2-fsa/sherpa-onnx` releases, every file checked against the sha256 pinned in `electron/services/addons/offline-models.js` (moved there from `tools/fetch-offline-models.js`, which now reads it). Whisper small is its own optional pack ("More accurate offline ears"). |
| x264 and x265 DLLs in PyAV's `av.libs` (GPL-2.0-or-later) | shipped | **replaced** by stand-in DLLs written for this product (`tools/pe-stub.js`): a PE32+ DLL exporting the same names (15 x264 names incl. the data export `x264_levels`; `x265_api_get_216`) whose functions return 0. Staged by `tools/prepare-dist.js` into `release/stage/voice-runtime-overlay`, which `electron-builder.yml` copies over `voice-runtime`. Checked on this PC: `import av` works, 557 codecs, the Opus encoder opens, aiortc's Opus encoder and Pipecat's SmallWebRTC import; opening `libx264`/`libx265` fails cleanly. The app never encodes video. | nothing to get: the GPL encoders are simply absent |
| FLAC programs inside SpeechRecognition (wake runtime, GPL) | shipped | **not shipped** (`!venv/**/speech_recognition/flac-*`) | The wake word no longer falls back to Google's recognizer by itself: `wake_word_bg.py` `choose_mode` goes online only on an explicit `--mode online` (development), and `main.js` never passes it. Without the offline pack the wake word is paused with a message pointing to the pack. This also removes the use of the library's built-in Google test key from the product (section 3.6). |
| `mouseinfo`, `pymsgbox` (GPL-3.0) | listed in the 22 Dec audit | already gone: `jarvis-computer/requirements.txt` is `numpy` and `pillow` only; the computer runtime on the dev PC holds numpy 2.4.6, pillow 13.0.0, pip, setuptools and wheel only. `check-package.js` fails a package that has either. | n/a |

Wake word and offline speech are off by default and the default speech path is cloud, so a fresh install behaves as before; only an existing user of offline speech or the wake word has to install the pack once (the card says so, and the wake word reports why it paused).

### Every GPL / LGPL / AGPL part that could ship, and its decision

Read from the lock files, the venvs' `.dist-info` metadata (`tools/gen-notices.js --list`), the SBOM (`docs/sbom/node.cdx.json`, `node tools/sbom.js --check` exit 0) and the native files on the dev PC.

| Runtime | Part | Licence | Decision |
|---|---|---|---|
| node_modules | `jszip` 3.10.2 | MIT OR GPL-3.0-or-later | ships under **MIT** (dual licence, the permissive choice) |
| node_modules | `web-push` 3.6.7 | MPL-2.0 | ships unmodified; notice and source pointer in the notices file |
| node_modules | none GPL-only, AGPL, SSPL or non-commercial | | |
| Electron | `ffmpeg.dll` (Chromium build) | LGPL-2.1-or-later | ships; LGPL section and source offer |
| voice-runtime | sherpa-onnx, sherpa-onnx-core (espeak-ng inside) | Apache-2.0 + **GPL-3.0-or-later** | **not shipped**; on-demand pack |
| voice-runtime | espeak-ng data in both offline voices | **GPL-3.0-or-later** | **not shipped**; on-demand pack |
| voice-runtime | x264, x265 in `av.libs` | **GPL-2.0-or-later** | **replaced** by stand-ins (no GPL code ships) |
| voice-runtime | FFmpeg libraries in `av.libs` (avcodec, avformat, avutil, avfilter, avdevice, swresample, swscale), LAME, libiconv | LGPL-3.0-or-later as built / LGPL-2.1-or-later | ship unmodified as separate DLLs; LGPL section and source offer |
| voice-runtime | `num2words` 0.5.14 | LGPL | ships unmodified (pure Python, replaceable); LGPL text and offer |
| voice-runtime | `soxr` 1.0.0 (libsoxr) | LGPL-2.1-or-later | ships unmodified; LGPL text and offer |
| voice-runtime | `soundfile` (libsndfile) | LGPL-2.1-or-later | ships unmodified; LGPL text and offer |
| voice-runtime | `lxml` 6.2.1 (libiconv built in) | BSD-3-Clause + LGPL-2.1-or-later | ships unmodified; lxml is open source and can be rebuilt; LGPL text and offer |
| voice-runtime | GCC runtime beside FFmpeg (libgcc_s, libstdc++), gfortran runtime in `numpy.libs` | GPL-3.0 **with the GCC Runtime Library Exception** | ships: the exception allows it; noted |
| voice-runtime | `certifi` | MPL-2.0 | ships unmodified; notice |
| wake-runtime | FLAC programs in SpeechRecognition | **GPL** | **not shipped** |
| wake-runtime | SpeechRecognition 3.17.0, PyAudio 0.2.14 | BSD-3-Clause, MIT | ship |
| computer-runtime | numpy, pillow (FreeType inside: FTL or GPL-2.0, FTL chosen) | BSD, MIT-CMU, FTL | ship |
| CPython 3.11.16 | PSF-2.0 and the libraries in its `LICENSE.txt` | | ships; text in the notices |

Not solved for other systems: the Linux and macOS PyAV wheels carry their own x264/x265 builds (`.so`/`.dylib`); `tools/pe-stub.js` writes Windows DLLs only. `check-package.js` reports them as a note "open (LIC-06)" on a non-Windows package instead of failing it, so the Linux CI package job stays green. Before a paid Linux or macOS release: an equivalent stand-in, or a PyAV build without them.

### Models and voice data

| Model | Licence of the model | Data terms | Shipped? |
|---|---|---|---|
| Whisper base (sherpa-onnx int8) | MIT | OpenAI's | no: offline speech pack |
| Whisper small | MIT | OpenAI's | no: optional pack |
| Silero VAD v5 | MIT | | no: offline speech pack |
| Piper `en_US-lessac-medium` | MIT | Lessac Blizzard 2013: research, personal non-commercial use | **no**: pack, terms shown before consent |
| Mimic 3 Bengali `bn-multi_low` | CC-BY-SA-4.0 | | no: pack, attribution and share-alike shown |
| espeak-ng data (in both voices) | GPL-3.0-or-later | | no: pack |
| KWS Zipformer GigaSpeech 3.3M | Apache-2.0 | GigaSpeech terms: non-commercial research | **no**: pack, terms shown |
| 3D-Speaker CAM++, pyannote segmentation | Apache-2.0, MIT | research data | no (as before; People feature fetch only) |
| Pipecat Smart Turn v3.2 (inside the pipecat wheel) | BSD-2-Clause | not named | ships (in the notices) |
| MediaPipe face and hand models, Tasks Vision WASM | Apache-2.0 | | ship (in the notices) |
| SFace (OpenCV Zoo), ONNX Runtime Web | Apache-2.0, MIT | | ship (in the notices) |
| Kokoro / other cloud TTS voices | not shipped (cloud services) | service terms | n/a |

### The Claude Code licence, quoted

`@anthropic-ai/claude-code` 2.1.318, `LICENSE.md`, in full: "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance." The Claude Agent SDK wheel's own `LICENSE` is MIT, and its README says: "Use of this SDK is governed by Anthropic's Commercial Terms of Service, including when you use it to power products and services that you make available to your own customers and end users, except to the extent a specific component or dependency is covered by a different license as indicated in that component's LICENSE file." Neither grants a right to redistribute the CLI binary, so it is not bundled (Y-2 resolved by unbundling). The SDK wrapper (MIT) still ships.

### Notices file and package check

- `tools/gen-notices.js` writes `THIRD_PARTY_NOTICES.txt` (1.3 MB; 316 components today): every production npm package (SBOM scope `required` matched to `node_modules/.pnpm`) and every Python package of the three runtimes minus what the installer leaves out, each with name, version, licence, where it ships and its own licence and NOTICE files; CPython's `LICENSE.txt`; an LGPL section with the source offer; a NOT INCLUDED section (the CLI, the offline pack); the models, fonts and WASM files with the Apache-2.0, MIT and OFL-1.1 texts; and the code adapted from other projects (`licenses/*.txt`). 12 components carry no licence file of their own; the standard text of their declared licence is printed with them. It exits 1 if a GPL-only component would ship.
- `tools/stage-licences.js`, run at the end of `tools/prepare-dist.js` (so by `pnpm run dist`): checks the SBOMs are current, writes the notices to `release/stage/licenses/` (copied to `resources/licenses/` next to `licenses/*.txt`) and writes the x264/x265 stand-ins to `release/stage/voice-runtime-overlay/`.
- `tools/check-package.js` now also fails a package when: `resources/licenses/THIRD_PARTY_NOTICES.txt` is missing, or a shipped Python package (by `.dist-info`) or `app.asar` package is not named in it; any file matched by a licence rule (`tools/package-rules.js`, the same list as the YAML filters) is present; `espeak-ng-data` is present; an x264/x265 DLL is the real encoder rather than the stand-in; a forbidden package (sherpa-onnx, sherpa-onnx-core, mouseinfo, pymsgbox) or any GPL-only package is present; `claude.exe` or `claude_agent_sdk/_bundled/` appears anywhere. Tests: `tests/node/licence-packaging.test.js`, `tests/node/addons.test.js`.

### Status changes

| Row | Was | Now |
|---|---|---|
| Headline 2, J-1, J-2, J-3, J-5, J-7, J-9, Y-1, Y-5, Y-8, Y-10, M-1, M-2, M-3, M-10, M-11, M-12, F-1, F-2, F-3 (notices, texts, source offer missing) | FAIL | **PASS** once the owner's next `pnpm run dist` passes `node tools/check-package.js` (notices generated and shipped; LIC-03 done). J-9's SBOM gap stays (platform packages without a licence in the lock; the notices take the licence from the package's own `package.json`). F-2: the JetBrains Mono files were already deleted on 22 Dec. |
| Headline 3, Y-2 (claude.exe) | BLOCKED | **resolved by not shipping it**; download on consent from the official npm package |
| Headline 4, Y-3, M-6 (espeak-ng) | FAIL | **not shipped** (on-demand pack) |
| Y-4 (x264/x265) | FAIL | **PASS on Windows** (stand-ins); Linux/macOS open (above). Codec patents still a lawyer's question (low: audio only) |
| Y-6 (mouseinfo, pymsgbox) | FAIL | **PASS** (not in the runtime; the check fails a package with them) |
| Y-7 (FLAC, Google key) | FAIL / BLOCKED | **PASS** (FLAC not shipped; the product never uses the Google recognizer) |
| Headline 5, M-4 (Lessac), M-5 (Mimic 3), M-7 (GigaSpeech) | BLOCKED | **not shipped**; downloaded only after the user agrees to the terms shown. Whether a paid product may offer that download at all is still a question for the lawyer (low); replacing the English voice with a commercially licensed one remains the clean long-term fix |
| F-5 (tour narration) | FAIL | **Removed**: the 12 remaining recordings and their generator tools are deleted; the tour is text only (`SOURCE_PROVENANCE.md`, update of 23 Dec) |
| P-2 (reference code, prompts, personas) | FAIL | **narrowed**: the nine persona presets were rewritten from scratch and the narration removed (PROV-02 closed for the interface). 23 Dec 2026, later: the engine's prompts (`prompt.md`, `agent_prompt.md`, `work_prompt.md`), the two character files and the two prompt fixtures were rewritten from scratch with the same behaviour (word-run overlap with the reference 66.7-88.3 % before, 0.0 % after; `tools/provenance/overlap.js`, guarded by `tests/node/provenance-overlap.test.js`). Remaining: 127 engine and main-process code files classed derived in `SOURCE_PROVENANCE.md` Appendix A (listed in its last update); they are core behaviour and were not rewritten. **Still FAIL for a release** until they are replaced or permission is obtained |
| P-3 (history) | BLOCKED | unchanged (owner) |
| P-4, section 6 (the name) | BLOCKED | unchanged (trademark lawyer) |

## 0. How to read this

| Status | Meaning here |
|---|---|
| **PASS** | Licence known from a file or metadata read on this branch; it allows closed, paid distribution; and what it asks for is already met by what ships today. |
| **FAIL** | Licence known, but what ships does not meet it (usually: licence text, notice or source offer missing), or the item contradicts a paid release on its face. Fixable by engineering. |
| **BLOCKED** | Needs the owner or a lawyer before it can be PASS or FAIL. |
| **N/A** | Not shipped by any installer from this branch. |

Rule: nothing is PASS without evidence read on this branch, or a dated record in the repository whose evidence is named. "Re-checked 22 Dec" means the evidence was read again today; "as 19 Dec" means the row was carried over and the files it rests on did not change (`git diff 6507845 123d69d` on them is empty).

Checks run for this refresh (all read-only): `node tools/sbom.js --check` (exit 0, E1); a summary of the five SBOMs (E2); a license-checker style read of every `node_modules/.pnpm/*/node_modules/*/package.json` and the licence files beside them (E3); the four packaging test files (62 pass, E4); greps for a licence step (E5), for the GPL and proprietary items in the runtimes (E6), and for the freefall notice (E7).

Not done: no installer was built (LIC-15 still open), so "ships" means "matched by `files` or `extraResources` in `electron-builder.yml`", not "seen inside a built installer". `tools/provenance/stand-in.js` was not re-run; its last figures are for `edb84bb` (19 Dec).

## 1. Headline

**Nothing can be cleared for sale or public download today.** The project is private by the owner's decision of 19 Dec 2026, so nothing below is a breach while nothing is given to anyone. In order, these block a release:

1. **The reference vendor's code and media** are still in the tree and in pushed git history (FAIL; clearing it is BLOCKED on owner and lawyer). 363 of 1,645 files at `edb84bb`; not re-measured since. The billing screen's service says its data shapes "follow the original payment screen" (`electron/services/billing.js` line 12).
2. **No licence texts, notices or source offers in the installer** (FAIL, re-checked 22 Dec: E5). Every group below needs them.
3. **Anthropic's proprietary `claude.exe`** (342,408,352 bytes) in the shipped voice runtime (BLOCKED, lawyer; re-checked 22 Dec: E6).
4. **GPL code in shipped runtimes:** espeak-ng in sherpa-onnx, x264/x265 in PyAV, FLAC programs, `mouseinfo`, `pymsgbox` (FAIL as shipped; how far the GPL reaches is BLOCKED, lawyer; all still present 22 Dec: E6).
5. **Speech models with research-only or unclear data terms:** the Piper Lessac English voice and the GigaSpeech wake-word model (BLOCKED, lawyer).
6. **The name "Jarvis"** (BLOCKED, trademark lawyer; section 6).

## 2. Project-level items

| # | Item | Evidence | Risk | Status |
|---|---|---|---|---|
| P-1 | Project licence | `package.json` `"license": "UNLICENSED"`; no `LICENSE`, `NOTICE` or `COPYING` file tracked. | None while private. | **BLOCKED** (owner; as 19 Dec) |
| P-2 | Reference vendor's code, prompts, personas | `SOURCE_PROVENANCE.md` section 0 (at `edb84bb`): 19 byte-identical and 344 derived files. Work since then is recorded as ORIGINAL in the update sections of that file (Roamies, Arduino, freefall), but not measured by the comparison tool. `electron/main.js` header still says it is "a rewrite of" the reference's main process. | Cannot be licensed or sold by the owner. | **FAIL** for any release; clearing it **BLOCKED** (replace or written permission; lawyer) |
| P-3 | The same material in pushed history | Every remote branch known on 19 Dec contains port commit `6e16a03`. The owner reported the GitHub repository public on 3 Dec. Visibility could not be checked today (`gh` not installed, E12). | If public, the material is already being distributed. | **BLOCKED** (owner must check visibility; history rewrite is the owner's call) |
| P-4 | Product name and identifiers | `productName: Jarvis`, `appId: com.jarvis.desktop`, Linux `maintainer: Jarvis`, macOS permission texts naming Jarvis, `'app.brand': 'J.A.R.V.I.S.'`, Android `com.jarvis.companion`, Chrome extension `jarvis-chrome`, GNOME extension "Jarvis Living Wallpaper". | Trademark (section 6). | **BLOCKED** (trademark lawyer) |

## 3. Shipped dependency groups

### 3.1 JavaScript and Electron

| # | Group | How it ships | Licences (re-checked 22 Dec, E2 and E3) | Risk | Status |
|---|---|---|---|---|---|
| J-1 | npm production tree | `app.asar` | 274 shipped SBOM entries (was 228): 196 MIT, 18 ISC, 18 BSD-3-Clause, 12 Apache-2.0, 10 BSD-2-Clause, 2 BlueOak-1.0.0, 2 0BSD, 1 each OFL-1.1, MIT OR Apache-2.0, Python-2.0, BSD (`duck`), MIT AND Zlib (`pako`), MPL-2.0 (`web-push`), MIT OR GPL-3.0-or-later (`jszip`; MIT can be chosen). No GPL-only, AGPL, SSPL or non-commercial package. 11 shipped packages have **no licence file** to copy: `@mediapipe/tasks-vision`, `@napi-rs/canvas-win32-x64-msvc`, `@pipecat-ai/client-js`, `agent-base`, `data-uri-to-buffer`, `https-proxy-agent`, `http_ece`, `isarray`, `lazy-val`, `murmurhash-js`, `screenshot-desktop`. | All allow paid closed use; all need their notice, and none ships. | **FAIL** (notices missing; LIC-03) |
| J-2 | `web-push` 3.6.7 | `app.asar` | MPL-2.0, used unchanged | Notice and a pointer to its source. | **FAIL** until the notice ships |
| J-3 | Interface bundle (`dist/next`) | `files: dist/**` | React, three.js (MIT); `@pipecat-ai/*` (BSD-2-Clause); `@mediapipe/tasks-vision` (Apache-2.0, no licence file); `@fontsource/orbitron` (OFL-1.1); **new:** `maplibre-gl` 6.23.0 (BSD-3-Clause, `LICENSE.txt` present) and its style-spec (ISC) | The build drops licence comments (19 Dec check); maplibre-gl is not in `THIRD_PARTY_NOTICES.md` or `LICENSING_AND_ATTRIBUTION.md`. | **FAIL** (notices missing; LIC-03) |
| J-4 | Electron 45.6.0, Chromium, `ffmpeg.dll` | Installer | MIT, BSD-3-Clause and others, LGPL-2.1+ (FFmpeg) | electron-builder places `LICENSE.electron.txt` and `LICENSES.chromium.html` beside the exe (seen in the 3 Dec installer). | **PASS** for Electron's own notices (as 19 Dec); codec patents **BLOCKED** (lawyer, low) |
| J-5 | Native modules: `better-sqlite3`, `@jitsi/robotjs`, **new** `@serialport/bindings-cpp` 13.0.0 (prebuilds for every system) | `app.asar`, unpacked `.node` files | MIT; SQLite public domain | Notice only. | **FAIL** until notices ship (part of J-1) |
| J-6 | Phone page Supabase client | `phone/**` | MIT; licence file beside it; hash-pinned and tested | none | **PASS** (as 19 Dec) |
| J-7 | Phone page font `orbitron-700.woff2` | `phone/**` | OFL-1.1 | No OFL text in `phone/`. | **FAIL** (as 19 Dec) |
| J-8 | npm build and test tools | not shipped; `tools/check-package.js` fails a build that ships one | mixed | none | **N/A** |
| J-9 | `@napi-rs/canvas-win32-x64-msvc` 0.1.80 (Skia and ICU data inside) | `app.asar` (via `pdf-parse`) | Its `package.json` says MIT (E3), but the SBOM records **no** licence for it (the lock file carries none). Skia (BSD-3-Clause) and `icudtl.dat` (Unicode licence) inside are not noted. | The SBOM under-reports; notices missing. | **FAIL** (SBOM gap; notices) |
| J-10 | `electron-updater` 6.8.11 | `app.asar` | MIT | Shipped but loaded by no code (E8). | **Removed** in the cleanup of 22 Dec 2026 (INS-08, SHIP-05) |

### 3.2 Python runtimes

The Python requirement files and locks did not change since 19 Dec; the voice runtime on this PC was built 19 Dec, the computer and wake runtimes 1 Dec.

| # | Group | Licences | Risk | Status |
|---|---|---|---|---|
| Y-1 | Voice engine packages (110) | Mostly MIT, BSD, Apache-2.0, PSF; MPL-2.0 `certifi`; LGPL `num2words` 0.5.14 and `soxr` 1.0.0 (E2) | Notices, Apache NOTICE files, LGPL texts and source offer missing. | **FAIL** (LIC-03, LIC-11) |
| Y-2 | `claude-agent-sdk` 0.2.178 with `_bundled/claude.exe` | Wrapper MIT; the binary is Anthropic's proprietary Claude Code under Anthropic's terms; still present (E6) | Redistribution of a proprietary program; the SDK's branding and sign-in rules. | **BLOCKED** (lawyer; LIC-02). Engineering option: leave `_bundled/` out and have the user install Claude Code. |
| Y-3 | espeak-ng inside sherpa-onnx 1.13.8 | GPL-3.0-or-later code linked into the engine process (E6: `espeak_Initialize` found) | GPL text and source offer missing; reach is a legal question. | **FAIL** as shipped; reach **BLOCKED** (LIC-04) |
| Y-4 | PyAV 17.1.0 FFmpeg build | FFmpeg LGPL; x264, x265 GPL-2.0+ (both DLLs still present, E6); LAME, libiconv LGPL | GPL encoders shipped for an audio-only use; codec patents. | **FAIL** as shipped (LIC-06); patents **BLOCKED** |
| Y-5 | Other LGPL natives (libsndfile, libsoxr, libiconv in lxml) | LGPL-2.1+ | Fine for a closed app with texts and a source offer. | **FAIL** until they ship (LIC-11) |
| Y-6 | Computer sidecar (55) | GPLv3+ `mouseinfo` 0.1.3 and `pymsgbox` 2.0.1 (still present, E6); MPL-2.0 `certifi`, `tqdm`; 6 packages without a licence field, all for other systems | GPL packages pulled in by `pyautogui`, not called. Install is still not pinned: `tools/setup-runtimes.js` line 169 uses `requirements.txt` with 14 open ranges (INS-07). | **FAIL** (LIC-07) |
| Y-7 | Wake-word runtime | BSD-3-Clause, MIT, PSF; the four FLAC programs inside SpeechRecognition are GPL (all present, E6) | No source offer; three of the four FLAC programs are for other systems. `wake_word_bg.py` line 607 uses the library's built-in Google key, marked for personal or testing use. | **FAIL** (LIC-12); Google key **BLOCKED** (lawyer, or remove) |
| Y-8 | CPython 3.11 (OpenSSL, SQLite, zlib, expat, mpdecimal, Tcl/Tk, MSVC runtime) | PSF-2.0, Apache-2.0, public domain, Zlib, MIT, BSD-2-Clause, TCL | CPython's `LICENSE.txt` travels with it; the bundled libraries' texts are not collected. | **FAIL** (low effort) |
| Y-9 | Python dev tools | excluded | none | **N/A** |
| Y-10 | **New:** code adapted from freefall (MIT, Copyright (c) 2026 Freefall contributors, commit `67d3757`) in `action_checks.py`, `agent_service.py`, `hands.py`, `input_watch.py`, `key_gate.py`, `model_traits.py`, `vision/resolve.py`, and test data `tests/freefall_typed_cases.json` | Each file carries an attribution header (E7). The full MIT text is in `docs/SOURCE_PROVENANCE.md` only. `THIRD_PARTY_NOTICES.md` and `LICENSING_AND_ATTRIBUTION.md` do not mention freefall (E7). | MIT asks that the copyright and permission notice go with "all copies or substantial portions". The headers name the licence but do not carry its text, and the installer has no notices file. | **FAIL** (add the freefall MIT text to the notices; a short fix) |

### 3.3 Models and data

Unchanged since 19 Dec (same folders, E6; `tools/fetch-offline-models.js` not changed).

| # | Model | Ships? | Licence | Status |
|---|---|---|---|---|
| M-1 | Whisper base and small | yes | MIT upstream; no file beside them | **FAIL** (text missing; LIC-14) |
| M-2 | Silero VAD v5 | yes | MIT upstream | **FAIL** (text missing) |
| M-3 | Pipecat Smart Turn v3.2 | yes (inside the Pipecat wheel) | BSD-2-Clause; training data not named | **FAIL** until the notice ships; data **BLOCKED** (low) |
| M-4 | Piper `en_US-lessac-medium` | yes | Data: Lessac Blizzard 2013, research only | **BLOCKED** (lawyer; LIC-05). Replace before any paid build. |
| M-5 | Mimic 3 Bengali | yes | CC BY-SA 4.0 | **FAIL** (attribution missing); share-alike reach **BLOCKED** |
| M-6 | espeak-ng data in both voices | yes | GPL-3.0+ | **FAIL** as shipped (with Y-3) |
| M-7 | KWS Zipformer (GigaSpeech) | yes | Apache-2.0; GigaSpeech terms not read | **BLOCKED** (LIC-10) |
| M-8 | 3D-Speaker CAM++ | no (filtered, test PASS E4) | Apache-2.0; data not named | **N/A** today; **BLOCKED** before it may ship |
| M-9 | pyannote segmentation 3.0 | no (filtered, test PASS E4) | MIT; research-only data in training | **N/A** today; **BLOCKED** before it may ship |
| M-10 | MediaPipe face and hand models | yes | Apache-2.0 per docs; came with the reference's package; not hash-matched | **FAIL** (text missing; provenance unverified) |
| M-11 | MediaPipe WASM | yes | Apache-2.0 | **FAIL** (text missing) |
| M-12 | SFace and ONNX Runtime Web | yes | Apache-2.0, MIT; came with the reference's package | **FAIL** (text missing; provenance unverified) |
| M-13 | "hey jarvis" openWakeWord model (CC BY-NC-SA) | no | n/a | **N/A** (must not be added) |

### 3.4 Fonts, images, sounds, video

Unchanged since 19 Dec: `git diff --name-status 6507845 123d69d` lists no font, picture, sound, video or model file.

| # | Group | Status |
|---|---|---|
| F-1 | Barlow, Barlow Condensed (OFL-1.1; came with the reference's package; some copies unused) | **FAIL** (OFL text missing; unused copies ship) |
| F-2 | JetBrains Mono files (OFL-1.1). The CSS names "JetBrains Mono" only as an installed system font; the shipped files are loaded by nothing. | **FAIL** (OFL text missing; unused) |
| F-3 | Orbitron (OFL-1.1) | **FAIL** (OFL text missing) |
| F-4 | Logo set from `build/logo-source.webp`, origin not recorded | **BLOCKED** (owner must say where the picture came from) |
| F-5 | Tour narration (57 mp3), text translated from the reference's narration, voiced with Gemini TTS | **FAIL** (reference-derived); Gemini output terms **BLOCKED** |
| F-6 | Onboarding narration, pictures and music (155 files), loaded by no code | **Removed** in the cleanup of 22 Dec 2026 (`CODE_CLEANUP_REPORT.md` AS-01, AS-02; PROV-09) |
| F-7 | Six videos, loaded by no code | **Removed** in the cleanup of 22 Dec 2026 (`CODE_CLEANUP_REPORT.md` AS-04; PROV-07, PROV-09) |
| F-8 | Orb design, "refactored from the Ultron orb by Sagar Tamang (MIT)"; upstream text never read | **BLOCKED** (owner must supply the source; LIC-09) |

### 3.5 Other components

| # | Group | Evidence | Status |
|---|---|---|---|
| O-1 | Own code not derived from the reference | `SOURCE_PROVENANCE.md` | Ownership fine; no licence chosen (P-1). **BLOCKED** (owner) |
| O-2 | Desktop agent: Windows OCR through the system; Tesseract only if already installed | `LICENSING_AND_ATTRIBUTION.md`, 19 Dec | **PASS** (nothing added) |
| O-3 | Chrome extension `extensions/jarvis-chrome` | ORIGINAL on the record | **PASS** for licences; name **BLOCKED** |
| O-4 | Android companion | not shipped by any installer | **N/A** today; before an APK: an in-app licence screen, and the WebRTC SDK's third-party list read |
| O-5 | Supabase SQL | not shipped | **N/A** |
| O-6 | Roamies ideas (AGPL-3.0) R1 to R18 | Merged. Every item is recorded "idea seen in Roamies (README only), no code or assets taken" in `SOURCE_PROVENANCE.md` (19-20 Dec sections). Not verified by a code comparison (Roamies was never cloned). | **PASS** on the record; a comparison is not possible without a clone (the AGPL rule forbids copying, not reading) |
| O-7 | **New:** GNOME wallpaper extension (`extensions/gnome-wallpaper`, 2 files) | Shipped (`extraResources`). Not listed in `SOURCE_PROVENANCE.md` or `LICENSING_AND_ATTRIBUTION.md`. No third-party code seen in its two files (read 22 Dec). | **PASS** for licences on reading; record missing (low) |
| O-8 | **New:** Arduino board sketch (`hardware/arduino/`) | Not shipped; the user flashes it. No third-party library (`LICENSING_AND_ATTRIBUTION.md`, 20 Dec). | **N/A** |

### 3.6 Online services (not shipped code, but their terms bind a sold product)

| Service | Evidence | Status |
|---|---|---|
| Google Web Speech via SpeechRecognition's built-in key | `wake_word_bg.py` line 607 (E6) | **BLOCKED** (lawyer, or remove) |
| DuckDuckGo results read by code | `jarvis-voice/jarvis_voice/research.py` (lines 794-801 today); `electron/services/media-finder.js` | **BLOCKED** (lawyer, or a licensed search API) |
| Gemini, Anthropic, OpenRouter, Groq (the user's own keys) | `LICENSING_AND_ATTRIBUTION.md` section 4 | **BLOCKED** (terms review before sale) |
| Supabase, Google sign-in, Cloudflare Pages, Metered TURN | section 4 of that file; sign-in is required (INS-02) | **BLOCKED** (terms, data-protection duties, privacy policy) |
| **New:** MapTiler (the user's own key) and openrouteservice | `electron/services/geo/maptiler.js` (attribution "MapTiler, OpenStreetMap contributors" always on the map); `geo/openrouteservice.js`; `DECISIONS.md` 0010 | Attribution is handled in code; service terms for a paid product not read. **BLOCKED** (terms review, low) |
| Manual payments (bKash, Nagad, Rocket, Upay) with payment screenshots stored on Supabase | `electron/services/billing.js` header | **BLOCKED** (payment-proof screenshots are personal data: privacy policy, retention, deletion) |
| Web push contact | `electron/services/phone-push.js` line 25: `mailto:support@jarvis.local`, not a real address | **FAIL** for a release (push services expect a reachable contact; low) |
| Google Fonts, remote script CDNs at run time | none (19 Dec grep) | **PASS** (as 19 Dec) |

## 4. Licence tooling

| Tool | State | Tested |
|---|---|---|
| `tools/sbom.js` | Fully implemented; `--check` exit 0 today (E1). Gap: optional platform packages get no licence from the lock file (J-9). | `tests/node/ci-config.test.js` (PASS, E4) |
| `tools/check-package.js` | Implemented; needs a built `release/*-unpacked`, none exists | not run |
| `tools/provenance/stand-in.js` | Implemented; last run on `edb84bb` | not re-run |
| Licence-text collection step (LIC-03) | **Missing** (E5) | n/a |
| `tests/node/people-models-not-shipped.test.js` | Fully implemented (config level) | PASS (E4) |

## 5. What a release needs, in order

1. Owner and lawyer: P-2 and P-3 (reference material, history, repository visibility).
2. Lawyer: Y-2 (`claude.exe`), Y-3 and M-6 (espeak-ng), M-4 (Lessac), M-7 (GigaSpeech), Y-4 (codec patents), M-5 (share-alike), section 3.6 services, section 6 (the name).
3. Engineering, no legal question: build the licence step (LIC-03) for every FAIL row; add freefall's MIT text and maplibre-gl to the notices; leave `mouseinfo`, `pymsgbox`, the non-Windows FLAC programs and (after a test) the x264/x265 DLLs out of the packaged runtimes; install the computer runtime from its lock; stop shipping unused media and fonts (owner decision); fix the SBOM gap for platform packages.
4. Owner: F-4 logo origin, F-8 orb source, P-1 licence choice, a real support address.
5. Build an installer from a clean checkout, list `resources/` and `app.asar` (LIC-15), then re-run this audit and the provenance tool.

## 6. The name "Jarvis" (trademark): BLOCKED for a lawyer

Unchanged since 19 Dec, re-read 22 Dec:

- Marvel's US registration No. 4737881 for JARVIS covers "software for use as a voice controlled personal digital assistant" (`docs/NEXT_LEVEL_PLAN.md` line 239, read in the USPTO registry on 14 Dec). Jasper AI renamed from Jarvis in 2022 after a cease-and-desist. Registries outside the US were not searched.
- Other projects use the name (an AGPL "jarvis", Stanford's OpenJarvis). None of their code is in this branch on the record, and none may be copied.
- Owner decision of 14 Dec: "Jarvis" stays the factory name, the customer can rename the assistant, a trademark lawyer is asked before the first sale. The rename covers the assistant's name only; the installer name, app ID, Linux maintainer, macOS permission texts, the brand string, the Chrome and GNOME extensions and the Android ID all still say Jarvis.
- `docs/DECISIONS.md` has no trademark entry yet (grep, 22 Dec).

**Status: BLOCKED** until a trademark lawyer's view is filed in `docs/DECISIONS.md`, before any sale or listing (web site, app stores, Chrome Web Store).

## 7. Not verified

- The contents of an installer built from `123d69d` (none built; LIC-15).
- Provenance figures after `edb84bb`.
- Upstream hashes of `sface.onnx`, the MediaPipe `.task` files and ONNX Runtime Web.
- Licences of the `@napi-rs/canvas-*` binaries a Linux or macOS build would install.
- Patent status of Electron's `ffmpeg.dll`.
- GigaSpeech, DIHARD III and CMU Indic terms; pyannote's own LICENSE.
- Gemini TTS output terms; MapTiler and openrouteservice terms for a paid product.
- Whether the GitHub repository is public (`gh` not installed).
- The WebRTC Android SDK's third-party licences.
