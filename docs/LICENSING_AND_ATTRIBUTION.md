# Licensing and Attribution

Status as of 2026-12-03. This is an engineering inventory, not legal advice. Items marked **needs legal review** are questions a lawyer must answer before the product is distributed.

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

**R1. Code and media from the reference app.** See section 1 and SOURCE_PROVENANCE.md. No licence choice fixes this. Includes the unlicensed media in `dist/audio`, `dist/avatar`, `dist/earth`, `dist/onboarding/music`, `dist/tour`, `videos/` and `phone/`, which have no licence information at all in this repository.

**R2. Bundled Claude Code binary (proprietary).** `claude-agent-sdk` 0.2.178 is MIT, but it carries `claude_agent_sdk/_bundled/claude.exe` (342 MB), which is Anthropic's proprietary Claude Code CLI under Anthropic's Commercial Terms. `electron-builder.yml` copies the whole `voice-runtime` folder into the installer, so the installer redistributes that binary. Whether a third party may redistribute it inside its own product, and under what branding rules, is set by Anthropic's terms and the Agent SDK documentation, not by the MIT file. **Needs legal review.** Engineering alternative: do not ship the binary; have the user install Claude Code themselves, or fetch it from Anthropic at first run.

**R3. English offline voice trained on research-only data (non-commercial).** `vits-piper-en_US-lessac-medium-int8` was trained on the Lessac / Voice Factory Blizzard 2013 corpus. Its licence (linked from the shipped `MODEL_CARD`, read 2026-12-03) grants use "exclusively for Research Purposes" and expressly excludes "any commercial purpose, including the development, marketing, commercialisation, sale or licencing of voice synthesis ... products or services". The model card states no licence for the weights themselves. Whether a model inherits its training data's restriction is unsettled, but shipping this voice in a paid product is the plain case the data licence was written against. **Needs legal review**; the safe engineering answer is to replace it with a voice whose data is CC0, CC BY or public domain (several Piper voices are) before any commercial release.

### P1: copyleft obligations that apply the moment the installer is given to anyone

**R4. espeak-ng (GPL-3.0-or-later), in two forms.**
- *Data:* both offline voices ship an `espeak-ng-data/` folder (about 120 files each). It is GPL-3.0-or-later data.
- *Code:* sherpa-onnx uses espeak-ng as its phonemizer for Piper/Mimic 3 voices. Whether GPL espeak-ng code is linked inside `sherpa_onnx/lib/*.dll` in the 1.13.8 wheel was **not verified** here (sherpa-onnx labels itself Apache-2.0).

What this means concretely. Shipping GPL material obliges the distributor to: include the GPL-3.0 text, keep the copyright notices, and provide (or make a written offer of) the corresponding source for espeak-ng and its data. That part is easy. The harder question is reach: GPL-3.0 extends to a work that is "based on" the GPL part. Data files read at run time by a separate process are commonly treated as aggregation, which would not pull in the app. A GPL library linked into the same engine process is a much stronger case for the whole voice engine process having to be GPL-compatible, which a proprietary or reference-derived engine is not. The voice engine already runs as a separate Python process from the Electron app, which helps keep the question contained to that process, but does not settle it. **Needs legal review.** Engineering alternatives: use voices that do not need espeak-ng (for example Kokoro or Matcha models with their own lexicons), or make offline voices a separate user-initiated download rather than part of the installer.

**R5. GPL codecs inside the PyAV wheel.** `av` 17.1.0 (BSD-3-Clause) carries its own FFmpeg build in `av.libs/`. That FFmpeg reports its licence as "LGPL version 3 or later", but its configure line includes `--enable-libx264 --enable-libx265`, and `libx264-165-*.dll` and `libx265-*.dll` (both GPL-2.0-or-later) are present. Redistributing those two DLLs carries GPL obligations regardless of what FFmpeg reports, and H.264/H.265 encoders also raise patent-licensing questions (MPEG LA / Access Advance pools). `av` is installed because `aiortc` (WebRTC transport) needs it; the voice path is audio-only. **Needs legal review**; engineering options are to remove the two DLLs if nothing loads them (needs a test), or drop the WebRTC transport from the shipped runtime.

**R6. FLAC encoder executables (GPL-2.0-or-later).** `SpeechRecognition` 3.17.0 (BSD-3-Clause) ships `flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64` and `flac-mac`. `wake_word_bg.py` calls `recognize_google`, which runs the FLAC executable as a separate program. Running a GPL program as a child process is normally aggregation, so the app is not affected, but the distributor must still ship the GPL text (`LICENSE-FLAC.txt` is in the package) and offer FLAC's source. The Linux and macOS binaries are dead weight on Windows and can be deleted from the shipped runtime.

**R7. MouseInfo (GPL-3.0-or-later) and PyMsgBox (conflicting).** Both come in as dependencies of `PyAutoGUI` (BSD). `MouseInfo` 0.1.3 is GPL-3.0-or-later. `PyMsgBox` 2.0.1 ships a BSD-3-Clause `LICENSE.txt` but its classifier says GPLv3+. PyAutoGUI imports both lazily and no call to `mouseInfo()`, `alert()`, `confirm()` or `prompt()` was found in `jarvis-computer/`. Simplest fix: delete both packages from the shipped `computer-runtime` (after a test run), which removes the question. Until then, treat both as GPL.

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
5. Remove `MouseInfo`, `PyMsgBox` and the unused FLAC binaries from the shipped runtimes (R6, R7), or comply with GPL for them.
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
- `gui-agents` 0.3.2 (Agent S3) declares Apache-2.0 only through a classifier; it has no `License` field and its PyPI record has none either.
- Services were identified by searching the source for endpoints; a service reached only through user configuration would not appear.
