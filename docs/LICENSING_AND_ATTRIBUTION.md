# Licensing and Attribution

Status as of 2026-12-03, with dated updates below. **The current list of what blocks a release is the section "Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)".** Sections 1 to 8 describe the 3 Dec tree (which still had the vendor's prebuilt renderer in `dist/`). This is an engineering inventory, not legal advice. Items marked **needs legal review** are questions a lawyer must answer before the product is distributed.

Companion documents:

- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): the full attribution list (name, version, licence, URL) for every third-party component, grouped by runtime.
- [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md): which parts of this repository were ported from the commercial reference app (decision 0004 in [DECISIONS.md](DECISIONS.md)). That document is the authority on provenance; this one only states the licensing consequence.

## 1. Current state

| Item | State |
|---|---|
| Project licence | None chosen. `package.json` says `"license": "UNLICENSED"`; there is no `LICENSE` or `NOTICE` file. Default copyright applies: nobody outside the owner has any right to use, copy or modify the code. |
| Ownership of the code | **Mixed.** Part of the tree is original work; a large part (main-process services, IPC handlers, preload, the Python engines, the prebuilt renderer in `dist/`, prompts, personas, media) is the reference vendor's copyrighted work, ported under decision 0004. |
| Third-party notices shipped with the installer | Only what Electron adds by itself (`LICENSE.electron.txt`, `LICENSES.chromium.html`). No notices for npm packages, Python packages, models, fonts or bundled native libraries. |
| Third-party inventory | Done: 489 package entries across five dependency trees, plus hand-checked native libraries, models and fonts. See section 2. |

### The constraint that overrides everything else

**The project cannot be relicensed, open or commercial, for the parts that are the reference vendor's work.** The owner of this repository does not hold the copyright in those parts and so cannot grant anyone a licence to them: not MIT, not Apache, not a proprietary EULA, not a source-available licence. Renaming, restyling or de-obfuscating the code does not change who owns it. This stays true until each ported part is either replaced by independently written code or covered by written permission from the vendor. Any licence the owner picks can apply only to the original parts, and the boundary between the two is defined in SOURCE_PROVENANCE.md.

## 2. Inventory summary

Counts are package entries (name plus version) per licence family, from the generated tables in THIRD_PARTY_NOTICES.md.

| Runtime | Entries | Permissive (MIT, ISC, BSD, PSF, ...) | Apache-2.0 | MPL-2.0 | LGPL | GPL | Other |
|---|---|---|---|---|---|---|---|
| npm production tree (Electron main process) | 331 | 316 | 12 | 1 (`web-push`) | 0 | 0 | 1 dual MIT OR GPL (`jszip`, MIT applies), 1 unknown (`buffers`) |
| voice-runtime venv | 100 | 69 | 28 | 1 (`certifi`) | 2 (`num2words`, `soxr`) | 0 | - |
| computer-runtime venv | 49 | 37 | 8 | 2 (`certifi`, `tqdm`) | 0 | 1 (`MouseInfo`) | 1 conflicting (`PyMsgBox`) |
| wake-runtime venv | 7 | 7 | 0 | 0 | 0 | 0 | - |
| python-runtime base | 2 | 2 | 0 | 0 | 0 | 0 | - |
| **Total** | **489** | **431** | **48** | **4** | **2** | **1** | **3** |

The package-level picture looks clean, but the real exposure is in what the packages carry inside them (GPL binaries, a proprietary binary) and in the speech models. Those are not visible in package metadata and are listed in sections 7 and 8 of THIRD_PARTY_NOTICES.md.

## 3. Risk list, in priority order

### P0: blocks any distribution

**R1. Code and media from the reference app.** See section 1 and SOURCE_PROVENANCE.md. No licence choice fixes this. Includes the unlicensed media in `dist/tour` and `phone/`, which have no licence information at all in this repository (`videos/` was removed in the 22 Dec 2026 cleanup).

**R2. Bundled Claude Code binary (proprietary).** `claude-agent-sdk` 0.2.178 is MIT, but it carries `claude_agent_sdk/_bundled/claude.exe` (342 MB), which is Anthropic's proprietary Claude Code CLI under Anthropic's Commercial Terms. `electron-builder.yml` copies the whole `voice-runtime` folder into the installer, so the installer redistributes that binary. Whether a third party may redistribute it inside its own product, and under what branding rules, is set by Anthropic's terms and the Agent SDK documentation, not by the MIT file. **Needs legal review.** Engineering alternative: do not ship the binary; have the user install Claude Code themselves, or fetch it from Anthropic at first run.

**R3. English offline voice trained on research-only data (non-commercial).** `vits-piper-en_US-lessac-medium-int8` was trained on the Lessac / Voice Factory Blizzard 2013 corpus. Its licence (linked from the shipped `MODEL_CARD`, read 2026-12-03) grants use "exclusively for Research Purposes" and expressly excludes "any commercial purpose, including the development, marketing, commercialisation, sale or licencing of voice synthesis ... products or services". The model card states no licence for the weights themselves. Whether a model inherits its training data's restriction is unsettled, but shipping this voice in a paid product is the plain case the data licence was written against. **Needs legal review**; the safe engineering answer is to replace it with a voice whose data is CC0, CC BY or public domain (several Piper voices are) before any commercial release.

### P1: copyleft obligations that apply the moment the installer is given to anyone

**R4. espeak-ng (GPL-3.0-or-later), in two forms.**
- *Data:* both offline voices ship an `espeak-ng-data/` folder (about 120 files each). It is GPL-3.0-or-later data.
- *Code:* sherpa-onnx uses espeak-ng as its phonemizer for Piper/Mimic 3 voices. Whether GPL espeak-ng code is linked inside `sherpa_onnx/lib/*.dll` in the 1.13.8 wheel was **not verified** here (sherpa-onnx labels itself Apache-2.0).

What this means concretely. Shipping GPL material obliges the distributor to: include the GPL-3.0 text, keep the copyright notices, and provide (or make a written offer of) the corresponding source for espeak-ng and its data. That part is easy. The harder question is reach: GPL-3.0 extends to a work that is "based on" the GPL part. Data files read at run time by a separate process are commonly treated as aggregation, which would not pull in the app. A GPL library linked into the same engine process is a much stronger case for the whole voice engine process having to be GPL-compatible, which a proprietary or reference-derived engine is not. The voice engine already runs as a separate Python process from the Electron app, which helps keep the question contained to that process, but does not settle it. **Needs legal review.** Engineering alternatives: use voices that do not need espeak-ng (for example Kokoro or Matcha models with their own lexicons), or make offline voices a separate user-initiated download rather than part of the installer.

**R5. GPL codecs inside the PyAV wheel.** `av` 17.1.0 (BSD-3-Clause) carries its own FFmpeg build in `av.libs/`. That FFmpeg reports its licence as "LGPL version 3 or later", but its configure line includes `--enable-libx264 --enable-libx265`, and `libx264-165-*.dll` and `libx265-*.dll` (both GPL-2.0-or-later) are present. Redistributing those two DLLs carries GPL obligations regardless of what FFmpeg reports, and H.264/H.265 encoders also raise patent-licensing questions (MPEG LA / Access Advance pools). `av` is installed because `aiortc` (WebRTC transport) needs it; the voice path is audio-only. **Needs legal review**; engineering options are to remove the two DLLs if nothing loads them (needs a test), or drop the WebRTC transport from the shipped runtime.

**R6. FLAC encoder executables (GPL-2.0-or-later).** `SpeechRecognition` 3.17.0 (BSD-3-Clause) ships `flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64` and `flac-mac`. `wake_word_bg.py` calls `recognize_google`, which runs the FLAC executable as a separate program. Running a GPL program as a child process is normally aggregation, so the app is not affected, but the distributor must still ship the GPL text (`LICENSE-FLAC.txt` is in the package) and offer FLAC's source. The Linux and macOS binaries are dead weight on Windows and can be deleted from the shipped runtime.

**R7. MouseInfo (GPL-3.0-or-later) and PyMsgBox (conflicting).** Both come in as dependencies of `PyAutoGUI` (BSD). `MouseInfo` 0.1.3 is GPL-3.0-or-later. `PyMsgBox` 2.0.1 ships a BSD-3-Clause `LICENSE.txt` but its classifier says GPLv3+. PyAutoGUI imports both lazily and no call to `mouseInfo()`, `alert()`, `confirm()` or `prompt()` was found in `jarvis-computer/`. Simplest fix: delete both packages from the shipped `computer-runtime` (after a test run), which removes the question. Done 22 Dec 2026: `pyautogui` left with the retired sidecar and the runtime was rebuilt from the lock (status table below).

**R8. LGPL libraries.** `soxr` 1.0.0 with libsoxr (LGPL-2.1-or-later), `libsndfile_x64.dll` inside `soundfile` (LGPL-2.1-or-later), `libmp3lame` and `libiconv` inside `av.libs` (LGPL), FFmpeg itself in both PyAV and Electron (`ffmpeg.dll`, LGPL), and `num2words` 0.5.14 (LGPL, version not stated in metadata). LGPL allows use from a proprietary program if the library stays replaceable and its licence and source offer are shipped. All of these are separate DLLs or plain Python modules in an unpacked folder, so replaceability holds today. Obligation: ship the LGPL texts and a source offer. Do not statically link or freeze these into a single executable later without rechecking.

### P2: data-licence questions on the other models

**R9. Wake-word model trained on GigaSpeech.** `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` is labelled Apache-2.0 in its README, and was trained on GigaSpeech XL. GigaSpeech's audio is distributed under an access agreement widely described as restricting use to non-commercial research and education; that agreement was **not retrieved or verified** in this audit. Same open question as R3 (does the restriction follow the model), with a weaker fact base. **Needs legal review** before commercial use.

**R10. Bengali offline voice (unknown).** `vits-mimic3-bn-multi_low`: the shipped README gives only the source repository. Upstream says "See LICENSE files" but none are in the upstream folder listing. Training data is OpenSLR 37 (CC BY-SA 4.0: attribution required, share-alike on adaptations) and CMU Indic (licence not verified). Licence of the model: **UNKNOWN**. Attribution to Google's Bengali corpus is required in any case.

**R11. Models without a licence file next to them.** Whisper base/small (MIT upstream), Silero VAD v5 (MIT upstream), SFace (Apache-2.0 in OpenCV Zoo; the shipped file was not hash-matched to upstream), MediaPipe hand and face landmarker (Apache-2.0 per Google's model documentation). Low risk, but each licence is asserted from upstream, not from a file in this tree. Fix by shipping the upstream licence files beside the models.

### P3: housekeeping

**R12. `buffers` 0.1.1 (npm): UNKNOWN.** No licence in `package.json`, README or the npm registry record. It is a transitive dependency of `exceljs` (via `unzipper` / `binary`). The author's other packages are MIT, but that is not a licence grant. Either accept the risk knowingly or replace the Excel path.

**R13. Renderer bundle cannot be fully attributed.** `dist/` is a prebuilt bundle with no manifest. React 19.2.5, lucide-react 0.562.0, mermaid 11.14.0, DOMPurify 3.3.1, onnxruntime-web, MediaPipe, Supabase JS and `@google/genai` were identified from banners; the rest (59 Apache-2.0 banners and unmarked code in a 4.2 MB file) cannot be named. A complete notice needs the original build's lockfile, which this repository does not have. This resolves itself when the renderer is rebuilt from source.

**R14. MPL-2.0 packages** (`web-push`, `certifi`, `tqdm`; DOMPurify is dual Apache/MPL). File-level copyleft: only changes to those files must be published. They are used unmodified, so the obligation is notice only.

**R15. Apache-2.0 NOTICE files.** 48 Apache-2.0 packages plus the Apache models. Apache-2.0 requires passing on any `NOTICE` file a package ships. Not collected yet.

**R16. Fonts.** Barlow, Barlow Condensed and JetBrains Mono `.woff2` files ship without the SIL OFL 1.1 text; OFL requires the licence to accompany the fonts. Inter, Outfit, IBM Plex Mono and JetBrains Mono are also fetched from `fonts.googleapis.com` at run time, which sends the user's IP address to Google (a privacy-notice item, and it breaks offline use); self-hosting them with the OFL text removes both issues.

## 4. Services with terms that matter for a commercial product

One line each on what a commercial distributor must check. None of this is legal advice.

| Service | Where used | What to check |
|---|---|---|
| Google Gemini API | Main process and renderer (`generativelanguage.googleapis.com`, `@google/genai`) | Gemini API Additional Terms: free-tier data may be used by Google for training and is not for users in the EEA/UK/Switzerland; age limits; keys are per-developer. With bring-your-own-key the user is the contracting party; say so in the app's terms. **Needs legal review** if the product ever supplies its own key. |
| Anthropic API and Claude Agent SDK | Voice engine agent (`claude_agent_sdk`), web search | Commercial Terms and Usage Policy; the Agent SDK's rules on branding (a product may not present itself as Claude Code) and on redistributing the CLI binary (R2); whether end users may sign in with consumer Claude subscriptions inside a third-party product. **Needs legal review.** |
| OpenRouter | Model routing in main process and engine | Terms of Service plus the terms of each underlying model provider, which pass through; per-model data-retention and training settings. |
| Groq | `jarvis-voice/jarvis_voice/providers.py` | Groq Cloud terms and the licence of each hosted model (for example Llama community licences have their own acceptable-use terms). |
| Google Web Speech API via SpeechRecognition | `wake_word_bg.py` online fallback (`recognize_google` with the library's built-in default key) | The library's own documentation says the default key is for personal or testing use only and may be revoked. Not suitable for a distributed product; use the offline wake word only, or a properly licensed speech API. **Needs legal review** if kept. |
| Supabase | `electron/cloud.json`, `supabase/*.sql`, account and push features | Supabase terms and DPA; the operator becomes a data controller for account data (GDPR and similar: privacy policy, deletion, breach duties). The project URL and publishable key are in the repository; confirm row-level security is the only thing they expose. |
| Google sign-in | `account.signInWithGoogle` in the main process | Google API Services User Data Policy, OAuth consent-screen verification for a public app, and Google's sign-in branding guidelines. |
| Cloudflare Pages | Phone companion site (`*.pages.dev` in `electron/cloud.json`) | Cloudflare Self-Serve Subscription Agreement; acceptable-use limits on the free plan; who owns the account the product depends on. |
| Metered TURN | `phone/app.js` (WebRTC relay) | Metered's terms and plan quotas; the relay is configured through a credentials link (`turnUrl` in the phone site's config), and anyone who obtains that link can use the relay, so cost and abuse exposure sit with the account owner. |
| Google Fonts | `dist/index.html`, renderer CSS | See R16: IP address disclosure to Google; has been the subject of GDPR rulings in Germany. Self-host. |
| DuckDuckGo (search scraping) | `jarvis-voice/jarvis_voice/research.py`, `electron/services/media-finder.js` | No public API contract covers automated querying; DuckDuckGo's terms do not grant commercial scraping rights. **Needs legal review**, or switch to a licensed search API. |
| Ollama (local) | Memory embeddings, local brain | Ollama itself is MIT and is not shipped. Each model the user pulls has its own licence; the app should not imply a licence it cannot give. |

## 5. Options for the project licence

The choice belongs to the owner. Whatever is chosen applies only to the original parts (section 1).

| Option | What it means | Consequences |
|---|---|---|
| A. Proprietary, all rights reserved (the current default, made explicit) | Add a short proprietary `LICENSE` and an end-user licence agreement for the installer. | Simplest. Compatible with keeping source private. Does not make the ported parts shippable (R1). Copyleft items R4 to R8 still need their notices and source offers, and R4/R5 may conflict with a closed engine process. |
| B. Source-available (for example Business Source License, PolyForm Noncommercial, or a custom "view only" licence) | Source can be read, use is restricted. | Publishing the repository would publish the vendor's code, which the owner has no right to do. Only possible after the ported parts are removed from the published tree and its history. Not an OSI open-source licence; cannot be called "open source". |
| C. MIT or Apache-2.0 for original parts only, ported parts excluded | A permissive licence on files the owner actually wrote, with the ported parts kept out of the licensed, published tree. | Needs a clean file-level boundary from SOURCE_PROVENANCE.md and a repository (and git history) that does not contain the ported files. What is left may not run on its own until the ported parts are rewritten. Apache-2.0 adds a patent grant and a NOTICE mechanism; MIT is shorter. The GPL items (R4 to R7) must be removed or isolated first, or the combined distribution cannot be offered under purely permissive terms. |
| D. GPL-3.0 for original parts | Copyleft licence. | Removes the tension with espeak-ng, FLAC, x264/x265 and MouseInfo. Does not remove R1, R2 or R3: the vendor's code and the Claude Code binary cannot be put under GPL by the owner, and GPL does not cure a non-commercial data restriction. Rules out a closed commercial edition unless the owner keeps sole copyright and dual-licenses. |

## 6. What must happen before each kind of use

### Private personal use (owner's own machine, nothing given to anyone)

1. Nothing in the open-source licences is triggered: GPL, LGPL, MPL and Apache obligations attach to distribution.
2. The research-only data terms (R3, R9) and the reference vendor's rights (R1) do not depend on distribution. Personal, non-commercial experimentation is the lowest-risk use, but it is not the same as permission. Owner's decision, already recorded in DECISIONS.md 0004.
3. Service terms still apply to the owner's own API keys (section 4).

### Commercial distribution (installer given or sold to others)

1. Resolve R1: replace every ported part or obtain written permission from the vendor. Nothing else matters until this is done.
2. Resolve R2: stop bundling `claude.exe`, or get confirmation that redistribution is allowed.
3. Replace the English voice (R3); decide the wake-word model (R9) and the Bengali voice (R10) after legal review.
4. Decide espeak-ng (R4) and the x264/x265 DLLs (R5): remove, isolate, or accept GPL terms for the affected process, after legal review.
5. Remove the unused FLAC binaries from the shipped runtimes (R6), or comply with GPL for them. (`MouseInfo` and `PyMsgBox`, R7: removed 22 Dec 2026.)
6. Ship the notices: THIRD_PARTY_NOTICES.md, full licence texts (MIT, ISC, BSD variants, Apache-2.0, MPL-2.0, LGPL-2.1, LGPL-3.0, GPL-2.0, GPL-3.0, PSF-2.0, OFL-1.1, CC BY-SA 4.0), Apache `NOTICE` files, and a written source offer for every GPL and LGPL component. Show them from an "About / Licences" screen and install them beside the executable.
7. Resolve or accept `buffers` (R12); rebuild the renderer from source so its notice is complete (R13).
8. Self-host fonts with the OFL text (R16).
9. Pick the project licence (section 5) and write the EULA, privacy policy and terms of service; complete the service checks in section 4.
10. Add licence checking to the build so a new GPL or unknown-licence dependency fails the release.

### Open-source release (publishing the repository)

1. Everything under commercial distribution items 1 to 5, because publishing source is distribution.
2. Remove the ported parts from the published tree **and from its git history** (a fresh repository is the reliable way); the current history contains them from the port commit onward.
3. Remove binaries that cannot be relicensed or republished: `claude.exe`, the research-data voice, unlicensed media.
4. Remove project-specific identifiers that should not be public (`electron/cloud.json` Supabase URL and key, any Metered `turnUrl` in the phone site's config).
5. Add `LICENSE`, `NOTICE` (if Apache-2.0), and THIRD_PARTY_NOTICES.md at the root; set the `license` field in `package.json` to match.
6. Confirm every remaining dependency is compatible with the chosen licence (the GPL items are not compatible with a permissive-only distribution).

### What a release must include (checklist)

- `THIRD_PARTY_NOTICES.md`, regenerated for that build.
- A `licenses/` folder with the full text of every licence named in it.
- `NOTICE` files from Apache-2.0 packages.
- Written source offer (or download link to exact sources) for GPL and LGPL components.
- `LICENSE.electron.txt` and `LICENSES.chromium.html` (already added by electron-builder).
- CPython's `LICENSE.txt` and the licence files of its bundled libraries.
- Model cards and licence files beside each model; OFL text beside the fonts.

## 7. Needs legal review

1. Rights in the code, prompts, personas and media ported from the reference app, and what "replaced" must mean to be safe (R1).
2. Redistribution of Anthropic's Claude Code binary inside a third-party installer, and Agent SDK branding and sign-in rules (R2).
3. Whether the Lessac research-only data licence reaches the trained Piper voice, and the same question for GigaSpeech and the wake-word model (R3, R9).
4. Reach of GPL-3.0 from espeak-ng (code and data) over the voice engine process (R4).
5. Shipping GPL x264/x265 DLLs next to an "LGPL" FFmpeg, and codec patent licensing (R5).
6. Licence of the Mimic 3 Bengali voice and the share-alike effect of CC BY-SA 4.0 training data (R10).
7. Whether per-process separation (Electron app, voice engine, computer engine, wake listener) is enough to treat GPL components as aggregation.
8. Use of Google's Web Speech endpoint through SpeechRecognition's default key, and DuckDuckGo scraping, in a commercial product (section 4).
9. Data-protection duties created by Supabase accounts, Google sign-in, push notifications and Google Fonts requests.
10. `buffers` 0.1.1 with no stated licence (R12).
11. Unidentified components in the prebuilt renderer bundle (R13).

## 8. Limits of this audit

- Licences come from package metadata and shipped licence files; individual source files were not scanned for differing headers.
- Upstream pages read on 2026-12-03: the Lessac Blizzard 2013 licence, OpenSLR 37, the OpenCV Zoo SFace licence, the Mimic 3 voice folder listing, the PyPI record for `gui-agents`, the npm record for `buffers`. Everything else is from files on disk.
- Not verified: espeak-ng linkage inside sherpa-onnx binaries; GigaSpeech's access terms; CMU Indic licence; that shipped model files are byte-identical to their upstream releases; licences of the GCC runtime DLLs and PocketSphinx data beyond their upstream reputation.
- `gui-agents` 0.3.2 (Agent S3) declared Apache-2.0 only through a classifier; it has no `License` field and its PyPI record has none either. It no longer ships (the computer sidecar was retired on 22 Dec 2026).
- Services were identified by searching the source for endpoints; a service reached only through user configuration would not appear.

## Consolidation audit, 9 Dec 2026, commit acd6f94

Scope: point 2 of the owner's consolidation plan (ownership, third-party licences, distribution restrictions). `git rev-parse HEAD` = `acd6f9493a2b...` (matches the baseline). Nothing in the code was changed. Engineering record, not legal advice. Provenance detail (reference vendor, the four third-party repos, the owner's repos) is in [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md), section "Consolidation audit, 9 Dec 2026"; this section states the licensing consequence. Rows added to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) are listed at the end.

### A. What the installer ships (from `electron-builder.yml` at acd6f94)

| Shipped item | Config line | Contents that matter for licensing |
|---|---|---|
| `electron/**`, `dist/**`, `phone/**`, `package.json` into `app.asar` | `electron-builder.yml` 24-30 | npm production tree (via `package.json`), the classic UI (`dist/assets`, `dist/index.html`: vendor build output), `dist/next` (new UI build), `dist/audio`, `dist/avatar`, `dist/earth`, `dist/onboarding`, `dist/tour` (narration mp3), `dist/facelock` (SFace, MediaPipe face model, ONNX Runtime Web, fonts), `dist/mediapipe`, `dist/vendor/mermaid.min.js` |
| `jarvis-voice`, `jarvis-computer`, `wake_word_bg.py`, `extensions/jarvis-chrome` | 32-43 | engine source (partly reference-derived, see SOURCE_PROVENANCE.md) |
| `videos` | 44-45 | 6 mp4 files, byte-identical to the reference installer's videos |
| `voice-runtime`, `computer-runtime`, `wake-runtime` | 46-51 | whole venvs, including `claude.exe` (342,408,352 bytes), sherpa-onnx native modules, PyAV `av.libs` (x264/x265), and `voice-runtime/models/offline/` (Whisper base and small, Piper Lessac, Mimic 3 Bengali, GigaSpeech KWS, Silero VAD; about 648 MB). *Note of 16 Dec 2026: the People model folders `speaker/` and `sherpa-onnx-pyannote-segmentation-3-0/` are filtered out of this copy; see the update of that date.* |
| `release/stage/python-runtime` | 52-53 | CPython 3.11 (PSF) and its bundled libraries |

Not shipped: `src/` (only its build in `dist/next`), `docs/`, `tests/`, `tools/`, `supabase/`. **No licence texts, NOTICE files or third-party notices are in the `files` or `extraResources` lists.** The only installer on disk, `release/Jarvis-Setup-1.0.0.exe` (935,948,257 bytes, 3 Dec 2026), predates acd6f94 (its `win-unpacked/resources` has no `jarvis-chrome`), so no installer built from acd6f94 was inspected. Its root holds only Electron's `LICENSE.electron.txt` and `LICENSES.chromium.html`.

No Kokoro voice, openWakeWord or Porcupine model is in this repository or its runtimes (`git grep -il kokoro` hits only docs, two research tests, the MediaPipe WASM binary and the reference bundles; no such model folder exists under `voice-runtime/models`).

### B. Dependency inventory, re-read at acd6f94

Method: npm from `pnpm-lock.yaml` (importer `.`, snapshot closure) with each licence read from `node_modules/.pnpm/<pkg>/node_modules/<pkg>/package.json` and the licence files beside it; Python from `importlib.metadata` run by each venv's own interpreter (`-I`). No network. Script and raw output were kept in the session scratchpad, outside the repository.

| Tree | Entries | Use | Result |
|---|---:|---|---|
| npm production closure | 331 installed (plus 9 non-Windows `@napi-rs/canvas-*` optional binaries not installed) | runtime, in `app.asar` | Unchanged since 3 Dec: 264 MIT, 21 ISC, 17 BSD-3-Clause, 12 Apache-2.0, 5 BSD-2-Clause, 2 BlueOak-1.0.0, 2 0BSD, 1 each Unlicense, Python-2.0 (`argparse`), MPL-2.0 (`web-push`), MIT/X11, BSD, MIT AND Zlib, MIT OR GPL-3.0-or-later (`jszip`, MIT chosen), and 1 with **no licence** (`buffers` 0.1.1). No GPL-only, AGPL, SSPL or non-commercial package. |
| npm packages compiled into the new UI (`dist/next`) | 32 in the closure of `react`, `react-dom`, `three`, `@pipecat-ai/client-js`, `@pipecat-ai/small-webrtc-transport`, `@mediapipe/tasks-vision`, `@fontsource/orbitron` | bundled (they are devDependencies, but their code ships) | MIT, BSD-2-Clause, Apache-2.0 (`@mediapipe/tasks-vision`, `rxjs`), 0BSD (`tslib`), OFL-1.1 (Orbitron). All permit closed-source commercial use with notice. `@pipecat-ai/client-js` and `@mediapipe/tasks-vision` ship **no licence file** in their packages. |
| Other npm devDependencies | about 376 | build and test only, not shipped | Includes MPL-2.0 `lightningcss` (build tool) and WTFPL items; no obligation for the product. |
| voice-runtime venv | 106 (100 on 3 Dec) | runtime, shipped | New since 3 Dec: `et_xmlfile` 2.0.0 MIT, `lxml` 6.2.1 BSD-3-Clause, `openpyxl` 3.1.5 MIT, `python-docx` 1.2.0 MIT, `python-pptx` 1.0.2 MIT, `xlsxwriter` 3.3.5 BSD-2-Clause (`jarvis-voice/requirements.txt`, "owner approved 9 Dec 2026"). The venv matches `requirements.txt` exactly apart from pip, setuptools and wheel. LGPL: `num2words` (LGPL, version unstated), `soxr` (LGPL-2.1-or-later), and new: libiconv (LGPL-2.1) linked inside lxml's Windows wheel (`lxml-6.2.1.dist-info/licenses/LICENSES.txt`, "Binary wheels"; no separate DLL in `lxml/`). |
| computer-runtime venv | 49 | runtime, shipped | Same versions as the 3 Dec table. `mouseinfo` 0.1.3 GPLv3+ (0 licence files), `pymsgbox` 2.0.1 (licence field is a copyright line; classifier GPLv3+), `tqdm` and `certifi` MPL-2.0. `jarvis-computer/requirements.txt` lines 7-13 use `>=` ranges, so a rebuild can change versions and licences. |
| wake-runtime venv | 7 | runtime, shipped | Unchanged (PyAudio MIT, SpeechRecognition BSD-3-Clause with GPL FLAC executables inside). |

Packaged binaries and models, re-checked on disk:

- `claude_agent_sdk/_bundled/claude.exe` still present (342,408,352 bytes): proprietary.
- `av.libs/` still holds `libx264-165-*.dll` and `libx265-*.dll` (GPL-2.0-or-later).
- `speech_recognition/` still holds `flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64`, `flac-mac` (GPL-2.0-or-later).
- **espeak-ng is linked into sherpa-onnx (now verified).** `sherpa_onnx/lib/_sherpa_onnx.cp311-win_amd64.pyd` (21 matches for "espeak") and `sherpa-onnx-c-api.dll` (22) contain the espeak-ng API (`espeak_Initialize`, `espeak_ng_SetParameter`, `espeak_ng_SetOutputHooks`, ...), its internal error strings ("espeak: Bad intonation data", "espeak: No envelope"), the "eSpeak NG" product string and `piper-phonemize`. No separate espeak DLL exists. Command: `grep -a -o "espeak_[A-Za-z_]\{3,30\}" _sherpa_onnx.cp311-win_amd64.pyd | sort -u`.
- Offline models: unchanged since 3 Dec; still no licence file beside any of them (only `README.md` for the KWS and Bengali models, `MODEL_CARD` for Lessac). They were fetched from `https://github.com/k2-fsa/sherpa-onnx/releases/download` (`tools/fetch-offline-models.js` line 32), not from the reference.
- `dist/mediapipe/wasm/vision_wasm_internal.wasm` is byte-identical to `node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm` 0.10.35, and the `.js` loader is identical after line-ending normalisation (SHA-256 prefix `e7fd9858e8e8f221`). This upgrades that item from "by file name" to verified against the upstream npm release. `face_landmarker.task`, `hand_landmarker.task`, `sface.onnx` and the ONNX Runtime Web files remain unverified against upstream.
- The built new UI (`dist/next/assets/*.js`, built from the working tree at 18:00 on 9 Dec) contains **no licence banners**: `grep -c "Copyright\|@license"` returns 0 for all three chunks; only one `SPDX`/`BSD` hit in `index-*.js`. The Orbitron `woff`/`woff2` files ship without the OFL text.

### C. Status of the 3 Dec risk list at acd6f94

| Risk | Status | Evidence |
|---|---|---|
| R1 reference code and media | **Open**, and wider: the new UI also carries vendor content (SOURCE_PROVENANCE.md, PROV-02) | classic UI is still the default (`electron/main.js` 343-349 returns `'classic'`) |
| R2 `claude.exe` | Open | file present, section B |
| R3 Lessac voice | Open | model folder present |
| R4 espeak-ng | Open, **linkage now verified** | section B |
| R5 x264/x265 | Open | DLLs present |
| R6 FLAC | Open | executables present; `wake_word_bg.py` 628 still calls `recognize_google` |
| R7 MouseInfo / PyMsgBox | Fixed (22 Dec 2026) | `pyautogui`, which pulled both in, left `jarvis-computer/requirements.lock.txt` with the retired sidecar. `tools/setup-runtimes.js computer` now syncs the venv to the lock (`uv pip sync --require-hashes`, which also uninstalls what the lock does not name) and makes the venv again when the lock changed since it was built; the dev `computer-runtime/venv` was rebuilt that way on 22 Dec 2026 and holds only `numpy`, `pillow`, `pip`, `setuptools` and `wheel`. `tools/check-package.js` fails a build whose shipped computer venv holds a package outside the lock or files no package owns |
| R8 LGPL | Open, one more item (libiconv in lxml) | section B |
| R9 GigaSpeech KWS, R10 Bengali voice | Open | models present |
| R11 models without licence files | Open; MediaPipe WASM now verified upstream | section B |
| R12 `buffers` | Open | `package.json` has no `license` field |
| R13 classic renderer bundle | Open | unchanged files under `dist/assets` |
| R14 MPL-2.0 | Open (notice only) | `web-push`, `certifi`, `tqdm` |
| R15 Apache NOTICE files | Open. The Apache packages that ship a NOTICE are all Python: `aiofiles`, `propcache`, `requests`, `wait_for2`, `yarl` (voice) and `requests` (computer); they reach the installer inside the venvs but are not collected anywhere. No shipped npm package has a NOTICE file. | `find .../site-packages -maxdepth 3 -iname "NOTICE*"` |
| R16 fonts | Open; also Orbitron in `dist/next` | section B |

### D. Findings

Format: ID · file · lines · severity · root cause · user impact · proposed fix · acceptance criteria · verification.

**LIC-01** · `electron-builder.yml` · 24-53; `electron/main.js` · 343-349 · **Critical** · The installer packs the reference vendor's compiled UI, media, engine code and videos (SOURCE_PROVENANCE.md, PROV-01), and the classic UI is still the default page. · Nobody, including the owner, can lawfully license or sell this build to anyone; `supabase/billing.sql` line 1 ("the lifetime licence") shows a paid release is planned. · Replace every reference-derived file that ships, or obtain written permission from the vendor; until then make the new UI the default and stop shipping `dist/assets`, `dist/index.html`, `dist/audio`, `dist/avatar`, `dist/earth`, `dist/onboarding`, `dist/tour`, `videos/`. · A provenance re-run over the files the installer actually contains finds 0 REFERENCE_UNCHANGED and 0 REFERENCE_MODIFIED files. · Open.

**LIC-02** · `electron-builder.yml` · 46-47 (`voice-runtime`) · **Critical** · `claude-agent-sdk` 0.2.178 carries Anthropic's proprietary `claude.exe` and the whole venv is copied into the installer. · Redistribution of a proprietary binary under terms the project has not checked. · Legal review of Anthropic's terms for the Agent SDK; engineering options: exclude `claude_agent_sdk/_bundled/` from the packaged venv and have the user install Claude Code, or fetch it at first run. · Installer contains no `claude.exe`, or written confirmation that redistribution is allowed is filed in `docs/DECISIONS.md`. · Open.

**LIC-03** · `electron-builder.yml` · 24-30 and 32-53; `src/renderer/vite.config.mts` · 25-33 · **High** · No step collects licence texts or notices: the installer ships none beyond Electron's two files, and the Vite build drops every licence comment from `dist/next` (section B). `@pipecat-ai/client-js` 1.18.0 and `@mediapipe/tasks-vision` 0.10.35 ship no licence file to copy, and the Orbitron OFL text is not copied. · Every MIT, BSD, ISC, Apache-2.0, OFL, MPL, LGPL and GPL component in the installer is redistributed without its required notice: a licence breach on the first copy given to anyone. · Add a build step in `tools/prepare-dist.js` (no new dependency) that writes a `licenses/` folder: the licence file of every shipped npm package (closure from `pnpm-lock.yaml`), of every venv package (`*.dist-info/licenses`), Apache NOTICE files, the GPL/LGPL texts with a written source offer, the model cards, OFL for the fonts, and the full texts for the two packages that ship none; add `licenses/` and THIRD_PARTY_NOTICES.md to `extraResources`; show them from Settings > About. Fail the build when a shipped package has no licence or a GPL/AGPL/SSPL/non-commercial licence not on an allowlist. · A built installer contains `licenses/` with one entry per shipped component; the check fails on a test package with no licence. · Open.

**LIC-04** · `voice-runtime/venv/Lib/site-packages/sherpa_onnx/lib/_sherpa_onnx.cp311-win_amd64.pyd`, `sherpa-onnx-c-api.dll`; imported at `jarvis-voice/jarvis_voice/offline_voice.py` 194, 220 and `wake_word_bg.py` 363, 524 · n/a (binary) · **High** · sherpa-onnx 1.13.8 statically contains GPL-3.0-or-later espeak-ng (verified, section B). `jarvis-voice/requirements.txt` 117-119 pins 1.x on purpose because 2.x dropped this frontend. · The voice engine process loads GPL code in-process. If GPL reaches that process, it cannot be shipped with proprietary or reference-derived code in the same process. · Legal review (LICENSING section 7, item 4). Engineering options: make the offline voices an optional separate download outside the installer; or move offline TTS into its own small process with only open-source code; or upgrade to sherpa-onnx 2.x with voices that need no espeak (needs a voice choice and an owner decision). · Legal answer filed, or no shipped binary contains `espeak_` symbols in a process that also loads non-GPL-compatible code. · Open.

**LIC-05** · `voice-runtime/models/offline/vits-piper-en_US-lessac-medium-int8/` · n/a · **High** · Voice trained on research-only data (R3). · A commercial release ships a voice whose training data excludes commercial use. · Replace with a voice trained on CC0, CC BY or public-domain data before any paid release. · Model folder absent from the installer, or a legal opinion filed. · Open.

**LIC-06** · `voice-runtime/venv/Lib/site-packages/av.libs/libx264-165-*.dll`, `libx265-*.dll` · n/a · **Medium** · PyAV wheel bundles GPL encoders; only needed through `aiortc`. · GPL source-offer duty and codec-patent questions for an audio-only use. · Test removing the two DLLs from the packaged runtime (audio path only), or drop the WebRTC transport from the shipped runtime. · Packaged runtime has no x264/x265 DLL and the voice tests pass. · Open.

**LIC-07** · `computer-runtime/venv` (`mouseinfo` 0.1.3, `pymsgbox` 2.0.1); `jarvis-computer/requirements.txt` · 7-13 · **Medium** · GPL-3.0+ packages pulled in by PyAutoGUI; requirements unpinned. · GPL obligations for code the product does not call; licence set can change on rebuild. · After a test run, exclude both packages from the packaged runtime; pin `jarvis-computer/requirements.txt` with `==` as the voice engine does. · Packaged runtime lacks both; requirements are fully pinned. · Fixed (22 Dec 2026): `pyautogui` left with the retired sidecar; the lock is hashed and exact (INS-07). `tools/setup-runtimes.js computer` now syncs the venv to the lock (`uv pip sync --require-hashes`, which also uninstalls what the lock does not name) and makes the venv again when the lock changed since it was built; the dev `computer-runtime/venv` was rebuilt that way on 22 Dec 2026 and holds only `numpy`, `pillow`, `pip`, `setuptools` and `wheel`. `tools/check-package.js` fails a build whose shipped computer venv holds a package outside the lock or files no package owns.

**LIC-08** · `src/renderer/i18n/en.ts` · 7 (`'app.brand': 'J.A.R.V.I.S.'`); `src/renderer/features/home/orbScene.ts` · 4-5; `package.json` productName; `tools/lang-rules.js` · 199-201 · **Medium** · The product and brand use the names of Marvel characters (J.A.R.V.I.S., Ultron); the lang-rules show the reference prompts described the persona as "J.A.R.V.I.S. from Iron Man" (those lines are replacement patterns that remove that wording). · Trademark and character-rights exposure in a commercial product; not a copyright licence question and not answerable from the repository. · Legal review of the product name and brand before release; consider a distinct name. · Decision filed in `docs/DECISIONS.md`. · Open.

**LIC-09** · `src/renderer/features/home/orbScene.ts` · 4-5; `docs/THIRD_PARTY_NOTICES.md` section 2a · **Medium** · The orb is a port of the owner's design file, itself "refactored from the Ultron orb by Sagar Tamang (MIT)". The design file and Sagar Tamang's licence text and copyright line are not in the repository. · MIT requires the copyright and permission notice in copies; it is missing. · Owner supplies the design file and the upstream source; add the exact MIT notice to THIRD_PARTY_NOTICES.md and the shipped `licenses/`. · Notice text present with a source URL. · Open, **needs owner confirmation**.

**LIC-10** · `voice-runtime/models/offline/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/`, `vits-mimic3-bn-multi_low/` · n/a · **Medium** · Wake-word model trained on GigaSpeech (access terms not verified, R9); Bengali voice with no stated licence and CC BY-SA training data (R10). · Possible non-commercial restriction; unknown licence. · Legal review; or replace. · Decision filed. · Open.

**LIC-11** · `voice-runtime/venv` (`num2words`, `soxr`, `soundfile`, `av.libs`, `lxml`) · n/a · **Low** · LGPL libraries, now including libiconv linked into lxml 6.2.1 (added 9 Dec). · LGPL texts and a source offer must ship; static linkage inside lxml is lxml's (open-source) binary, so relinking remains possible by rebuilding lxml. · Covered by the LIC-03 build step: LGPL-2.1/3.0 texts plus a source offer naming each library and version. · `licenses/` holds them. · Open.

**LIC-12** · `wake-runtime/venv/Lib/site-packages/speech_recognition/flac-*`; `wake_word_bg.py` · 628 · **Low** · GPL FLAC executables (three are for other OSes) and the library's built-in Google Web Speech key. · GPL source offer; a key that the library itself marks for personal or testing use. · Remove the non-Windows FLAC binaries from the packaged runtime; ship `LICENSE-FLAC.txt` and a source offer; decide on the online fallback (legal). · Packaged runtime holds only `flac-win32.exe` with its licence, or no FLAC. · Open.

**LIC-13** · `pnpm-lock.yaml` (`buffers@0.1.1`, via `exceljs`) · n/a · **Low** · No licence stated (R12). · No grant to redistribute. · Accept knowingly (owner) or replace the Excel path. · Decision filed. · Open.

**LIC-14** · model folders under `voice-runtime/models/offline/`, `dist/facelock/`, `dist/mediapipe/` · n/a · **Low** · Licence asserted from upstream, no licence file beside the model (R11). · Weak record of the grant. · Ship the upstream licence file with each model; hash-match `sface.onnx`, `face_landmarker.task`, `hand_landmarker.task` and the ONNX Runtime Web files against upstream releases. · Licence file beside every model; hashes recorded. · Open (MediaPipe WASM verified, section B).

**LIC-15** · `release/` · n/a · **Info** · The only installer on disk is from 3 Dec. · What ships at acd6f94 was read from the build config, not from a built installer. · Build an installer from the baseline and list its `resources/` and `app.asar` (`npx asar list`). · Listing filed. · Not verified: building an installer was outside this task.

Counts: Critical 2, High 3, Medium 5, Low 4, Info 1. Provenance findings (PROV-xx) are counted in SOURCE_PROVENANCE.md.

### E. What can and cannot be concluded

- **Can:** licences of every installed npm and Python package (from files on disk); which binaries and models the build config ships; that espeak-ng is inside sherpa-onnx's binaries; that the MediaPipe WASM matches upstream 0.10.35.
- **Cannot, from the repository:** whether Anthropic allows `claude.exe` redistribution; whether data restrictions follow trained models (Lessac, GigaSpeech); whether GPL reaches the voice engine process; trademark questions. These are **needs legal review**.
- **Needs owner confirmation:** the source and licence of the orb design file and Sagar Tamang's original (LIC-09); acceptance of `buffers` (LIC-13); the owner-repo authorship points in SOURCE_PROVENANCE.md (PROV-03, PROV-05).
- **Not verified:** the contents of an installer built from acd6f94 (LIC-15); upstream hashes of SFace, the MediaPipe `.task` models and ONNX Runtime Web; GigaSpeech and CMU Indic terms (no network used).

### F. Changes made to THIRD_PARTY_NOTICES.md in this audit

- Section 2a renamed to the whole new UI and given React, React DOM, scheduler, `@pipecat-ai/client-js`, `@pipecat-ai/small-webrtc-transport`, `@mediapipe/tasks-vision` and the transitive packages that can reach the bundle, with a note that the built files carry no banners.
- Section 3: rows for `et_xmlfile`, `lxml`, `openpyxl`, `python-docx`, `python-pptx`, `xlsxwriter`; package count 106.
- Section 7: espeak-ng row now states the verified linkage; rows for libiconv and libxml2/libxslt/libexslt inside lxml.

## Update, 14 Dec 2026: the classic interface is removed

Removed from the repository and so from the installer: the reference vendor's compiled renderer (`dist/index.html`, `dist/assets/`, 7 files), its de-obfuscated copy (`dist-src/`, 2 files), `dist/audio/` (16), `dist/avatar/` (3), `dist/earth/` (2), `dist/audio-processor-worklet.js`, `dist/vendor/mermaid.min.js`, the app-drawn additions `dist/jv-home.*` and `dist/jv-polish.*`, and the tools that patched the bundle (`tools/patch-bundle.js`, `tools/lang-rules.js`). The interface is now only the one built from `src/renderer`.

Effect on the findings above (statuses there are left as written on their dates):

- **R13** (renderer bundle cannot be attributed): the bundle is gone. The new interface's packages are the ones listed in section 2a.
- **LIC-01 / R1** (the installer packs the vendor's compiled UI): the compiled UI part no longer applies. The rest of LIC-01 is unchanged and still open: reference media and code elsewhere (see SOURCE_PROVENANCE.md, its 14 Dec note).
- Mermaid and the DOMPurify copy inside it are no longer shipped.

Not re-audited on this date: the full per-file comparison was not run again. The files are still in the Git history (decision of 9 Dec: no history rewrite).

## Update, 15 Dec 2026: every bundled model and voice (plan F11)

What the app ships that is a trained model or a voice, found by listing the model files in the tree (`.onnx`, `.task`, model folders) outside the package caches, plus the two inside the Pipecat package. The licence column says where it was read. Full rows with URLs are in THIRD_PARTY_NOTICES.md section 8.

| Model or voice | Used for | Licence | Read from | Risk for a paid product |
|---|---|---|---|---|
| Whisper base and small (sherpa-onnx int8) | offline speech recognition | MIT | upstream repository (no file ships with the export) | Low |
| Silero VAD v5 (two copies) | voice activity | MIT | upstream repository; the Pipecat copy also under Pipecat's BSD-2-Clause package licence | Low |
| Pipecat Smart Turn v3.2 | end of turn | BSD-2-Clause | `pipecat-ai/smart-turn` LICENSE, its Hugging Face card, and the installed package metadata (read 15 Dec) | Low; training data licence not named |
| sherpa-onnx keyword spotter (Zipformer 3.3M, GigaSpeech) | wake word | Apache-2.0 for the model | the shipped README (`license: Apache License 2.0`) | **Open (R9):** trained on GigaSpeech, whose audio terms limit use to non-commercial research |
| Piper `en_US-lessac-medium` | offline English voice | weights: none stated; data: Lessac Blizzard 2013, research only | the shipped MODEL_CARD and the Blizzard licence page | **High (R3):** do not ship in a paid build without a licence or a replacement voice |
| Mimic 3 `bn/multi_low` | offline Bangla voice | CC BY-SA 4.0 (repository and the OpenSLR 37 data folder); a permissive Carnegie Mellon notice for the CMU Indic data | upstream `mimic3-voices` LICENSE files (read 15 Dec) | **Medium (R10):** commercial use allowed, but attribution and share-alike apply to the voice and anything made from it |
| espeak-ng data (inside both VITS voices) | phonemes for the two voices | GPL-3.0-or-later | upstream | **Open (P1):** GPL obligations apply when the installer is given out |
| MediaPipe Face Landmarker and Hand Landmarker | Face Lock, gestures | Apache-2.0 | MediaPipe model documentation | Low |
| SFace | Face Lock recognition | Apache-2.0 | OpenCV Zoo `face_recognition_sface` LICENSE (read 3 Dec) | Low |

Voices that are not shipped: Gemini voices and every cloud brain run on the user's own key and fall under that provider's terms (section 4). Fonts are in THIRD_PARTY_NOTICES.md section 9; the phone page now also carries Orbitron (`phone/orbitron-700.woff2`, SIL OFL 1.1).

**What this changes:** R10 moves from "unknown" to a known share-alike licence. R3 (Lessac) and R9 (GigaSpeech) stay open and still block a paid build that includes those two models.

## Update, 16 Dec 2026: the two People models (speaker print, meeting segmentation)

Scope: the two model files the People feature brings in ([MULTI_USER_IDENTITY_PLAN.md](MULTI_USER_IDENTITY_PLAN.md), section 4). Engineering record, not legal advice. Every source named below was read on 2026-12-16. What could not be read is marked **not verified**, with the address someone must read. No accuracy figure is given here. Status words used: Pending, In progress, Implemented, Tested, Verified, Blocked.

### A. What the installer carries

**Neither model is in an installer.** `electron-builder.yml` copies `voice-runtime` whole, so its filter now also holds `!models/offline/speaker/**` and `!models/offline/sherpa-onnx-pyannote-segmentation-3-0/**`. The 15 Dec table gains no row, and the offline model folder an installer carries is still the six entries of the 9 Dec row.

- **Why:** the owner has not decided plan section 10, decision 2 (download size) and decision 6 (legal review of the speaker models' training data), and both models have open licence points (section D). When a decision is filed, delete the filter entry of each model that may ship.
- **On this PC:** both were fetched on 16 Dec: the speaker model file in `voice-runtime/models/offline/speaker/`, and the meeting model folder with `model.onnx`, `LICENSE` and `README.md`. Without the filter entries the next installer built here would carry them.
- **How they arrive:** only on request, `node tools/fetch-offline-models.js --speaker` and `--diarize`. `tools/` is not shipped, so a packaged app cannot fetch them.
- **Status of the exclusion:** Implemented and Tested, not Verified. Tested means a dry run of electron-builder 26.18.0's own file matcher over `voice-runtime`, with the filter read from the file: 18,799 files pass the old filter, 18,795 pass the new one, and the four files dropped are the speaker model and the three files of the meeting model folder. No installer was built (LIC-21).
- **What a packaged app does without them** (read in the code, not run): the voice engine reports the speaker model as not installed (`/beta/speaker` answers `available: false`), a voice sample for enrolment is refused with the reason `no_model` before it is sent to the engine, no voice print is made or saved, and the "who is speaking" tap is not started (code at aa8c450). Meeting notes are written down whole, without speaker labels (`jarvis-voice/jarvis_voice/diarize.py` and `meeting.py`, working files of 16 Dec, not yet committed).

### B. Speaker-print model: 3D-Speaker CAM++ `speech_campplus_sv_zh_en_16k-common_advanced`

| Point | What was read |
|---|---|
| File | `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`, 28,281,165 bytes, SHA-256 `53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b`. The hash pinned in `tools/fetch-offline-models.js`, the digest GitHub shows for the release file and the file on disk are the same. The release file was last uploaded on 2026-11-19: release files can be replaced, and the pinned hash is the guard. |
| Source | sherpa-onnx release `speaker-recongition-models` (the tag is spelled that way). Its note: "Each model has its own license. Please see the corresponding repository for the specific license of a given model." The file's own metadata names the ModelScope card `iic/speech_campplus_sv_zh_en_16k-common_advanced` and the framework `3d-speaker`. The `.onnx` is the sherpa-onnx project's conversion (`scripts/3dspeaker/`) of the card's PyTorch file. |
| Licence of the weights | **Apache-2.0**, from the ModelScope model card (`license: Apache License 2.0` in the card and in the site's record of the model; no licence text or link is attached). Publisher: the `iic` account, Tongyi Lab. The 3D-Speaker repository says "3D-Speaker is released under the Apache License 2.0" and "All pretrained models are released on Modelscope"; it has no separate line on the licence of model weights. No licence file ships with the `.onnx`. |
| Training data | **Not named.** The card says only (translated) "This model is trained with large-scale Chinese and English speaker datasets", and its data set field is empty. The repository's code calls it "CAM++ trained on a large-scale Chinese-English corpus". The toolkit's paper (arXiv 2403.19971) says of the ModelScope models as a group that they "are trained on public and large-scale in-house data". The card names CN-Celeb and VoxCeleb only as test sets. |
| Terms of that data | **Not verified, and not possible from public sources:** no source read says which recordings were used, whose they are, or on what terms. |
| Commercial use | **Unclear.** Apache-2.0 allows commercial use of what it covers. No source read speaks about commercial use of this model, and the question of R3 and R9 (does a limit on the training recordings follow the model) cannot be answered while the data is unnamed. |

Read from: the release through the GitHub API (`api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/speaker-recongition-models`); the model card and its file list through the ModelScope API (the page itself, https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced, needs a browser); https://github.com/modelscope/3D-Speaker (`README.md`, `LICENSE`, `speakerlab/bin/infer_sv.py`); the paper in its ar5iv copy (`ar5iv.labs.arxiv.org/html/2403.19971`); the export scripts in https://github.com/k2-fsa/sherpa-onnx/tree/master/scripts/3dspeaker.

### C. Meeting model: pyannote segmentation 3.0, sherpa-onnx export

| Point | What was read |
|---|---|
| Files | Archive `sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`, 6,958,444 bytes, SHA-256 `24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488` as downloaded on 16 Dec (GitHub shows no digest for this file; it was uploaded on 2024-10-08). Inside: `model.onnx` (5,992,913 bytes, SHA-256 `220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079`), `model.int8.onnx`, `LICENSE`, `README.md` and seven scripts of the converter. The tool pins the hashes of `model.onnx` and `LICENSE`, both match the archive, and it deletes the int8 copy and the scripts. |
| Source | sherpa-onnx release `speaker-segmentation-models`. The archive's README: "Models in this file are converted from https://huggingface.co/pyannote/segmentation-3.0/tree/main". The export script (`scripts/pyannote/segmentation/run.sh`) takes the weights from a copy at `huggingface.co/csukuangfj/pyannote-models`, not from the publisher's own page. |
| Licence of the weights | **MIT**, from the Hugging Face record of `pyannote/segmentation-3.0` (`license: mit`) and from the text at its gate: "this model uses MIT license and will always remain open-source". The `LICENSE` in the archive is the MIT text with "Copyright (c) 2022 CNRS"; the export script writes it, it is not a copy of the publisher's file. **Not verified:** the publisher's LICENSE file (HTTP 401 without a login), https://huggingface.co/pyannote/segmentation-3.0/blob/main/LICENSE. |
| Conditions at the publisher's page | The page is gated: a visitor must log in and give a company or university and a website before the files can be downloaded. The gate text sets no limit on use. Whether it matters that the export took the weights from a copy outside the gate was not judged. |
| Training data | Model card: "the combination of the training sets of AISHELL, AliMeeting, AMI, AVA-AVD, DIHARD, Ego4D, MSDWild, REPERE, and VoxConverse". The paper the card points to (arXiv 2310.13025) names the versions AISHELL-4, DIHARD III, Ego4D v1, REPERE phase 2 and VoxConverse v0.3. Its own experiments use a somewhat different mix, so for the released weights the card is taken as the record. |
| Commercial use | **Unclear.** MIT allows commercial use of what it covers. The terms of the training data are mixed (next table): one set is research only and excludes commercial use, one is sold under separate non-commercial and commercial licences, one states no licence, one was not verified. It is the open question of R3 and R9 again: does a limit on the recordings follow the trained model. |

Terms of the nine training sets:

| Data set | Terms as read on 2026-12-16 | Read from |
|---|---|---|
| AISHELL-4 | CC BY-SA 4.0 | https://www.openslr.org/111/ |
| AliMeeting | CC BY-SA 4.0 | https://www.openslr.org/119/ |
| AMI | CC BY 4.0 | https://groups.inf.ed.ac.uk/ami/corpus/license.shtml |
| AVA-AVD | **No licence stated** in its repository. It labels 117 videos of Google's AVA set. Google's AVA page gives CC BY 4.0 for what it lists; the videos are on YouTube | https://github.com/zcxu-eric/AVA-AVD , https://research.google.com/ava/download.html |
| DIHARD III | **Not verified:** the LDC catalogue could not be read (its site certificate had expired). The challenge page says only that the data was free of charge for participants | https://catalog.ldc.upenn.edu/LDC2022S12 , https://catalog.ldc.upenn.edu/LDC2022S14 |
| Ego4D | A signed agreement per institution. The published draft allows training machine-learning models for the purposes it lists and says such models "may be used for academic, commercial, or noncommercial purposes". Whether "who speaks when" is one of those purposes was not judged | https://ego4d-data.org/pdfs/Ego4D-Licenses-Draft.pdf |
| MSDWild | **Research only, commercial use excluded.** Licence agreement: "The database is solely made available for research use; data cannot be used for any commercial purpose." README: "The database is ONLY for research purposes." | https://github.com/X-LANCE/MSDWILD (`MSDWILD_license_agreement.pdf`) |
| REPERE | Sold by ELRA under three separate licences: non-commercial use, evaluation use, commercial use. Which one the model's authors held is not published | https://catalogue.elra.info/en-us/repository/browse/ELRA-E0044/ |
| VoxConverse | "available to download for research purposes under a Creative Commons Attribution 4.0 International License. The copyright remains with the original owners of the video." The same page says "commercial/research purposes" for VoxCeleb | https://www.robots.ox.ac.uk/~vgg/data/voxconverse/ |

Read from, besides the addresses in the table: the release through the GitHub API (`api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/speaker-segmentation-models`) and the archive itself; the sherpa-onnx export script and its documentation (https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/index.html); the Hugging Face record and public page of https://huggingface.co/pyannote/segmentation-3.0; the paper at https://arxiv.org/abs/2310.13025.

### D. Findings

Format as in the 9 Dec audit: ID · file · lines · severity · root cause · user impact · proposed fix · acceptance criteria · status.

**LIC-16** · `voice-runtime/models/offline/speaker/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`; `tools/fetch-offline-models.js` (`SPEAKER_MODELS`) · n/a · **Medium** · No source read names the recordings the speaker-print model was trained on (section B); the toolkit's paper says its ModelScope models use "public and large-scale in-house data". · The terms of the training voices cannot be checked, so commercial use of the model is unclear. Same question as R3 and R9, with no data licence to read. · Legal review (plan section 10, decision 6). Ask the publisher (Tongyi Lab, the `iic` account on ModelScope) in writing which data sets were used and whether the weights may be used in a paid product; or pick a speaker model whose training data is named and allows it. · A written answer or a legal opinion is filed in `docs/DECISIONS.md`, or the model is replaced. · Pending. The model stays out of the installer until then.

**LIC-17** · the same model file · n/a · **Low** · The Apache-2.0 licence is taken from the model card. No licence text ships with the `.onnx`, the card attaches none, and the release that hosts the converted file says only "Each model has its own license". · A weak record of the grant; Apache-2.0 asks that recipients get a copy of the licence. · If the model ever ships: put the Apache-2.0 text and a short notice (model name, publisher, card address, "converted to ONNX by the sherpa-onnx project") beside it, as LIC-14 asks for the other models. · Licence text and notice sit beside the model in every build that carries it. · Pending.

**LIC-18** · `voice-runtime/models/offline/sherpa-onnx-pyannote-segmentation-3-0/model.onnx`; `tools/fetch-offline-models.js` (`DIARIZE_MODELS`) · n/a · **High** · The meeting model was trained on nine data sets with different terms (section C): MSDWild is research only and excludes commercial use, REPERE is sold under separate non-commercial and commercial licences and the one held is not published, AVA-AVD states no licence, AISHELL-4 and AliMeeting are share-alike. · A paid product would carry a model made partly from recordings whose terms exclude commercial use. It is the case of LIC-05, with one difference: these weights carry an MIT licence from their authors. · Legal review (plan section 10, decision 6). Ask the model's authors (pyannote) which data licences they held. Or use a segmentation model trained only on data that allows commercial use, or leave meeting speaker labels out of a paid build. · A legal opinion or the authors' written answer is filed in `docs/DECISIONS.md`, or the model is absent from every paid build. · Pending. The model stays out of the installer until then.

**LIC-19** · `voice-runtime/models/offline/sherpa-onnx-pyannote-segmentation-3-0/LICENSE` · n/a · **Low** · The MIT text kept beside the meeting model is written by the sherpa-onnx export script. The publisher's own LICENSE file is behind a Hugging Face login and was not read, and the export took the weights from a copy outside that login. · The MIT grant is recorded second-hand: the model record (`license: mit`) and the gate text were read, the licence file was not. · Someone with a Hugging Face account reads https://huggingface.co/pyannote/segmentation-3.0/blob/main/LICENSE, compares it with the archive's file (SHA-256 `14d7016ad68e7394d6e6b78d96cc2ae431c905287b89674cfdf021e79e62b8ba`) and records the result here. Passing the gate sends the reader's company and website to the publisher, so who does it is the owner's call. · The comparison is recorded here with its date. · Pending.

**LIC-20** · this document, section C · n/a · **Info** · Terms not read: DIHARD III (the LDC catalogue could not be reached on 16 Dec). Not judged: whether the purposes listed in the Ego4D agreement cover speaker segmentation, and what "for research purposes" beside CC BY 4.0 means for VoxConverse. · The data table in section C has gaps a lawyer will ask about. · Read https://catalog.ldc.upenn.edu/LDC2022S12 and https://catalog.ldc.upenn.edu/LDC2022S14 and the LDC agreement they name; give the Ego4D and VoxConverse wording to the lawyer together with LIC-18. · Section C has no "not verified" row. · Pending.

**LIC-21** · `electron-builder.yml` (`voice-runtime` filter) · n/a · **Low** · Two filter entries are all that keeps the two models out of an installer, and no test checks them. Both models are already in the model folder of this PC. The exclusion was tested on electron-builder's file matcher, not on a built installer. · If an entry is dropped by mistake, the next installer built on a PC that has the models carries them with nobody having decided so. · Add a test beside `tests/node/dev-deps-excluded.test.js` that the `voice-runtime` filter holds both entries, to be removed when the owner's decision is filed. After the next installer build, list `resources/voice-runtime/models/offline/` (extends LIC-15). · The test is in the suite, and the listing of a built installer shows neither folder. · Exclusion: Implemented, Tested (dry run). Test and installer listing: Pending.

**LIC-22** · `jarvis-voice/jarvis_voice/speaker.py` (`MODEL_FILES`, `JARVIS_SPEAKER_MODEL`) · 38-43 at aa8c450 · **Info** · The engine also accepts two other files in the `speaker/` folder (`wespeaker_en_voxceleb_resnet34.onnx`, `3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx`) and any file named by `JARVIS_SPEAKER_MODEL`. The tool fetches neither, neither is on this PC, and neither was researched. · A model with no licence record could be put in the folder later. The filter leaves out the whole folder, so none of them can reach an installer today. · Research a model before adding it to the tool, or take the two unused names out of the list. · Every name in `MODEL_FILES` has a row in THIRD_PARTY_NOTICES.md section 8, or is gone. · Pending.

Counts added on 16 Dec: High 1, Medium 1, Low 3, Info 2.

### E. Not verified

- The publisher's LICENSE file of `pyannote/segmentation-3.0` (a login is needed, LIC-19).
- The terms of DIHARD III (the LDC catalogue could not be reached, LIC-20).
- A built installer: the exclusion was tested on the file matcher only (LIC-21).
- The running app: nothing was started. The packaged behaviour in section A is read from the code.
- The licences of the two other speaker model files the engine accepts (LIC-22).
- The meeting-speaker engine part (`jarvis-voice/jarvis_voice/diarize.py`) was uncommitted work on 16 Dec: what it does without the model is read from that working file only.

**Needs legal review** (adds to section 7): whether the unnamed training data of the speaker model, and the research-only and separately licensed training data of the meeting model, limit commercial use of the trained models (LIC-16, LIC-18).

**What this changes:** nothing in what an installer carries while the two filter entries stay. THIRD_PARTY_NOTICES.md section 8 has two new rows, both marked as not in the installer. LIC-16 and LIC-18 are the open points behind the owner's decision 6.

## Update, 19 Dec 2026: release blockers at edb84bb (remediation S06)

Scope: every item that blocks giving the installer to anyone or publishing the source, as the code stands at commit `edb84bb` (head of `main` on 19 Dec 2026). Engineering record, not legal advice. Provenance figures are from the re-run in [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md), section 0. Checks on disk were made on this PC's runtimes (`voice-runtime`, `computer-runtime`, `wake-runtime`, `voice-runtime/models/offline`), which are what `electron-builder.yml` copies into an installer; no installer was built (LIC-15 stays open).

**Decision on 19 Dec 2026** (remediation plan, decision 5, taken for the owner as the plan's default): the project stays private; nothing is released or published. This section records what would block a release. Nothing here was replaced, removed or relicensed; those are the owner's and a lawyer's choices. The remediation wave in progress on this date changes the packaging config and the requirement files in a separate, uncommitted working tree; this list is for `edb84bb` and must be checked again after that work is merged.

### A. The list

| # | Blocker | IDs | State at edb84bb (evidence) | What would clear it |
|---|---|---|---|---|
| 1 | Reference vendor's code, prompts, personas and media at HEAD | R1, LIC-01, PROV-01, PROV-02, PROV-08 | **Open.** 363 of 1,645 tracked files: 19 byte-identical, 344 modified or content-derived (206 narration recordings; 69 `electron/services/` files; 13 `electron/main/` files; `preload.js`; 36 engine modules; prompts and characters; `characterPresets.ts`). The vendor's compiled interface is gone (14 Dec) | independently written replacements, or written permission from the vendor; then a re-run of SOURCE_PROVENANCE.md section 0 that finds none |
| 2 | The same material in pushed git history | R1, section 5 of SOURCE_PROVENANCE.md | **Open.** All seven remote branches known on this PC contain the port commit `6e16a03`; files removed since 3 Dec stay downloadable | a new repository from clean files (or a history rewrite and force-push; forks and caches are outside the owner's control) |
| 3 | Reference media that no code loads but every installer carries | PROV-09 | **Closed (22 Dec).** `dist/onboarding/voice`, `memory` and `music`, the 45 unplayed `dist/tour/voice` clips and `videos/*.mp4` (6, with its `extraResources` entry and the `jarvis-media://` protocol) were deleted. | — |
| 4 | Anthropic's proprietary `claude.exe` inside the installer | R2, LIC-02 | **Open.** `claude-agent-sdk==0.2.178` (`jarvis-voice/requirements.txt`); `voice-runtime/venv/Lib/site-packages/claude_agent_sdk/_bundled/claude.exe` is 342,408,352 bytes on this PC; `voice-runtime` is copied whole | legal review of Anthropic's terms, or leave `_bundled/` out and have the user install Claude Code |
| 5 | GPL-3.0-or-later espeak-ng linked inside sherpa-onnx, and its data in both offline voices | R4, LIC-04 | **Open.** `sherpa-onnx==1.13.8` pinned on purpose (1.x keeps the espeak frontend); `_sherpa_onnx.cp311-win_amd64.pyd` still contains `espeak_Initialize` (19 Dec, `grep -a`); `espeak-ng-data/` is inside both `vits-piper-en_US-lessac-medium-int8` and `vits-mimic3-bn-multi_low` | legal answer on GPL reach over the voice engine process; or offline voices as a separate user download; or offline speech in its own GPL-compatible process; or voices that need no espeak |
| 6 | pyautogui's GPL dependencies | R7, LIC-07 | **Fixed (22 Dec 2026):** the computer runtime's lock now holds only `numpy` and `pillow` (the screen HUD's imports). `tools/setup-runtimes.js computer` now syncs the venv to the lock (`uv pip sync --require-hashes`, which also uninstalls what the lock does not name) and makes the venv again when the lock changed since it was built; the dev `computer-runtime/venv` was rebuilt that way on 22 Dec 2026 and holds only `numpy`, `pillow`, `pip`, `setuptools` and `wheel`. `tools/check-package.js` fails a build whose shipped computer venv holds a package outside the lock or files no package owns. Before that: `computer-runtime` held `pyautogui` 0.9.54 with `mouseinfo` 0.1.3 (GPL-3.0-or-later) and `pymsgbox` 2.0.1 (classifier GPLv3+); `jarvis-computer/requirements.txt` at edb84bb still uses `>=` ranges (it is being changed in the uncommitted remediation work) | after a test run, leave both packages out of the shipped runtime; pin the computer requirements exactly |
| 7 | GPL x264 / x265 DLLs inside PyAV | R5, LIC-06 | **Open.** `av==17.1.0`; `av.libs/libx264-165-*.dll` and `libx265-*.dll` present | test removing the two DLLs (audio-only use), or drop the WebRTC transport from the shipped runtime; legal view on codec patents |
| 8 | GPL FLAC executables and the default Google Web Speech key | R6, LIC-12, section 4 | **Open.** `speech_recognition/flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64`, `flac-mac` present; `wake_word_bg.py` line 607 still calls `recognize_google` | ship only the needed binary with its licence and a source offer; decide the online fallback (legal) |
| 9 | English offline voice trained on research-only data | R3, LIC-05 | **Open.** `vits-piper-en_US-lessac-medium-int8` present in `voice-runtime/models/offline` and shipped | a voice trained on CC0, CC BY or public-domain data, or a legal opinion |
| 10 | Wake-word model trained on GigaSpeech | R9, LIC-10 | **Open.** `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` present and shipped; GigaSpeech terms not read | legal review, or another model |
| 11 | Bengali offline voice: CC BY-SA 4.0 | R10, LIC-10 | **Open** (licence known since 15 Dec): attribution and share-alike apply to the voice and anything made from it | the attribution and licence text with the voice; a legal view on share-alike |
| 12 | People models: speaker print and meeting segmentation | LIC-16, LIC-17, LIC-18, LIC-19, LIC-20, LIC-21, LIC-22 | **Pending, kept out of the installer.** Training data unnamed (LIC-16); licence text not beside the model (LIC-17); research-only and separately licensed training sets (LIC-18); MIT text second-hand (LIC-19); DIHARD III terms unread (LIC-20). LIC-21: the test now exists (`tests/node/people-models-not-shipped.test.js` checks both filter entries); the listing of a built installer is still to do. LIC-22: two unresearched model names still accepted by `speaker.py` | the owner's decision 6 with a legal review; LIC-21 closes with an installer listing |
| 13 | No licence texts, notices or source offers in the installer | LIC-03, LIC-11, R15, R16, LIC-14 | **Open.** `electron-builder.yml` at edb84bb has no `licenses/` folder and no notices in `files` or `extraResources`; `tools/prepare-dist.js` writes none; the Vite build drops licence comments. Missing: the texts for every MIT, BSD, ISC, Apache-2.0 (with the Python `NOTICE` files), MPL-2.0, LGPL (with source offers: `soxr`, `soundfile`, `av.libs`, `lxml`'s libiconv, `num2words`), GPL (blockers 5-8), OFL 1.1 (Barlow, Barlow Condensed, JetBrains Mono in `dist/`, Orbitron in the interface build and `phone/orbitron-700.woff2`) and CC BY-SA 4.0 component, and the licence files beside the models | the LIC-03 build step: a `licenses/` folder from the lockfile and the venvs, model cards and licence files beside each model, shown from Settings > About; the build fails on a shipped component with no licence |
| 14 | MIT notice for the orb design | LIC-09, PROV-06 | **Open, needs owner confirmation.** `THIRD_PARTY_NOTICES.md` names Sagar Tamang's Ultron orb as MIT, but the copyright line and licence text were never read from upstream | the owner supplies the design file and its source; the exact MIT notice is added |
| 15 | Product and brand names | LIC-08 | **Open (legal).** `productName: Jarvis`; `'app.brand': 'J.A.R.V.I.S.'` in `src/renderer/i18n/en.ts`; the orb is credited to an "Ultron" design. Since 15 Dec the assistant's name is one setting (plan R9), so a rename is a setting and a few config lines | a trademark check before a first sale (owner's decision of 14 Dec: Jarvis is the factory name, lawyer check first) |
| 16 | No project licence | section 5 | **Open by decision.** `package.json`: `"license": "UNLICENSED"`; no `LICENSE` file. Private use is the decided state | if a release is ever chosen: a licence for the ORIGINAL files only (section 5 options), an EULA and privacy terms |
| 17 | Service terms for a distributed product | section 4 | **Open (legal).** Google Web Speech default key (blocker 8), DuckDuckGo result pages read by `research.py`, Gemini, Anthropic, OpenRouter, Supabase and Google sign-in terms | the checks of section 4 |

Closed since the 9 Dec list: **LIC-13** (`buffers` 0.1.1 with no licence) — `exceljs` was removed on 15 Dec (T-015) and `pnpm-lock.yaml` at edb84bb has no `buffers@` entry. **R13** (the vendor's renderer bundle could not be attributed) — the bundle was deleted on 14 Dec. Mermaid and its DOMPurify copy are no longer shipped.

Not licensing, but also a release gate: code signing (no certificate), the clean-machine install, and a packaged build from current code; see `history/PRODUCTION_READINESS.md`.

### B. What can and cannot be concluded

- **Verified on 19 Dec 2026:** the file classes of SOURCE_PROVENANCE.md section 0 (by the stand-in method described there); the presence on this PC of `claude.exe`, the espeak symbols, the x264/x265 DLLs, the FLAC executables, `mouseinfo` and `pymsgbox`, and the model folders; the absence of a licence step in the build config; the absence of `buffers` from the lockfile; the Orbitron file's upstream.
- **Not verified:** what an installer built from edb84bb actually contains (no installer was built: LIC-15); the GitHub repository's visibility; any legal question in section 7 and LIC-16 to LIC-20.
- **Hand checks needed:** after any packaging change, build an installer in a clean checkout and list `resources/` and `app.asar`; the owner confirms PROV-05, PROV-06 and LIC-09.

## Update, 19 Dec 2026: the phone page's Supabase client is kept with the page (remediation D01)

- **What:** `phone/vendor/supabase-js-2.120.1.umd.js`, the file `dist/umd/supabase.js` of the npm package `@supabase/supabase-js` 2.120.1 (it bundles that release's `auth-js`, `functions-js`, `postgrest-js`, `realtime-js` and `storage-js`, all MIT, Supabase). Before, the page imported `https://esm.sh/@supabase/supabase-js@2` at every load.
- **Licence:** MIT. The package's `LICENSE` is kept next to it as `phone/vendor/supabase-js-2.120.1.LICENSE.txt` (Copyright (c) 2020 Supabase). The installer carries both through `electron-builder.yml` `phone/**`; the hosted copy carries both through `tools/pack-phone.js` (tested in `tests/node/devices-phone-page.test.js`).
- **Where it came from:** the npm tarball `https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-2.120.1.tgz`, fetched once on 19 Dec 2026; its sha512 equalled the registry's integrity value. sha256 of the vendored script: `cd6b2c20154d569a06b18f3e73493db0e2d59b2ae44dd8317a046a8613ca5246` (checked by `tests/node/devices-phone-page.test.js`).
- **Release effect:** none beyond the MIT notice above; it does not change any blocker in the 19 Dec list.

## Update, 19 Dec 2026: software bill of materials (remediation P2)

- **What:** CycloneDX 1.6 JSON for what ships, in `docs/sbom/`: `node.cdx.json` (from `pnpm-lock.yaml`; 576 packages, 227 shipped through app.asar or the interface bundle, 349 build and test tools marked `excluded`), `python-voice.cdx.json` (107), `python-computer.cdx.json` (52), `python-wake.cdx.json` (4), each with the licence each package states.
- **Generator and its licence:** `tools/sbom.js`, written in this repository; no SBOM generator was downloaded, so no third-party tool licence applies. Regenerate with `pnpm sbom` after any lock change; CI fails when an SBOM is older than its lock.
- **What it shows for licensing:** nothing new against the 19 Dec release-blocker list above: `mouseinfo` and `pymsgbox` (GPL, blocker 6), `num2words` and `soxr` (LGPL, R8), `web-push`, `certifi`, `tqdm` (MPL-2.0, R14), `jszip` (MIT OR GPL-3.0-or-later). Licence strings are kept as the package wrote them unless every part is a known SPDX identifier. It is an inventory of package metadata, not of files: it does not see binaries inside a package (espeak-ng in sherpa-onnx, x264/x265 in PyAV, `claude.exe`), which stay as listed above.
- **Release effect:** none; the project stays private (decision of 19 Dec 2026).
## Update, 19 Dec 2026: desktop-agent wave 1 (branch `desktop-agent`, not committed)

No new dependency and nothing new in the installer. The new engine code uses only what is already recorded: Pillow, pywin32 (PSF-2.0; `windows_tools.py` falls back to its `IShellLink` when its own shortcut reader cannot read a file) and the Python standard library (`ctypes` for Win32 calls).

- **OCR:** Windows OCR (`Windows.Media.Ocr`) is reached through the operating system (`combase.dll` by `ctypes`); no third-party OCR code or model is shipped. Tesseract is used only if a `tesseract` program is already installed on the PC; none is bundled. A Tesseract fallback or Bangla OCR data shipped with the app would need its own entry here first (Tesseract and its tessdata are Apache-2.0) and the owner's go-ahead.
- **Vendor-derived files:** nothing was copied from REFERENCE_* files (`SOURCE_PROVENANCE.md`, update of 19 Dec 2026). The release blockers of section 3 are unchanged: `screen.py`, `hands.py` and the other vendor-derived screen files were edited in place and still block a release.

## Update, 20 Dec 2026: boards on USB (Arduino plan A1, A2; branch `arduino`, not committed)

- **New npm dependency:** `serialport` 13.0.0 (MIT, pinned exactly in `package.json`), for the serial service in `electron/services/boards/`. It brings 16 `@serialport/*` packages (all MIT), `debug` 4.4.0 (MIT; the `ms` it uses was already there), `node-gyp-build` 4.8.4 (already there) and `node-addon-api` 8.3.0 (MIT). All are listed in `THIRD_PARTY_NOTICES.md` section 1 and in `docs/sbom/node.cdx.json` (regenerated with `node tools/sbom.js`; 595 components, 247 shipped). No new licence family: every new package is MIT.
- **Native code:** `@serialport/bindings-cpp` ships N-API prebuilds for Windows (x64, ia32, arm64), Linux (x64, arm, arm64), macOS (x64 + arm64) and Android; nothing is compiled at install time (no electron-rebuild; `pnpm` does not run its install script) and the prebuild loads inside Electron (`node tools/check-native.js` now checks it with better-sqlite3 and robotjs). In the installer it falls under the existing `asarUnpack: "**/*.node"` rule. That a packaged build loads it was not checked here (no installer was built).
- **Size:** about 2.7 MB on disk for all of it, of which about 2.1 MB is the prebuilds of every system (about 230 KB for Windows x64 alone). The SBOM records packages and licences, not sizes; this line is the size record the plan asks for.
- **The board sketch** (`hardware/arduino/jarvis_board/jarvis_board.ino`) is written for this project. It uses only the Arduino core that the user's Arduino IDE compiles it with (the Arduino AVR core is LGPL-2.1; the sketch is not shipped inside the app, the user flashes it on their own board) and no third-party library: the DHT22 is read by the sketch's own code, not the Adafruit DHT library. Firmata is not used (plan A1).
- **Release effect:** none; the project stays private (decision of 19 Dec 2026).

## Update, 22 Dec 2026: freefall's MIT notice ships (final QA item LIC-FREEFALL)

- **What:** parts of seven engine files and one test-data file are adapted from freefall (https://github.com/walidboulanouar/freefall, commit `67d3757`, MIT, Copyright (c) 2026 Freefall contributors); the list and what was taken are in `SOURCE_PROVENANCE.md`, the freefall update sections. The files carried the attribution line, but the full MIT text was only in `SOURCE_PROVENANCE.md`, which does not ship.
- **Now:** the full notice is in `licenses/freefall-MIT.txt`, which `electron-builder.yml` copies into the installer as `resources/licenses/freefall-MIT.txt` (every target: NSIS, deb, tar.gz, pacman, dmg), and in `THIRD_PARTY_NOTICES.md` section 3a. `tests/node/licence-notices-shipped.test.js` checks that the folder is in `extraResources`, that the three copies of the text match, and that every engine file with the freefall attribution line is named in the shipped notice.
- **This is the first file of the `licenses/` folder** asked for in section 6 ("What a release must include"). The collection step for every other licence (LIC-03) is still open.
- **Release effect:** none; the project stays private (decision of 19 Dec 2026). No installer was built to see the file in place.
