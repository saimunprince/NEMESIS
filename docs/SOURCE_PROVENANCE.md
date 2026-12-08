# Source Provenance Audit

> Reference paths use the placeholder `vendor` for the reference product's name. The unredacted copy is kept outside this repository, with the reference tree.

Audit date: 3 December 2026. Commit audited: `e64eab8` (branch `main`, 56 commits). Scope: every tracked file (`git ls-files`, 604 files, 125.6 MB), compared against the extracted reference application ("the reference", version 3.1.25) held outside this repository.

Sizes use 1 MB = 1,048,576 bytes.

**Change since the audit (8 December 2026).** Eight `electron/services/` files that nothing loaded were deleted from the working tree: `server-clock.js`, `account-profile.js`, `onboarding-answers.js`, `found-us-answer.js`, `macos-permissions.js` (5 REFERENCE_UNCHANGED, 15,591 bytes) and `staged-updater.js`, `macos-updater.js`, `character-report.js` (3 REFERENCE_MODIFIED, 100,066 bytes). Against the audited figures this takes REFERENCE_UNCHANGED from 55 to 50 files, REFERENCE_MODIFIED from 323 to 320, and reference-derived files in `electron/services/` from 71 of 99 to 63 of 91. The figures in the rest of this document are those of the audited commit and were not recomputed; the tree has other changes since that commit which this note does not cover. The eight files remain in the pushed git history (section 5), so deleting them does not remove them from what was published.

This is a technical record of where each file came from. It is not legal advice. It is written for the project owner and for a lawyer who reviews the project before any release.

**Headline.** 387 of the 604 tracked files (64 %, 45.0 MB) are the reference vendor's work or are derived from it: 55 are byte-identical copies, 323 are modified or content-derived, and 9 are the vendor's compiled user interface or de-obfuscated copies of it. 185 files (2.0 MB) were written for this project. 23 files (75.9 MB) are third-party libraries, models and fonts that reached this repository through the reference's package. 9 files could not be determined. The same reference material is also in the pushed git history. The repository `saimunprince/NEMESIS` is reported by the owner to be public (not checked by this audit).

**A separate matter.** `docs/EXTERNAL_REPOSITORY_AUDIT.md` covers four GitHub repositories that were read for ideas only; it records that no code was copied from them. That document does not address the reference application, and nothing in it reduces the findings here. This document covers only the reference application.

## 1. Summary

### 1.1 Classes

| Class | Meaning |
|---|---|
| REFERENCE_UNCHANGED | Identical to a file in the reference tree, byte for byte or after line-ending normalisation. |
| REFERENCE_MODIFIED | Derived from a reference file and changed here. Includes files that differ only by the product name, and content-level derivatives (translations of reference text, and recordings of those translations). |
| GENERATED | Build output: the reference's compiled renderer bundle and its de-obfuscated copies. The vendor's application code, not generated from sources in this repository. |
| THIRD_PARTY | Library, model or font with its own upstream and licence. |
| ORIGINAL | No counterpart found in the reference tree by any test in section 7. |
| UNKNOWN | Could not be determined. |

### 1.2 Totals

| Class | Files | Bytes | Share of files | Share of bytes |
|---|---:|---:|---:|---:|
| REFERENCE_UNCHANGED | 55 | 22,803,913 | 9% | 17.3% |
| REFERENCE_MODIFIED | 323 | 13,592,391 | 53% | 10.3% |
| GENERATED | 9 | 10,764,363 | 1% | 8.2% |
| THIRD_PARTY | 23 | 79,552,564 | 4% | 60.4% |
| ORIGINAL | 185 | 2,046,576 | 31% | 1.6% |
| UNKNOWN | 9 | 2,985,536 | 1% | 2.3% |
| **Total** | 604 | 131,745,343 | 100% | 100% |

### 1.3 By top-level directory (files / size)

| Directory | Files | REFERENCE_UNCHANGED | REFERENCE_MODIFIED | GENERATED | THIRD_PARTY | ORIGINAL | UNKNOWN |
|---|---:|---:|---:|---:|---:|---:|---:|
| (root files) | 6 | – | 2 / 20 KB | – | – | 4 / 159 KB | – |
| build/ | 3 | – | – | – | – | – | 3 / 1.4 MB |
| dist-src/ | 2 | – | – | 2 / 5.7 MB | – | – | – |
| dist/ | 270 | 28 / 13.5 MB | 207 / 10.6 MB | 7 / 4.6 MB | 23 / 75.9 MB | 2 / 27 KB | 3 / 809 KB |
| docs/ | 13 | – | – | – | – | 13 / 152 KB | – |
| electron/ | 120 | 20 / 143 KB | 69 / 1.3 MB | – | – | 31 / 371 KB | – |
| jarvis-computer/ | 13 | 1 / 10 KB | 4 / 132 KB | – | – | 8 / 119 KB | – |
| jarvis-voice/ | 95 | – | 35 / 800 KB | – | – | 60 / 650 KB | – |
| phone/ | 7 | – | – | – | – | 4 / 57 KB | 3 / 670 KB |
| supabase/ | 4 | – | – | – | – | 4 / 18 KB | – |
| tests/ | 45 | – | – | – | – | 45 / 347 KB | – |
| tools/ | 19 | – | 5 / 133 KB | – | – | 14 / 99 KB | – |
| videos/ | 7 | 6 / 8.1 MB | 1 / 3 KB | – | – | – | – |
| **Total** | 604 | 55 / 21.7 MB | 323 / 13.0 MB | 9 / 10.3 MB | 23 / 75.9 MB | 185 / 2.0 MB | 9 / 2.8 MB |

### 1.4 By sub-directory (file counts)

| Directory | REFERENCE_UNCHANGED | REFERENCE_MODIFIED | GENERATED | THIRD_PARTY | ORIGINAL | UNKNOWN |
|---|---:|---:|---:|---:|---:|---:|
| (root files) | – | 2 | – | – | 4 | – |
| build/ | – | – | – | – | – | 3 |
| dist-src/ | – | – | 2 | – | – | – |
| dist/ | 1 | 1 | – | – | 2 | 3 |
| dist/assets/ | – | – | 7 | – | – | – |
| dist/audio/ | 16 | – | – | – | – | – |
| dist/avatar/ | 3 | – | – | – | – | – |
| dist/earth/ | 2 | – | – | – | – | – |
| dist/facelock/ | – | – | – | 10 | – | – |
| dist/mediapipe/ | – | – | – | 3 | – | – |
| dist/onboarding/ | 6 | 149 | – | 9 | – | – |
| dist/tour/ | – | 57 | – | – | – | – |
| dist/vendor/ | – | – | – | 1 | – | – |
| docs/ | – | – | – | – | 13 | – |
| electron/ | – | 1 | – | – | 2 | – |
| electron/main/ | 1 | 16 | – | – | 1 | – |
| electron/services/ | 19 | 52 | – | – | 28 | – |
| jarvis-computer/ | 1 | 4 | – | – | 3 | – |
| jarvis-computer/tests/ | – | – | – | – | 5 | – |
| jarvis-voice/ | – | 6 | – | – | – | – |
| jarvis-voice/agents/ | – | – | – | – | 6 | – |
| jarvis-voice/characters/ | – | 2 | – | – | – | – |
| jarvis-voice/jarvis_voice/ | – | 27 | – | – | 23 | – |
| jarvis-voice/tests/ | – | – | – | – | 31 | – |
| phone/ | – | – | – | – | 4 | 3 |
| supabase/ | – | – | – | – | 4 | – |
| tests/node/ | – | – | – | – | 45 | – |
| tools/ | – | 5 | – | – | 14 | – |
| videos/ | 6 | 1 | – | – | – | – |

### 1.5 How much the modified files changed

Of the 323 REFERENCE_MODIFIED files:

- 32 differ from the reference only in product-name tokens (a rename, nothing else).
- 82 were measured for change against their reference counterpart: 32 changed by 5 % or less, 27 by 6–25 %, 10 by 26–60 %, 13 by more than 60 %.
- 209 are content-level derivatives with no byte comparison possible: 206 narration recordings and 3 JSON files of translated narration text (section 2, item F).

"% changed" is the share of the current file's token sequences that are not found in the reference counterpart (section 7). A high figure means much new material was added around the reference code. It does not mean the reference code was removed: for example `electron/preload.js` is 90 % new, yet 98 % of the reference's preload file is still inside it.

## 2. Components that are the reference vendor's work, or derived from it

**Every item in this section needs replacement with independently written work, or written permission from the reference vendor, before any commercial release and before any open-source release.** This also applies to the current public visibility of the repository.

**Renaming, rebranding, reformatting, de-obfuscating, translating and re-recording do not resolve this.** A copy stays a copy after its product name is changed. A modified copy and a translation are derivative works of the original. At the audited commit no tracked text file contains the reference's product name and no pushed commit message does, so the rename is complete; the provenance is unchanged. (The appendix of this document necessarily shows the reference's own file paths, which include that name.) Decision 0004 in `docs/DECISIONS.md` already records this.

Per-file detail is in the appendix.

**A. Renderer user interface (the whole visible application).**
`dist/assets/` (7 files, 4.6 MB) is the reference's compiled React application. Five chunks and the stylesheet are byte-identical to the reference; `index-jctDx1f9.js` is the reference's main bundle with patches applied by `tools/patch-bundle.js` (94 % line-level similarity to the reference's file). `dist-src/` (2 files, 5.7 MB) holds de-obfuscated copies of the same bundle (one identical to the reference's de-obfuscated copy, one 99.5 % similar). `dist/index.html` contains 95 % of the reference's page, with new material added around it. This repository has no independent source for the user interface: the UI is the vendor's build output.

**B. Electron main-process code.**
`electron/services/`: 19 files unchanged and 52 modified, out of 99. `electron/main/`: 1 unchanged and 16 modified, out of 18. `electron/preload.js`: modified. This covers the memory system, file memory, visual memory, awareness, desktop presence, computer control manager, skills library, updater, telemetry, world feed, web search, weather, push-to-talk, the voice engine manager and the IPC handler modules.

**C. Python voice engine (`jarvis-voice/`).**
27 of the 50 modules in `jarvis-voice/jarvis_voice/` are reference modules (the reference's package under a new name), from rename-only to heavily extended. `server.py`, `settings.toml` and `requirements.txt` are modified reference files.

**D. Prompts and personas.**
`jarvis-voice/prompt.md`, `jarvis-voice/agent_prompt.md` and `jarvis-voice/work_prompt.md` are the reference's system prompts (19 %, 19 % and under 1 % changed). `jarvis-voice/characters/female_soulmate.toml` and `male_jarvis.toml` are the reference's persona files, modified (45 % and 71 % changed).

**E. Computer-control helper and wake-word script.**
`jarvis-computer/`: 5 of 13 files are reference files (1 unchanged, 4 modified). `wake_word_bg.py`: modified (77 % of the current file is new; 83 % of the reference file is still in it).

**F. Narration: recordings and text.**
`dist/onboarding/voice/` (149 mp3) and `dist/tour/voice/` (57 mp3) carry the same file names as the reference's narration files. The audio was re-recorded with a text-to-speech service (`tools/gen-voice.py`), so no byte matches the reference. The text spoken is an English translation of the reference's narration lines: `tools/voice-lines.src.json` describes itself as the original pre-translation text and 64 % of its token sequences occur in the reference bundle; `tools/voice-meta.json` overlaps the bundle by 86 %; `tools/voice-lines.en.json`, `tools/voice-checked.json` and `tools/voice-recorded.json` hold or index the translations. These are classed REFERENCE_MODIFIED on that content-level basis. The lawyer should confirm the treatment; replacing the script with independently written lines would remove the question.

**G. Media copied unchanged.**
`videos/` (6 mp4, 8.1 MB, byte-identical to the reference installer's videos, plus the reference's `README.md` with the product name changed); `dist/audio/` (16 wav interface sounds); `dist/avatar/` (3 jpg character images); `dist/earth/` (2 jpg textures); `dist/onboarding/memory/` (5 webp images); `dist/onboarding/music/onboarding-score.mp3`; `dist/audio-processor-worklet.js`.
The vendor may itself hold some of these under licence from someone else (sound effects, music, earth textures). That cannot be seen from the files. If so, the vendor's permission alone may not be enough.

**H. Package manifest.** `package.json` is a modified copy of the reference's (70 % changed).

**I. Original files that embed reference text.**
`tools/lang-rules.js` and `tools/patch-bundle.js` are original code, but they quote strings from the reference bundle as find-and-replace patterns (17 % and 11 % token overlap with the bundle). They are classed ORIGINAL and flagged. They only have a purpose while the reference bundle is in the repository.

**J. Not classed as derived, but for the lawyer to note.**
`electron/main.js` was written new (the reference shipped it only as bytecode); it shows 1 % overlap with any reference file. It implements the IPC contract that the reference's renderer bundle expects. Whether implementing that interface raises an issue is a legal question this audit does not answer.

## 3. What is original

185 files, 2.0 MB. No counterpart in the reference tree by name, hash or token overlap (overlap with any single reference file is 1–7 % for these, which is the background level of common code idioms).

| Directory | ORIGINAL files | Bytes |
|---|---:|---:|
| (root files) | 4 | 162,740 |
| dist/ | 2 | 27,736 |
| docs/ | 13 | 155,575 |
| electron/ | 2 | 84,919 |
| electron/main/ | 1 | 10,752 |
| electron/services/ | 28 | 284,402 |
| jarvis-computer/ | 3 | 60,132 |
| jarvis-computer/tests/ | 5 | 61,644 |
| jarvis-voice/agents/ | 6 | 7,342 |
| jarvis-voice/jarvis_voice/ | 23 | 311,235 |
| jarvis-voice/tests/ | 31 | 346,968 |
| phone/ | 4 | 57,926 |
| supabase/ | 4 | 18,783 |
| tests/node/ | 45 | 355,044 |
| tools/ | 14 | 101,378 |

In substance: `electron/main.js`; 28 new service modules in `electron/services/` (command, file-system and process policy, safe fetch, cloud account, billing, phone server and push, reminders, hardware monitor, clipboard actions, web agent, logging, embeddings and others); `electron/main/ipc/validate.js`; 23 new modules in `jarvis-voice/jarvis_voice/` (background tasks, research, browser, approval, taint tracking, undo, offline voice, model catalogue, provider health and others); the six agent definitions in `jarvis-voice/agents/`; `jarvis-computer/uia.py`, `action_guard.py`, `action_safety.py`; all tests (45 Node, 31 + 5 Python); `phone/` page code; `supabase/` SQL; `docs/`; build tools; `dist/jv-polish.css` and `dist/jv-polish.js`.

Three ORIGINAL files carry a flag for overlap above background that this audit could not resolve (section 6, unknowns): `dist/jv-polish.css`, `phone/style.css`, `electron/services/clipboard-actions.js`.

14 of the ORIGINAL files first appear in the first commit of `main` (`6e16a03`), which is a single squashed commit that also contains the port. For those files the git history of `main` cannot separate "written new" from "ported"; the classification rests on the comparison with the reference tree only.

Original files that are useful only together with reference material (for example the patch tools, and tests of modified reference modules) remain original, but they do not make the reference material releasable.

## 4. Third-party assets

23 files, 75.9 MB. All 23 are byte-identical to the copies inside the reference's package, which is how they arrived here. Their own licences are permissive, so they can be kept if they are obtained again from the upstream source and the licence notices are shipped. No licence or notice file for any of them is tracked at the audited commit.

| Path | Size (bytes) | Upstream and licence, and how it was identified |
|---|---:|---|
| `dist/facelock/face_landmarker.task` | 3758596 | By file name: Google MediaPipe Face Landmarker model (Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-300-normal.woff2` | 21080 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-400-normal.woff2` | 21164 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-500-normal.woff2` | 21424 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-600-normal.woff2` | 22308 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/jetbrains-mono-latin-400-normal.woff2` | 21168 | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/jetbrains-mono-latin-500-normal.woff2` | 21832 | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/ort-wasm-simd-threaded.wasm` | 14239897 | ONNX Runtime Web (by file name, pairs with the bundle); MIT; no header in binary; copy is byte-identical to the reference's |
| `dist/facelock/ort.wasm.bundle.min.js` | 73054 | ONNX Runtime Web v1.30.0, Microsoft; MIT (file header); copy is byte-identical to the reference's |
| `dist/facelock/sface.onnx` | 38696353 | By file name: SFace face-recognition model (OpenCV Zoo, Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/mediapipe/hand_landmarker.task` | 7819105 | By file name: Google MediaPipe Hand Landmarker model (Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/mediapipe/wasm/vision_wasm_internal.js` | 322044 | By file name: MediaPipe Tasks Vision WASM loader (Apache-2.0); header is Emscripten boilerplate, no licence text; copy is identical after line-ending normalisation to the reference's |
| `dist/mediapipe/wasm/vision_wasm_internal.wasm` | 11153617 | By file name: MediaPipe Tasks Vision WASM (Apache-2.0); no header in binary; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-300-normal.woff2` | 21080 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-400-normal.woff2` | 21164 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-500-normal.woff2` | 21424 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-600-normal.woff2` | 22308 | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-400-normal.woff2` | 22196 | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-500-normal.woff2` | 22008 | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-600-normal.woff2` | 22772 | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/jetbrains-mono-latin-400-normal.woff2` | 21168 | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/jetbrains-mono-latin-500-normal.woff2` | 21832 | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/vendor/mermaid.min.js` | 3164970 | Mermaid (bundles lodash, DOMPurify and others); MIT per embedded notices; DOMPurify Apache-2.0/MPL-2.0; copy is byte-identical to the reference's |

Also third-party, but locked inside the vendor's build chunks and therefore classed GENERATED: React and React DOM (MIT, licence header present), lucide-react 0.562.0 (ISC, licence header present) and the markdown libraries in `dist/assets/markdown-BE2dNmuO.js` (not individually identified).

Not covered: the licences of npm and pip dependencies (`pnpm-lock.yaml`, the `requirements.txt` files). Those packages are not tracked files.

## 5. Git history

- **`main` (pushed to `origin/main`).** The first commit, `6e16a03` "Jarvis 1.0.0" (1 Dec 2026), adds 424 files and already contains the ported reference material. History reachable from `origin/main` holds 303 distinct files that are byte-identical to reference files (109.6 MB; this count includes the third-party files the reference ships and the 6 videos).
- **Replacing a file in a later commit does not remove it from history.** 224 of those 303 are no longer in the tree at `HEAD` but remain downloadable from the pushed history: 208 are the reference's original narration recordings (149 onboarding, 59 tour), added in `6e16a03` and replaced in `25043c8`; 16 are source files that were unchanged copies in early commits and were edited later.
- **`origin/electron-45` and `origin/bangla-english-and-fixes`** each contain the same 303 reference-identical files.
- **`local-history` (local only; must NOT be pushed).** 12 commits. It starts with the withdrawn clean-room scaffold (`279dbc7`) and then the port commit (`a4a7af4`), whose message names the reference product. It holds 396 reference-identical files (113.0 MB) from before the rename. It is not on the remote today (`git ls-remote --heads origin` lists only `main`, `electron-45`, `bangla-english-and-fixes`). `279dbc7` is not an ancestor of `origin/main`.
- **Also local only:** tag `ui-before-polish` and ten `worktree-agent-*` branches; each contains the same reference material as `main`.
- **Consequence.** Deleting or replacing files at `HEAD` does not clean a public repository. A release-clean repository needs either a new repository started from clean files, or a history rewrite followed by a force-push; and even then copies, forks and caches made while the repository was public are outside the owner's control.

## 6. Release blockers and unknowns

### Blockers

1. **The repository is public now with the reference vendor's code, prompts, personas and media in it,** at `HEAD` and in history on three pushed branches. This is the most urgent item; it does not wait for a release.
2. **The user interface is the vendor's compiled application** (`dist/assets/`, `dist-src/`, `dist/index.html`). There is no independent UI source. A release needs a newly written renderer or written permission.
3. **71 of 99 `electron/services/` files, 17 of 18 `electron/main/` files and `electron/preload.js`** are reference code, unchanged or modified.
4. **27 of 50 voice-engine modules, plus `server.py`, `settings.toml`, `requirements.txt`,** are reference code.
5. **The three system prompts and the two persona files** are the reference's text, modified.
6. **`jarvis-computer/` (5 files) and `wake_word_bg.py`** are reference code, unchanged or modified.
7. **Media copied unchanged:** 6 videos, 16 interface sounds, 3 avatar images, 2 earth textures, 5 onboarding images, 1 music track.
8. **Narration:** 206 recordings and 5 JSON files derived from the reference's narration script by translation.
9. **`package.json`** is derived from the reference's manifest.
10. **Git history** on every pushed branch contains the above, plus 224 reference files since replaced. `local-history`, the tag and the worktree branches must stay local.
11. **Third-party files have no licence notices at the audited commit,** and were taken from the reference's package instead of from upstream.
12. **No licence is declared for this project's own code** (`package.json` says `UNLICENSED`; there is no `LICENSE` file). An open-source release needs one, and it can only cover the ORIGINAL files.

Rebranding (section 2) resolves none of items 1–10.

### Unknowns

| Item | What is not known |
|---|---|
| `build/icon.ico`, `build/icon.png`, `build/logo-source.webp`, `dist/icon.ico`, `dist/logo.png`, `dist/logo_withoutbackground.png`, `phone/logo.png`, `phone/emblem.png` | No byte match in the reference. Who made the source artwork, with what tool and under what terms is not recorded in the repository. Visual similarity to the reference's logo was not assessed. Three of them replace reference files of the same name. |
| `phone/manifest.json` | 237 bytes; 35 % token overlap with the reference's PWA manifest. May be nothing more than standard manifest keys. |
| `dist/jv-polish.css`, `phone/style.css` | 19 % and 17 % token overlap with the reference stylesheet. May be common CSS idioms. Not resolved. |
| `electron/services/clipboard-actions.js` | 10 % token overlap with the reference's `web-search.js`, above the 1–7 % background. Not resolved. |
| Reference media in section 2, item G | Whether the vendor created them or licensed them from a fourth party. |
| Models and fonts in section 4 marked "by file name" | Upstream and licence were inferred from the file name only. The files were not compared with upstream releases. |
| Narration recordings | The terms of the text-to-speech service for generated audio were not reviewed. |
| `electron/main.js` | Not compared with the strings recovered from the reference's bytecode (`readable/main-jsc`). Overlap with all compared reference files is 1 %. |
| Ideas, structure, feature set, screen design | This audit compares text and bytes. It cannot tell whether an ORIGINAL file re-implements reference behaviour closely enough to matter legally. |
| Repository visibility and past pushes | Visibility was not checked by this audit. Whether `local-history` or the tag was ever pushed and later deleted cannot be seen from the local repository. |
| Forks and clones | Whether anyone copied the public repository is not known. |

## 7. Method and limits

**Inputs.** Repository files were read from the commit (`git cat-file`), not from the working directory, so uncommitted edits are not covered. Reference files were read from these parts of the extracted reference tree: `asar/dist`, `asar/electron`, `asar/package.json`, `app/resources/vendor-voice`, `app/resources/vendor-computer`, `app/resources/wake_word_bg.py`, `app/resources/videos`, `app/resources/public`, `readable/renderer`, `readable/renderer-deob`, `prompts` (443 files, 122.0 MB). In addition, every binary file with no match was searched for by size and SHA-256 across the entire extracted tree (30,860 files); that search found the 6 videos under `installer/resources/videos`.

**Tests, in order.**

1. SHA-256 of the file against every reference file → REFERENCE_UNCHANGED.
2. SHA-256 after CRLF→LF normalisation (text) → REFERENCE_UNCHANGED.
3. SHA-256 after also replacing the old and new product names with one placeholder → REFERENCE_MODIFIED, "rename only".
4. Token-sequence overlap (text). Each file is split into tokens (identifiers, numbers, punctuation; white space ignored; product names neutralised) and into runs of 8 consecutive tokens. Two figures: the share of the current file's runs that occur in a reference file, and the share of the reference file's runs that are still in the current file. This is insensitive to reformatting and line endings. A file is REFERENCE_MODIFIED if, against the reference file of the same name, the first figure is 15 % or more or the second is 50 % or more; or if the first figure is 15 % or more against any reference file. "% changed" is 100 minus the first figure.
5. The large bundle files were compared by line-level `difflib` ratio.
6. THIRD_PARTY and GENERATED were assigned by path and confirmed by the hash match with the reference and, where one exists, the licence header in the file.
7. Narration files were classed from the evidence in section 2, item F.
8. History: the git blob id of every reference file was computed and looked up in the objects reachable from each ref.

Files written for this project score 1–7 % on test 4 against their closest reference file. Scores between 8.5 % and 15 % are flagged, not reclassified.

**Limits.**

- Text comparison finds copying. It does not find re-implementation, paraphrase, or translation into different wording. Narration translations were found from the project's own files, not by comparison.
- Images, audio and video were compared by exact bytes only. A re-encoded, resized or edited copy of a reference image would not match; such files are listed as UNKNOWN where the question arises.
- Text files with no hash match were compared with the reference roots listed above, not with the whole extracted tree (which also holds Python virtual environments, an embedded Python and `node_modules`).
- The four exceptions to the 15 % rule (`tools/lang-rules.js`, `tools/patch-bundle.js`, and CSS-against-CSS for `dist/jv-polish.css` and `phone/style.css`) are judgement calls, stated in sections 2 and 6.
- Third-party upstreams marked "by file name" are not verified.
- Untracked and ignored files (runtimes, virtual environments, `node_modules`, `release/`, `.claude/`) are out of scope. So are dependency licences.
- The audit scripts and their raw output were kept outside the repository and are not part of it.
- No reference source code, prompt text or vendor text is reproduced in this document.

## Appendix: per-file table

All files that are not ORIGINAL, plus ORIGINAL files that carry a flag. The 206 narration recordings are shown as two grouped rows. Unflagged ORIGINAL files are counted per directory in section 3. Reference paths are relative to the extracted reference tree.

| Path | Class | Size (bytes) | sha256 (first 12) | Matching reference path | % changed | Basis / note |
|---|---|---:|---|---|---:|---|
| `build/icon.ico` | UNKNOWN | 143045 | `801fa53f60be` |  |  | image; no byte match in reference; source of artwork not recorded in repo |
| `build/icon.png` | UNKNOWN | 94441 | `cd49f77e124e` |  |  | image; no byte match in reference; source of artwork not recorded in repo |
| `build/logo-source.webp` | UNKNOWN | 1233890 | `380ec7f62969` |  |  | image; no byte match in reference; source of artwork not recorded in repo |
| `dist-src/icons-DBEHCk3H.deob.js` | GENERATED | 100398 | `cbbe559dff85` | `readable/renderer-deob/icons-DBEHCk3H.js` |  | De-obfuscated copy of the reference icons chunk, unchanged (byte-identical) |
| `dist-src/index-jctDx1f9.deob.js` | GENERATED | 5833925 | `6a6542586625` | `readable/renderer-deob/index-jctDx1f9.js` |  | De-obfuscated copy of the reference renderer bundle, edited |
| `dist/assets/icons-DBEHCk3H.js` | GENERATED | 77994 | `de547dc47db6` | `asar/dist/assets/icons-DBEHCk3H.js` |  | Reference build chunk: lucide-react 0.562.0 (ISC) + React (MIT) inside the vendor's obfuscated wrapper, unchanged (byte-identical) |
| `dist/assets/index-CnqAhXdy.css` | GENERATED | 357815 | `31301ca71e48` | `asar/dist/assets/index-CnqAhXdy.css` |  | Reference renderer stylesheet (vendor build output), unchanged (byte-identical) |
| `dist/assets/index-jctDx1f9.js` | GENERATED | 4222564 | `bccf0d1b548a` | `asar/dist/assets/index-jctDx1f9.js` |  | Reference renderer bundle (vendor app code), patched by tools/patch-bundle.js |
| `dist/assets/markdown-BE2dNmuO.js` | GENERATED | 157337 | `e018b3a65215` | `asar/dist/assets/markdown-BE2dNmuO.js` |  | Reference build chunk: React JSX runtime (MIT) + markdown libraries, unchanged (byte-identical) |
| `dist/assets/particles.worker-BuS4w4Gk.js` | GENERATED | 10255 | `36495563bf04` | `asar/dist/assets/particles.worker-BuS4w4Gk.js` |  | Reference build chunk (vendor worker code), unchanged (byte-identical) |
| `dist/assets/react-iPBG5svX.js` | GENERATED | 3892 | `66e3f27242ce` | `asar/dist/assets/react-iPBG5svX.js` |  | Reference build chunk: React DOM (MIT), unchanged (byte-identical) |
| `dist/assets/ticker.worker-CVyXeOnM.js` | GENERATED | 183 | `3baae8e1f656` | `asar/dist/assets/ticker.worker-CVyXeOnM.js` |  | Reference build chunk (vendor worker code), unchanged (byte-identical) |
| `dist/audio-processor-worklet.js` | REFERENCE_UNCHANGED | 1218 | `45f0b983774c` | `asar/dist/audio-processor-worklet.js` |  | identical after line-ending normalisation |
| `dist/audio/02_hologram_panel_open.wav` | REFERENCE_UNCHANGED | 605798 | `dd3fb1bf2fec` | `asar/dist/audio/02_hologram_panel_open.wav` |  | byte-identical |
| `dist/audio/03_data_scan.wav` | REFERENCE_UNCHANGED | 811844 | `711df1691890` | `asar/dist/audio/03_data_scan.wav` |  | byte-identical |
| `dist/audio/04_ui_click.wav` | REFERENCE_UNCHANGED | 80198 | `a446e856e8ac` | `asar/dist/audio/04_ui_click.wav` |  | byte-identical |
| `dist/audio/05_access_granted.wav` | REFERENCE_UNCHANGED | 1096562 | `e442819a4735` | `asar/dist/audio/05_access_granted.wav` |  | byte-identical |
| `dist/audio/06_soft_error.wav` | REFERENCE_UNCHANGED | 414986 | `71f818640cf8` | `asar/dist/audio/06_soft_error.wav` |  | byte-identical |
| `dist/audio/10_room_tone_ambience_LOOP.wav` | REFERENCE_UNCHANGED | 3456044 | `1e8b80a97394` | `asar/dist/audio/10_room_tone_ambience_LOOP.wav` |  | byte-identical |
| `dist/audio/access_granted.wav` | REFERENCE_UNCHANGED | 37594 | `ee4ac42a999d` | `asar/dist/audio/access_granted.wav` |  | byte-identical |
| `dist/audio/action.wav` | REFERENCE_UNCHANGED | 88908 | `a254996a8d60` | `asar/dist/audio/action.wav` |  | byte-identical |
| `dist/audio/alert.wav` | REFERENCE_UNCHANGED | 1588748 | `47ec9f4de97d` | `asar/dist/audio/alert.wav` |  | byte-identical |
| `dist/audio/apperance_loading.wav` | REFERENCE_UNCHANGED | 152972 | `1f60183a4f66` | `asar/dist/audio/apperance_loading.wav` |  | byte-identical |
| `dist/audio/button.wav` | REFERENCE_UNCHANGED | 37608 | `16f46ed50191` | `asar/dist/audio/button.wav` |  | byte-identical |
| `dist/audio/hover.wav` | REFERENCE_UNCHANGED | 44116 | `1e187da9a2fe` | `asar/dist/audio/hover.wav` |  | byte-identical |
| `dist/audio/hover_button.wav` | REFERENCE_UNCHANGED | 31244 | `9df6b1e04fa8` | `asar/dist/audio/hover_button.wav` |  | byte-identical |
| `dist/audio/initialize.wav` | REFERENCE_UNCHANGED | 223498 | `4bdbf90d2219` | `asar/dist/audio/initialize.wav` |  | byte-identical |
| `dist/audio/loading.wav` | REFERENCE_UNCHANGED | 356276 | `f22abc80f79b` | `asar/dist/audio/loading.wav` |  | byte-identical |
| `dist/audio/mic.wav` | REFERENCE_UNCHANGED | 140200 | `7b49f1c25bcb` | `asar/dist/audio/mic.wav` |  | byte-identical |
| `dist/avatar/female-light-bob.jpg` | REFERENCE_UNCHANGED | 125691 | `860117826de3` | `asar/dist/avatar/female-light-bob.jpg` |  | byte-identical |
| `dist/avatar/female-light-silk.jpg` | REFERENCE_UNCHANGED | 126285 | `1890e51d4f47` | `asar/dist/avatar/female-light-silk.jpg` |  | byte-identical |
| `dist/avatar/female-light.jpg` | REFERENCE_UNCHANGED | 157304 | `b6a56a0895dd` | `asar/dist/avatar/female-light.jpg` |  | byte-identical |
| `dist/earth/earth-day.jpg` | REFERENCE_UNCHANGED | 316730 | `ba3842e5e05f` | `asar/dist/earth/earth-day.jpg` |  | byte-identical |
| `dist/earth/earth-night.jpg` | REFERENCE_UNCHANGED | 128816 | `e06102271b1d` | `asar/dist/earth/earth-night.jpg` |  | byte-identical |
| `dist/facelock/face_landmarker.task` | THIRD_PARTY | 3758596 | `64184e229b26` | `asar/dist/facelock/face_landmarker.task` |  | By file name: Google MediaPipe Face Landmarker model (Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-300-normal.woff2` | THIRD_PARTY | 21080 | `8e0eaa0d5d89` | `asar/dist/facelock/fonts/barlow-condensed-latin-300-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-400-normal.woff2` | THIRD_PARTY | 21164 | `7fff1bb22e57` | `asar/dist/facelock/fonts/barlow-condensed-latin-400-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-500-normal.woff2` | THIRD_PARTY | 21424 | `460f141ec8f6` | `asar/dist/facelock/fonts/barlow-condensed-latin-500-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/barlow-condensed-latin-600-normal.woff2` | THIRD_PARTY | 22308 | `215a93c696f4` | `asar/dist/facelock/fonts/barlow-condensed-latin-600-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/jetbrains-mono-latin-400-normal.woff2` | THIRD_PARTY | 21168 | `14425ba9c695` | `asar/dist/facelock/fonts/jetbrains-mono-latin-400-normal.woff2` |  | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/fonts/jetbrains-mono-latin-500-normal.woff2` | THIRD_PARTY | 21832 | `cb182feeed4d` | `asar/dist/facelock/fonts/jetbrains-mono-latin-500-normal.woff2` |  | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/facelock/ort-wasm-simd-threaded.wasm` | THIRD_PARTY | 14239897 | `3398c10d07d2` | `asar/dist/facelock/ort-wasm-simd-threaded.wasm` |  | ONNX Runtime Web (by file name, pairs with the bundle); MIT; no header in binary; copy is byte-identical to the reference's |
| `dist/facelock/ort.wasm.bundle.min.js` | THIRD_PARTY | 73054 | `11e64bd8ffe1` | `asar/dist/facelock/ort.wasm.bundle.min.js` |  | ONNX Runtime Web v1.30.0, Microsoft; MIT (file header); copy is byte-identical to the reference's |
| `dist/facelock/sface.onnx` | THIRD_PARTY | 38696353 | `0ba9fbfa01b5` | `asar/dist/facelock/sface.onnx` |  | By file name: SFace face-recognition model (OpenCV Zoo, Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/icon.ico` | UNKNOWN | 143045 | `801fa53f60be` |  |  | image; no byte match in reference; source of artwork not recorded in repo |
| `dist/index.html` | REFERENCE_MODIFIED | 19282 | `eb349aaca755` | `asar/dist/index.html` | 92 | 8% of this file found in counterpart; 95% of counterpart retained |
| `dist/jv-polish.css` | ORIGINAL | 7507 |  |  |  | FLAG: 19% token overlap with reference stylesheet; may be common CSS idioms; unresolved |
| `dist/logo.png` | UNKNOWN | 287829 | `7e133dafa6de` | `asar/dist/logo.png` |  | image; no byte match in reference; source of artwork not recorded in repo; replaces a reference file of the same name |
| `dist/logo_withoutbackground.png` | UNKNOWN | 397610 | `e6aa1b3a6ec6` | `asar/dist/logo_withoutbackground.png` |  | image; no byte match in reference; source of artwork not recorded in repo; replaces a reference file of the same name |
| `dist/mediapipe/hand_landmarker.task` | THIRD_PARTY | 7819105 | `1c454b1f487e` | `asar/dist/mediapipe/hand_landmarker.task` |  | By file name: Google MediaPipe Hand Landmarker model (Apache-2.0); NOT verified from the file; copy is byte-identical to the reference's |
| `dist/mediapipe/wasm/vision_wasm_internal.js` | THIRD_PARTY | 322044 | `e7fd9858e8e8` | `asar/dist/mediapipe/wasm/vision_wasm_internal.js` |  | By file name: MediaPipe Tasks Vision WASM loader (Apache-2.0); header is Emscripten boilerplate, no licence text; copy is identical after line-ending normalisation to the reference's |
| `dist/mediapipe/wasm/vision_wasm_internal.wasm` | THIRD_PARTY | 11153617 | `6a5c64584c2a` | `asar/dist/mediapipe/wasm/vision_wasm_internal.wasm` |  | By file name: MediaPipe Tasks Vision WASM (Apache-2.0); no header in binary; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-300-normal.woff2` | THIRD_PARTY | 21080 | `8e0eaa0d5d89` | `asar/dist/facelock/fonts/barlow-condensed-latin-300-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-400-normal.woff2` | THIRD_PARTY | 21164 | `7fff1bb22e57` | `asar/dist/facelock/fonts/barlow-condensed-latin-400-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-500-normal.woff2` | THIRD_PARTY | 21424 | `460f141ec8f6` | `asar/dist/facelock/fonts/barlow-condensed-latin-500-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-condensed-latin-600-normal.woff2` | THIRD_PARTY | 22308 | `215a93c696f4` | `asar/dist/facelock/fonts/barlow-condensed-latin-600-normal.woff2` |  | By file name: Barlow Condensed (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-400-normal.woff2` | THIRD_PARTY | 22196 | `b0a8ad37ac45` | `asar/dist/onboarding/fonts/barlow-latin-400-normal.woff2` |  | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-500-normal.woff2` | THIRD_PARTY | 22008 | `cd759df8ef9e` | `asar/dist/onboarding/fonts/barlow-latin-500-normal.woff2` |  | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/barlow-latin-600-normal.woff2` | THIRD_PARTY | 22772 | `4b52ddd4836b` | `asar/dist/onboarding/fonts/barlow-latin-600-normal.woff2` |  | By file name: Barlow (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/jetbrains-mono-latin-400-normal.woff2` | THIRD_PARTY | 21168 | `14425ba9c695` | `asar/dist/facelock/fonts/jetbrains-mono-latin-400-normal.woff2` |  | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/fonts/jetbrains-mono-latin-500-normal.woff2` | THIRD_PARTY | 21832 | `cb182feeed4d` | `asar/dist/facelock/fonts/jetbrains-mono-latin-500-normal.woff2` |  | By file name: JetBrains Mono (SIL OFL 1.1), Fontsource-style subset; licence NOT verified from the file; copy is byte-identical to the reference's |
| `dist/onboarding/memory/love.webp` | REFERENCE_UNCHANGED | 28574 | `47ee5cb8d5ca` | `asar/dist/onboarding/memory/love.webp` |  | byte-identical |
| `dist/onboarding/memory/mithai.webp` | REFERENCE_UNCHANGED | 31800 | `7c08ff679e30` | `asar/dist/onboarding/memory/mithai.webp` |  | byte-identical |
| `dist/onboarding/memory/pet.webp` | REFERENCE_UNCHANGED | 109508 | `0d970e335a79` | `asar/dist/onboarding/memory/pet.webp` |  | byte-identical |
| `dist/onboarding/memory/rooftop.webp` | REFERENCE_UNCHANGED | 71514 | `5dd39a7a734c` | `asar/dist/onboarding/memory/rooftop.webp` |  | byte-identical |
| `dist/onboarding/memory/trip.webp` | REFERENCE_UNCHANGED | 61818 | `03ec38676b0f` | `asar/dist/onboarding/memory/trip.webp` |  | byte-identical |
| `dist/onboarding/music/onboarding-score.mp3` | REFERENCE_UNCHANGED | 3799102 | `737220a872ed` | `asar/dist/onboarding/music/onboarding-score.mp3` |  | byte-identical |
| `dist/vendor/mermaid.min.js` | THIRD_PARTY | 3164970 | `217b66ef4279` | `asar/dist/vendor/mermaid.min.js` |  | Mermaid (bundles lodash, DOMPurify and others); MIT per embedded notices; DOMPurify Apache-2.0/MPL-2.0; copy is byte-identical to the reference's |
| `electron/main/bootstrap/jarvis-bootstrap.js` | REFERENCE_MODIFIED | 2137 | `2803d155e403` | `asar/electron/main/bootstrap/vendor-bootstrap.js` | <1 | identical except product-name tokens (rename only) |
| `electron/main/ipc/awareness-handlers.js` | REFERENCE_MODIFIED | 2559 | `3f1c50eaa8b8` | `asar/electron/main/ipc/awareness-handlers.js` | 64 | 36% of this file found in counterpart; 78% of counterpart retained |
| `electron/main/ipc/computer-handlers.js` | REFERENCE_MODIFIED | 3469 | `75a7dd65a464` | `asar/electron/main/ipc/computer-handlers.js` | 73 | 27% of this file found in counterpart; 74% of counterpart retained |
| `electron/main/ipc/facelock-handlers.js` | REFERENCE_MODIFIED | 4034 | `d14478824b3d` | `asar/electron/main/ipc/facelock-handlers.js` | 59 | 41% of this file found in counterpart; 83% of counterpart retained |
| `electron/main/ipc/file-memory-handlers.js` | REFERENCE_MODIFIED | 5238 | `0a5e9b921174` | `asar/electron/main/ipc/file-memory-handlers.js` | 28 | 72% of this file found in counterpart; 90% of counterpart retained |
| `electron/main/ipc/index.js` | REFERENCE_MODIFIED | 4660 | `ea1a6467232b` | `asar/electron/main/ipc/index.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/main/ipc/memory-handlers.js` | REFERENCE_MODIFIED | 6123 | `6de81dea40df` | `asar/electron/main/ipc/memory-handlers.js` | 11 | 89% of this file found in counterpart; 99% of counterpart retained |
| `electron/main/ipc/onboarding-handlers.js` | REFERENCE_UNCHANGED | 2562 | `3aab03b328ce` | `asar/electron/main/ipc/onboarding-handlers.js` |  | byte-identical |
| `electron/main/ipc/skills-handlers.js` | REFERENCE_MODIFIED | 12570 | `a4d20bf8316a` | `asar/electron/main/ipc/skills-handlers.js` | 64 | 36% of this file found in counterpart; 92% of counterpart retained |
| `electron/main/ipc/system-handlers.js` | REFERENCE_MODIFIED | 31143 | `5effd27de3cc` | `asar/electron/main/ipc/system-handlers.js` | 37 | 63% of this file found in counterpart; 76% of counterpart retained |
| `electron/main/ipc/tutorial-handlers.js` | REFERENCE_MODIFIED | 2382 | `d5e6d2aefded` | `asar/electron/main/ipc/tutorial-handlers.js` | 13 | 87% of this file found in counterpart; 95% of counterpart retained |
| `electron/main/ipc/visual-memory-handlers.js` | REFERENCE_MODIFIED | 6657 | `9664087b78d2` | `asar/electron/main/ipc/visual-memory-handlers.js` | 22 | 78% of this file found in counterpart; 90% of counterpart retained |
| `electron/main/ipc/voice-beta-handlers.js` | REFERENCE_MODIFIED | 5764 | `413d4320c270` | `asar/electron/main/ipc/voice-beta-handlers.js` | 14 | 86% of this file found in counterpart; 100% of counterpart retained |
| `electron/main/ipc/weather-handlers.js` | REFERENCE_MODIFIED | 1769 | `e6fc57a0e17b` | `asar/electron/main/ipc/weather-handlers.js` | 48 | 52% of this file found in counterpart; 74% of counterpart retained |
| `electron/main/ipc/whatsapp-handlers.js` | REFERENCE_MODIFIED | 7865 | `8f9142e399e1` | `asar/electron/main/ipc/whatsapp-handlers.js` | 64 | 36% of this file found in counterpart; 71% of counterpart retained |
| `electron/main/ipc/world-feed-handlers.js` | REFERENCE_MODIFIED | 4899 | `26ccfbe8ca57` | `asar/electron/main/ipc/world-feed-handlers.js` | 13 | 87% of this file found in counterpart; 94% of counterpart retained |
| `electron/main/shared/paths.js` | REFERENCE_MODIFIED | 1929 | `0296f0fbab55` | `asar/electron/main/shared/paths.js` | <1 | identical except product-name tokens (rename only) |
| `electron/preload.js` | REFERENCE_MODIFIED | 123546 | `cb996dc8b9da` | `asar/electron/preload.js` | 90 | 10% of this file found in counterpart; 98% of counterpart retained |
| `electron/services/account-profile.js` | REFERENCE_UNCHANGED | 3249 | `793add2a1954` | `asar/electron/services/account-profile.js` |  | byte-identical. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/awareness-focus-watch.js` | REFERENCE_MODIFIED | 7008 | `abcd04e1b0a7` | `asar/electron/services/awareness-focus-watch.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/awareness-manager.js` | REFERENCE_MODIFIED | 24299 | `a10470c7f99a` | `asar/electron/services/awareness-manager.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/awareness-timeline.js` | REFERENCE_MODIFIED | 13094 | `53f376863bf6` | `asar/electron/services/awareness-timeline.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/character-report.js` | REFERENCE_MODIFIED | 6766 | `c1a099468fd0` | `asar/electron/services/character-report.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/chat-store.js` | REFERENCE_UNCHANGED | 7690 | `fd74eeb98a14` | `asar/electron/services/chat-store.js` |  | byte-identical |
| `electron/services/clipboard-actions.js` | ORIGINAL | 14357 |  |  |  | FLAG: 10% token overlap with asar/electron/services/web-search.js; above the 1-7% background seen in other new files |
| `electron/services/computer-manager.js` | REFERENCE_MODIFIED | 49278 | `a8bf4affbeb3` | `asar/electron/services/computer-manager.js` | 3 | 97% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/computer-overlay.js` | REFERENCE_MODIFIED | 11304 | `a17e35c0ab75` | `asar/electron/services/computer-overlay.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/computer-runtime.js` | REFERENCE_MODIFIED | 8543 | `06fd91ca7aed` | `asar/electron/services/computer-runtime.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/desktop-manager.js` | REFERENCE_MODIFIED | 31179 | `ad38bd4c0391` | `asar/electron/services/desktop-manager.js` | 50 | 50% of this file found in counterpart; 83% of counterpart retained |
| `electron/services/desktop-presence-native.js` | REFERENCE_MODIFIED | 35185 | `18e5de6057f4` | `asar/electron/services/desktop-presence-native.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/desktop-presence.js` | REFERENCE_MODIFIED | 41331 | `6b6366ca4eff` | `asar/electron/services/desktop-presence.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/facelock-core.js` | REFERENCE_UNCHANGED | 9717 | `53d11e7512a5` | `asar/electron/services/facelock-core.js` |  | byte-identical |
| `electron/services/facelock-manager.js` | REFERENCE_UNCHANGED | 9505 | `3004f32bc209` | `asar/electron/services/facelock-manager.js` |  | identical after line-ending normalisation |
| `electron/services/file-content-search.js` | REFERENCE_MODIFIED | 3644 | `9754e25a297f` | `asar/electron/main/ipc/system-handlers.js` | 75 | 25% of this file found in asar/electron/main/ipc/system-handlers.js (no same-name counterpart) |
| `electron/services/file-memory/migrate.js` | REFERENCE_MODIFIED | 24020 | `704cc458ec01` | `asar/electron/services/file-memory/migrate.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/file-memory/official.js` | REFERENCE_UNCHANGED | 22398 | `db18e42d9860` | `asar/electron/services/file-memory/official.js` |  | byte-identical |
| `electron/services/file-memory/rules.js` | REFERENCE_UNCHANGED | 2137 | `ab48784ff363` | `asar/electron/services/file-memory/rules.js` |  | byte-identical |
| `electron/services/file-memory/service.js` | REFERENCE_MODIFIED | 12282 | `eab443b0e0d9` | `asar/electron/services/file-memory/service.js` | 4 | 96% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/file-memory/store.js` | REFERENCE_MODIFIED | 40307 | `6ed863948c43` | `asar/electron/services/file-memory/store.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/found-us-answer.js` | REFERENCE_UNCHANGED | 2340 | `9048ef63d7e0` | `asar/electron/services/found-us-answer.js` |  | byte-identical. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/frame-guard.js` | REFERENCE_MODIFIED | 2863 | `5052faa9db45` | `asar/electron/services/frame-guard.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/gesture-control.js` | REFERENCE_MODIFIED | 14622 | `4be97c681f23` | `asar/electron/services/gesture-control.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/gesture-motor.js` | REFERENCE_UNCHANGED | 8920 | `4d500c42a13e` | `asar/electron/services/gesture-motor.js` |  | byte-identical |
| `electron/services/key-store.js` | REFERENCE_MODIFIED | 13040 | `971630c35316` | `asar/electron/services/key-store.js` | 83 | 17% of this file found in counterpart; 58% of counterpart retained |
| `electron/services/launch-at-login.js` | REFERENCE_MODIFIED | 10718 | `3a2d8a114fb1` | `asar/electron/services/launch-at-login.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/login-result-page.js` | REFERENCE_MODIFIED | 8700 | `70e8e0481e71` | `asar/electron/services/login-result-page.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/machine-id.js` | REFERENCE_MODIFIED | 5087 | `c0bb3eb201d1` | `asar/electron/services/machine-id.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/macos-permissions.js` | REFERENCE_UNCHANGED | 2966 | `77c5d30c7fd3` | `asar/electron/services/macos-permissions.js` |  | identical after line-ending normalisation. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/macos-updater.js` | REFERENCE_MODIFIED | 13334 | `eb8d25d81eb2` | `asar/electron/services/macos-updater.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/media-browser.js` | REFERENCE_MODIFIED | 13614 | `1751d0f91cf6` | `asar/electron/services/media-browser.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/media-finder.js` | REFERENCE_MODIFIED | 30036 | `12849bde4367` | `asar/electron/services/media-finder.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/memory/config.js` | REFERENCE_MODIFIED | 12989 | `46142d9c7d46` | `asar/electron/services/memory/config.js` | 5 | 95% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/memory/consolidate.js` | REFERENCE_UNCHANGED | 3787 | `414c427a751a` | `asar/electron/services/memory/consolidate.js` |  | byte-identical |
| `electron/services/memory/context.js` | REFERENCE_MODIFIED | 15350 | `9481f8923937` | `asar/electron/services/memory/context.js` | 3 | 97% of this file found in counterpart; 98% of counterpart retained |
| `electron/services/memory/db.js` | REFERENCE_MODIFIED | 12757 | `a869e7c98d03` | `asar/electron/services/memory/db.js` | 13 | 87% of this file found in counterpart; 94% of counterpart retained |
| `electron/services/memory/digest.js` | REFERENCE_MODIFIED | 24123 | `510e49c77308` | `asar/electron/services/memory/digest.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/memory/jobs.js` | REFERENCE_UNCHANGED | 6495 | `8122d5aaf350` | `asar/electron/services/memory/jobs.js` |  | byte-identical |
| `electron/services/memory/lexicon.js` | REFERENCE_MODIFIED | 9777 | `97133d652be2` | `asar/electron/services/memory/lexicon.js` | 82 | 18% of this file found in counterpart; 15% of counterpart retained |
| `electron/services/memory/llm-relay.js` | REFERENCE_MODIFIED | 3371 | `b18fc1423387` | `asar/electron/services/memory/llm-relay.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/memory/normalize.js` | REFERENCE_MODIFIED | 32579 | `04b39c844aba` | `asar/electron/services/memory/normalize.js` | 19 | 81% of this file found in counterpart; 78% of counterpart retained |
| `electron/services/memory/recall-agent.js` | REFERENCE_MODIFIED | 25253 | `76afe896ff02` | `asar/electron/services/memory/recall-agent.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/memory/schema.js` | REFERENCE_MODIFIED | 17048 | `5e8594e12d9d` | `asar/electron/services/memory/schema.js` | 25 | 75% of this file found in counterpart; 95% of counterpart retained |
| `electron/services/memory/search.js` | REFERENCE_MODIFIED | 27283 | `d642a1e024b7` | `asar/electron/services/memory/search.js` | 11 | 89% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/memory/secrets.js` | REFERENCE_MODIFIED | 46558 | `e4487d94a9bd` | `asar/electron/services/memory/secrets.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/memory/service.js` | REFERENCE_MODIFIED | 43215 | `d5254bf4a068` | `asar/electron/services/memory/service.js` | 16 | 84% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/memory/store.js` | REFERENCE_MODIFIED | 55763 | `4a376a299887` | `asar/electron/services/memory/store.js` | 26 | 74% of this file found in counterpart; 97% of counterpart retained |
| `electron/services/memory/timefmt.js` | REFERENCE_UNCHANGED | 6845 | `bdc31914a591` | `asar/electron/services/memory/timefmt.js` |  | byte-identical |
| `electron/services/onboarding-answers.js` | REFERENCE_UNCHANGED | 2199 | `0db5af554ec2` | `asar/electron/services/onboarding-answers.js` |  | identical after line-ending normalisation. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/platform-utils.js` | REFERENCE_UNCHANGED | 10473 | `154dc54b4cb4` | `asar/electron/services/platform-utils.js` |  | identical after line-ending normalisation |
| `electron/services/push-to-talk-gesture.js` | REFERENCE_UNCHANGED | 3762 | `7beb40d44278` | `asar/electron/services/push-to-talk-gesture.js` |  | byte-identical |
| `electron/services/push-to-talk-keys.js` | REFERENCE_MODIFIED | 6463 | `1afe3f10699a` | `asar/electron/services/push-to-talk-keys.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/push-to-talk.js` | REFERENCE_MODIFIED | 20579 | `47c032b5796c` | `asar/electron/services/push-to-talk.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/python-runtime.js` | REFERENCE_MODIFIED | 8070 | `1671dd65418b` | `asar/electron/services/python-runtime.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/server-clock.js` | REFERENCE_UNCHANGED | 4837 | `f5786b900994` | `asar/electron/services/server-clock.js` |  | byte-identical. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/shell-runner.js` | REFERENCE_MODIFIED | 18306 | `a9c6bc74605c` | `asar/electron/services/shell-runner.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/skills/library.js` | REFERENCE_MODIFIED | 37231 | `79ea6e6ad9cd` | `asar/electron/services/skills/library.js` | 33 | 67% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/staged-updater.js` | REFERENCE_MODIFIED | 79966 | `ce4a76cdaee0` | `asar/electron/services/staged-updater.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained. **Deleted from the working tree on 8 December 2026** (still in git history). |
| `electron/services/static-server.js` | REFERENCE_MODIFIED | 6903 | `bbb6dfd4ea74` | `asar/electron/services/static-server.js` | 6 | 94% of this file found in counterpart; 96% of counterpart retained |
| `electron/services/telemetry.js` | REFERENCE_MODIFIED | 24753 | `19bd5f95aa16` | `asar/electron/services/telemetry.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/visual-memory/faces.js` | REFERENCE_MODIFIED | 14401 | `16a1eea1b4b1` | `asar/electron/services/visual-memory/faces.js` | 1 | 99% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/visual-memory/photo-codec.js` | REFERENCE_UNCHANGED | 8839 | `e9aea163cfee` | `asar/electron/services/visual-memory/photo-codec.js` |  | byte-identical |
| `electron/services/visual-memory/photos.js` | REFERENCE_UNCHANGED | 18832 | `1def43138c3f` | `asar/electron/services/visual-memory/photos.js` |  | identical after line-ending normalisation |
| `electron/services/visual-memory/service.js` | REFERENCE_MODIFIED | 11624 | `9dbb55d7c27c` | `asar/electron/services/visual-memory/service.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/visual-page-capture.js` | REFERENCE_UNCHANGED | 9363 | `6546d7ca3647` | `asar/electron/services/visual-page-capture.js` |  | byte-identical |
| `electron/services/voice-beta-manager.js` | REFERENCE_MODIFIED | 126413 | `ceb386777647` | `asar/electron/services/voice-beta-manager.js` | 21 | 79% of this file found in counterpart; 99% of counterpart retained |
| `electron/services/voice-reminders.js` | REFERENCE_MODIFIED | 2724 | `6a5c6b239d0d` | `asar/electron/services/voice-reminders.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/voice-runtime.js` | REFERENCE_MODIFIED | 6581 | `1b05e20d596d` | `asar/electron/services/voice-runtime.js` | <1 | identical except product-name tokens (rename only) |
| `electron/services/weather.js` | REFERENCE_MODIFIED | 7175 | `dd2e38531171` | `asar/electron/services/weather.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/web-search.js` | REFERENCE_MODIFIED | 18226 | `29920b37ec63` | `asar/electron/services/web-search.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `electron/services/world-feed.js` | REFERENCE_MODIFIED | 37256 | `5f9b3d6667ce` | `asar/electron/services/world-feed.js` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-computer/esc_guard.py` | REFERENCE_UNCHANGED | 9730 | `28a7b76040e0` | `app/resources/vendor-computer/esc_guard.py` |  | byte-identical |
| `jarvis-computer/jarvis_overlay.py` | REFERENCE_MODIFIED | 15087 | `39716281d1c2` | `app/resources/vendor-computer/vendor_overlay.py` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-computer/overlay_hud.py` | REFERENCE_MODIFIED | 58589 | `412d1fae3555` | `app/resources/vendor-computer/overlay_hud.py` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-computer/requirements.txt` | REFERENCE_MODIFIED | 1049 | `f20f305774b6` | `app/resources/vendor-computer/requirements.txt` | <1 | identical except product-name tokens (rename only) |
| `jarvis-computer/runner.py` | REFERENCE_MODIFIED | 60363 | `47aa60fa8f91` | `app/resources/vendor-computer/runner.py` | 16 | 84% of this file found in counterpart; 98% of counterpart retained |
| `jarvis-voice/agent_prompt.md` | REFERENCE_MODIFIED | 3116 | `13f192b15bcd` | `app/resources/vendor-voice/agent_prompt.md` | 19 | 81% of this file found in counterpart; 99% of counterpart retained |
| `jarvis-voice/characters/female_soulmate.toml` | REFERENCE_MODIFIED | 3749 | `b1e440efab21` | `app/resources/vendor-voice/characters/female_soulmate.toml` | 45 | 55% of this file found in counterpart; 77% of counterpart retained |
| `jarvis-voice/characters/male_jarvis.toml` | REFERENCE_MODIFIED | 1377 | `dc0f16ffe5aa` | `app/resources/vendor-voice/characters/male_jarvis.toml` | 71 | 29% of this file found in counterpart; 56% of counterpart retained |
| `jarvis-voice/jarvis_voice/__init__.py` | REFERENCE_MODIFIED | 189 | `b7711f008bf7` | `app/resources/vendor-voice/vendor_voice/__init__.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/agent.py` | REFERENCE_MODIFIED | 139639 | `d4c59982f27a` | `app/resources/vendor-voice/vendor_voice/agent.py` | 22 | 78% of this file found in counterpart; 95% of counterpart retained |
| `jarvis-voice/jarvis_voice/agent_service.py` | REFERENCE_MODIFIED | 29554 | `59c57fc6c001` | `app/resources/vendor-voice/vendor_voice/agent_service.py` | 11 | 89% of this file found in counterpart; 93% of counterpart retained |
| `jarvis-voice/jarvis_voice/aim.py` | REFERENCE_MODIFIED | 7394 | `5f07da2dc0f6` | `app/resources/vendor-voice/vendor_voice/aim.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/bridge.py` | REFERENCE_MODIFIED | 3801 | `87d422044f8e` | `app/resources/vendor-voice/vendor_voice/bridge.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/clip_ears.py` | REFERENCE_MODIFIED | 20904 | `26f1e3e5cda8` | `app/resources/vendor-voice/vendor_voice/clip_ears.py` | 1 | 99% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-voice/jarvis_voice/cloud.py` | REFERENCE_MODIFIED | 6312 | `be75552d25d5` | `app/resources/vendor-voice/vendor_voice/cloud.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/config.py` | REFERENCE_MODIFIED | 85205 | `f4ae5f81db3e` | `app/resources/vendor-voice/vendor_voice/config.py` | 20 | 80% of this file found in counterpart; 95% of counterpart retained |
| `jarvis-voice/jarvis_voice/ears.py` | REFERENCE_MODIFIED | 46820 | `5a6b65e45ecb` | `app/resources/vendor-voice/vendor_voice/ears.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/errors.py` | REFERENCE_MODIFIED | 7602 | `cbce2e45f8d9` | `app/resources/vendor-voice/vendor_voice/errors.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/floor.py` | REFERENCE_MODIFIED | 24180 | `7bf74a8efef1` | `app/resources/vendor-voice/vendor_voice/floor.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/gemini_relay.py` | REFERENCE_MODIFIED | 46835 | `734a28e98147` | `app/resources/vendor-voice/vendor_voice/gemini_relay.py` | 7 | 93% of this file found in counterpart; 99% of counterpart retained |
| `jarvis-voice/jarvis_voice/hands.py` | REFERENCE_MODIFIED | 21368 | `864660937d5d` | `app/resources/vendor-voice/vendor_voice/hands.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/host.py` | REFERENCE_MODIFIED | 1565 | `58433168a2fe` | `app/resources/vendor-voice/vendor_voice/host.py` | 52 | 48% of this file found in counterpart; 93% of counterpart retained |
| `jarvis-voice/jarvis_voice/life.py` | REFERENCE_MODIFIED | 16997 | `75671774e887` | `app/resources/vendor-voice/vendor_voice/life.py` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-voice/jarvis_voice/loudness_guard.py` | REFERENCE_MODIFIED | 6206 | `c573e5f7f1b1` | `app/resources/vendor-voice/vendor_voice/loudness_guard.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/pipeline.py` | REFERENCE_MODIFIED | 47068 | `7f38c3524055` | `app/resources/vendor-voice/vendor_voice/pipeline.py` | 14 | 86% of this file found in counterpart; 98% of counterpart retained |
| `jarvis-voice/jarvis_voice/providers.py` | REFERENCE_MODIFIED | 11054 | `24038fde8c68` | `app/resources/vendor-voice/vendor_voice/providers.py` | 24 | 76% of this file found in counterpart; 95% of counterpart retained |
| `jarvis-voice/jarvis_voice/safety.py` | REFERENCE_MODIFIED | 58615 | `1fee7d9c9d68` | `app/resources/vendor-voice/vendor_voice/safety.py` | 69 | 31% of this file found in counterpart; 88% of counterpart retained |
| `jarvis-voice/jarvis_voice/schedules.py` | REFERENCE_MODIFIED | 5635 | `71cde0c21fda` | `app/resources/vendor-voice/vendor_voice/schedules.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/screen.py` | REFERENCE_MODIFIED | 27069 | `601e9f129596` | `app/resources/vendor-voice/vendor_voice/screen.py` | <1 | identical except product-name tokens (rename only) |
| `jarvis-voice/jarvis_voice/soul.py` | REFERENCE_MODIFIED | 24434 | `b9659e1d04cf` | `app/resources/vendor-voice/vendor_voice/soul.py` | 2 | 98% of this file found in counterpart; 98% of counterpart retained |
| `jarvis-voice/jarvis_voice/tts_gemini.py` | REFERENCE_MODIFIED | 39757 | `731e6fb09121` | `app/resources/vendor-voice/vendor_voice/tts_gemini.py` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-voice/jarvis_voice/turns.py` | REFERENCE_MODIFIED | 16219 | `2e47d87613eb` | `app/resources/vendor-voice/vendor_voice/turns.py` | 7 | 93% of this file found in counterpart; 91% of counterpart retained |
| `jarvis-voice/jarvis_voice/visual.py` | REFERENCE_MODIFIED | 18651 | `0fe2b642bedd` | `app/resources/vendor-voice/vendor_voice/visual.py` | 1 | 99% of this file found in counterpart; 98% of counterpart retained |
| `jarvis-voice/jarvis_voice/work.py` | REFERENCE_MODIFIED | 26819 | `0e284f280a29` | `app/resources/vendor-voice/vendor_voice/work.py` | 6 | 94% of this file found in counterpart; 99% of counterpart retained |
| `jarvis-voice/jarvis_voice/world.py` | REFERENCE_MODIFIED | 20603 | `5b96da56de17` | `app/resources/vendor-voice/vendor_voice/world.py` | 0 | 100% of this file found in counterpart; 100% of counterpart retained |
| `jarvis-voice/prompt.md` | REFERENCE_MODIFIED | 4897 | `9a409ac7c10b` | `app/resources/vendor-voice/prompt.md` | 19 | 81% of this file found in counterpart; 91% of counterpart retained |
| `jarvis-voice/requirements.txt` | REFERENCE_MODIFIED | 3901 | `21660c2d6918` | `app/resources/vendor-voice/requirements.txt` | 9 | 91% of this file found in counterpart; 99% of counterpart retained |
| `jarvis-voice/server.py` | REFERENCE_MODIFIED | 30002 | `ba44d94bc03e` | `app/resources/vendor-voice/server.py` | 25 | 75% of this file found in counterpart; 98% of counterpart retained |
| `jarvis-voice/settings.toml` | REFERENCE_MODIFIED | 9035 | `8208f885303d` | `app/resources/vendor-voice/settings.toml` | 6 | 94% of this file found in counterpart; 96% of counterpart retained |
| `jarvis-voice/work_prompt.md` | REFERENCE_MODIFIED | 2145 | `050635c8bcdd` | `app/resources/vendor-voice/work_prompt.md` | <1 | identical except product-name tokens (rename only) |
| `package.json` | REFERENCE_MODIFIED | 1813 | `43fcec261d2d` | `asar/package.json` | 70 | 30% of this file found in counterpart; 68% of counterpart retained |
| `phone/emblem.png` | UNKNOWN | 397610 | `e6aa1b3a6ec6` |  |  | image; no byte match in reference; source of artwork not recorded in repo |
| `phone/logo.png` | UNKNOWN | 287829 | `7e133dafa6de` | `asar/dist/logo.png` |  | image; no byte match in reference; source of artwork not recorded in repo; replaces a reference file of the same name |
| `phone/manifest.json` | UNKNOWN | 237 | `363461ce48e7` | `asar/electron/pwa/manifest.json` |  | tiny file (237 bytes); 35% token overlap with the reference PWA manifest, which may be generic manifest keys; unresolved |
| `phone/style.css` | ORIGINAL | 17065 |  |  |  | FLAG: 17% token overlap with reference stylesheet; may be common CSS idioms; unresolved |
| `tools/lang-rules.js` | ORIGINAL | 24831 |  |  |  | FLAG: quotes reference bundle strings as match patterns (17% of tokens overlap asar/dist/assets/index-jctDx1f9.js) |
| `tools/patch-bundle.js` | ORIGINAL | 33115 |  |  |  | FLAG: quotes reference bundle strings as match patterns (11% of tokens overlap asar/dist/assets/index-jctDx1f9.js) |
| `tools/voice-checked.json` | REFERENCE_MODIFIED | 46926 | `2c837562e61b` | `asar/dist/assets/index-jctDx1f9.js` | n/a | content-level: holds English translations of reference narration lines (keyed 1:1 to voice-lines.src.json) |
| `tools/voice-lines.en.json` | REFERENCE_MODIFIED | 25746 | `80e6a633edd2` | `asar/dist/assets/index-jctDx1f9.js` | n/a | content-level: holds English translations of reference narration lines (keyed 1:1 to voice-lines.src.json) |
| `tools/voice-lines.src.json` | REFERENCE_MODIFIED | 25799 | `bb15763bc993` | `asar/dist/assets/index-jctDx1f9.js` | 36 | 64% of this file found in asar/dist/assets/index-jctDx1f9.js (no same-name counterpart) |
| `tools/voice-meta.json` | REFERENCE_MODIFIED | 25278 | `0842139e4d26` | `asar/dist/assets/index-jctDx1f9.js` | 14 | 86% of this file found in asar/dist/assets/index-jctDx1f9.js (no same-name counterpart) |
| `tools/voice-recorded.json` | REFERENCE_MODIFIED | 12565 | `0332c9b1bc68` | `asar/dist/assets/index-jctDx1f9.js` | n/a | content-level: holds English translations of reference narration lines (keyed 1:1 to voice-lines.src.json) |
| `videos/README.md` | REFERENCE_MODIFIED | 3019 | `8e1f38fd0eb8` | `app/resources/videos/README.md` | <1 | identical except product-name tokens (rename only) |
| `videos/light-female-1.mp4` | REFERENCE_UNCHANGED | 1432310 | `7a752b5f7aff` | `installer/resources/videos/light-female-1.mp4` |  | byte-identical |
| `videos/light-female-1r.mp4` | REFERENCE_UNCHANGED | 1437592 | `0e7ca8e7306b` | `installer/resources/videos/light-female-1r.mp4` |  | byte-identical |
| `videos/light-female-bob-1.mp4` | REFERENCE_UNCHANGED | 1378064 | `63a067cf415d` | `installer/resources/videos/light-female-bob-1.mp4` |  | byte-identical |
| `videos/light-female-bob-1r.mp4` | REFERENCE_UNCHANGED | 1437639 | `18f9ce932b5d` | `installer/resources/videos/light-female-bob-1r.mp4` |  | byte-identical |
| `videos/light-female-silk-1.mp4` | REFERENCE_UNCHANGED | 1424875 | `279d9d0b2719` | `installer/resources/videos/light-female-silk-1.mp4` |  | byte-identical |
| `videos/light-female-silk-1r.mp4` | REFERENCE_UNCHANGED | 1411831 | `ea7825ba1025` | `installer/resources/videos/light-female-silk-1r.mp4` |  | byte-identical |
| `wake_word_bg.py` | REFERENCE_MODIFIED | 19055 | `1590a245085f` | `app/resources/wake_word_bg.py` | 77 | 23% of this file found in counterpart; 83% of counterpart retained |
| `dist/onboarding/voice/*.mp3` (149 files) | REFERENCE_MODIFIED | 7746048 | (per file, not listed) | `asar/dist/onboarding/voice/<same name>.mp3` | n/a | content-level: new TTS recording of a translated reference narration line; same file names as the reference; audio bytes differ |
| `dist/tour/voice/*.mp3` (57 files) | REFERENCE_MODIFIED | 3313320 | (per file, not listed) | `asar/dist/tour/voice/<same name>.mp3` | n/a | content-level: new TTS recording of a translated reference narration line; same file names as the reference; audio bytes differ |
