# Voice benchmark: Bengali, Banglish and English (P1 voice)

Part A is the current harness and its status. Part B is the earlier Whisper base vs small
comparison on synthetic audio (7 Dec), kept as a record.

# Part A: harness (19 Dec 2026)

## Status (19 Dec 2026)

**No claim about Bengali (or Banglish) speech quality exists, offline or online.** No human
recording has been scored yet: the owner records them (section 3), and until those recordings
are scored with this harness nothing may be said about how well Jarvis hears or speaks Bengali.
Every number in this document so far comes from **synthetic audio** made by the offline TTS
voices. Synthetic numbers check that the harness works and compare engines on the same clips;
they are not quality numbers.

| ID | Item | Status |
|---|---|---|
| V1 | Repeatable harness: recording set format, scorer, one engine interface | **Implemented, tested on synthetic audio.** Not Verified: needs the owner's recordings |
| V2 | Human recording set (Bengali, Banglish, English; commands; noise; microphones; wake word) | **Pending: owner.** None exist. Format, prompts and the recording tool are ready |
| V3 | Comparison of the current offline ears with installed alternatives on that set | **Blocked on V2.** The harness runs every installed engine (Whisper base and small today) |
| V4 | Bengali TTS alternatives | **Evaluated on paper** (section 6). No download, no listening test |
| V5 | Hand checks: streaming speech, switching microphone, echo cancelling, interrupting, Bluetooth | **Pending: owner** (section 8) |

- Root cause: the plan (`REMEDIATION_PLAN.md`, P1 voice) found no repeatable test on human
  speech. The older bench (`run.py`, part B below) scores Whisper base vs small on TTS audio only,
  with no command labels, no wake word, no microphone or room labels, and one engine family.
- Files: `tools/voice-bench/bench.py` (harness), `manifest.py` (recording set format),
  `engines.py` (engine interface and adapters), `scoring.py` (scores and report),
  `intent.mjs` (the app's own quick-command matcher, for command accuracy), `wake.json`
  (wake-word lines), `recordings/` (git-ignored except `.gitignore` and
  `manifest.example.jsonl`), `results/.gitignore` (keeps the older `run.py --set mine` reports,
  `mine-*`, out of git), changes to `benchlib.py` (Bengali normalisation, command labels),
  `dataset.json` (81 lines, was 61: 20 quick-command lines and labels), `record.py` (labelled
  recordings). Tests: `jarvis-voice/tests/test_voice_bench.py`, `tests/node/voice-bench.test.js`.
- Effect on security and speed: none on the app. The harness is a developer tool: every engine
  it runs is local, it downloads nothing, it never opens the microphone (only `record.py` does,
  when the owner runs it), and recordings and their scores stay on the PC (git-ignored).

## 1. What the harness does

```
PY=voice-runtime/venv/Scripts/python.exe          # Linux: voice-runtime/venv/bin/python
$PY tools/voice-bench/bench.py engines            # which engines can run here, and why not
$PY tools/voice-bench/bench.py check              # check recordings/manifest.jsonl and every file
$PY tools/voice-bench/bench.py run                # score the owner's recordings (the real benchmark)
$PY tools/voice-bench/bench.py synth              # make the synthetic clips (offline TTS voices)
$PY tools/voice-bench/bench.py run --set synthetic   # harness check: SYNTHETIC, not a quality number
```

`run` options: `--engines a,b` (default: every available engine), `--settings auto,bn,en`,
`--what asr|wake|all`, `--only id,id`, `--engine-file adapter.py`, `--threads N`,
`--skip-bad` (score the good lines when some lines have problems), `--out DIR`. Each line is
decoded with the language settings that suit it, the app's Language switch: English lines with
Auto and English, Bangla lines with Auto and Bangla, Banglish lines with all three.

Output: `<set>-<time>.json/.md` and `<set>-latest.*`, in `recordings/results/` for human sets
(git-ignored: transcripts of the owner's voice stay local) and `results/` for the synthetic set.
The report starts with the machine, the commit and the clip count. A synthetic report starts
with a banner saying it is not a quality number; a set can never mix synthetic and human clips
(the manifest check refuses it).

### Engines (one interface)

| engine | what it is | runs by default |
|---|---|---|
| `app-offline-base` | the app's own offline ears: `jarvis_voice.offline_voice.transcribe` (the function the voice engine calls: Whisper base through sherpa-onnx, hex tokens, 28 s windows, non-speech filter). **The current offline pipeline** | yes |
| `app-offline-small` | the same with the ears set to Whisper small (the app's "small" choice) | yes |
| `whisper-<size>` | any `sherpa-onnx-whisper-<size>` folder in `voice-runtime/models/offline`, decoded directly; also reports the language Whisper detected (the app path does not) | sizes other than base and small; base and small only when named |
| `app-kws` | the app's offline wake word (`wake_word_bg.py`: GigaSpeech zipformer keyword spotter, the same keywords, boosts and thresholds) | yes |
| your adapter | a Python file passed with `--engine-file` that defines `ENGINES` (or `engines()`) as `AsrEngine` / `WakeEngine` objects (`load`, `transcribe` or `spot`, `available`) | when given |

Installed here on 19 Dec (`bench.py engines`): app-offline-base, app-offline-small,
whisper-base, whisper-small, app-kws, all ready. No other speech model is installed, and none
was downloaded (owner decision: nothing over 300 MB in this wave; the next Whisper sizes are
larger than small, which is 359 MB on disk here). A future local model (another Whisper size,
a Bengali fine-tune, a CTC model) is added by dropping its sherpa-onnx Whisper folder in place
or by writing a small adapter file; the clips and the scoring stay the same.

### Scores

| score | meaning |
|---|---|
| WER | word error rate on normalised text: NFC (one spelling of য়, ড়, ঢ়), Bengali digits to ASCII, the old khanda-ta spelling (ত + hasant + ZWNJ) to ৎ, zero-width joiners dropped, punctuation and the daari removed, lowercase |
| WER tolerant | WER after also folding Bengali spellings ASR writes either way (ি/ী, ু/ূ, ই/ঈ, উ/ঊ, ন/ণ, শ/ষ, chandrabindu dropped). Shown next to WER, never instead of it |
| CER, roman CER | character error rate (Bangla lines); script-blind CER after turning both sides into rough Latin letters (did it hear the right sounds, whatever script it wrote) |
| BN script | share of letters written in Bengali script on Bangla lines |
| Banglish BN words / EN words | mixed-language handling: of the Bengali-script words and of the English words of a Banglish line, the share that came through (both sides aligned in rough Latin letters; a word counts when its spelling is within a third of its length of the heard word: first value) |
| command acc | quick-command lines: share where the app's own matcher (`src/renderer/services/quickCommands.ts`, loaded as it is by `intent.mjs`) gives the heard text the labelled route |
| matcher on ref | the same matcher on the perfect transcript: the ceiling the speech engine cannot beat. A gap here is the matcher's, not the ears' |
| false command | brain lines (everything that is not a quick command) that the heard text turns into a quick command |
| keywords | share of labelled names and numbers found in the heard text (script-blind) |
| lang-ID | engines that report a language, setting Auto only: right for the line (Banglish: bn or en) |
| empty | transcripts with no text: silence, the non-speech filter, or a decode that failed inside the engine (sherpa-onnx prints the error and returns nothing) |
| RTF, mean / p50 / p90 s | decode time over audio time; seconds per clip. The speech engine's own time on the whole clip, not the voice turn's end-to-end delay (that belongs in `PERFORMANCE_BASELINE.md`) |
| wake hit rate | wake lines where a keyword fired |
| false wakes | not-wake lines where one fired, and false wakes per hour on background recordings |

Tables are pooled (all errors / all reference words) by engine and language setting, then by
condition, by microphone and by speaker (the last two when there is more than one), each with
the best setting per line language. A count under 20 clips is marked `*`: too few to say
anything (20 is a first value). The report lists the command misses and the wake-word misses.

## 2. Dataset format

### Prompts

- `tools/voice-bench/dataset.json`: 81 lines. Categories: bangla (12), english (10), banglish
  (12), names_terms (9), numbers (9), commands (9 + 20 quick-command lines `qc01`-`qc20`).
  Fields: `id`, `category`, `lang` (`bn` Bengali script only, `en`, `mixed` = both),
  `text` (the perfect transcript: Bangla words in Bengali script, English words in Latin
  letters), optional `command` (route label; omitted = `brain`), optional `keywords`.
- Route labels: `brain`, `quick:key/<volume_up|volume_down|mute|play_pause|next|previous>`,
  `quick:site/<id>`, `quick:app/<id>`, `quick:<kind>` (time, date, lock). The quick-command
  lines cover all three languages: 21 lines labelled quick (9 English, 7 Bangla, 5 Banglish),
  plus 3 near misses labelled brain ("Open YouTube and play the latest MKBHD video").
- `tools/voice-bench/wake.json`: 18 lines, 8 that should wake (English, Banglish, and
  "জার্ভিস, এখন কয়টা বাজে?") and 10 that must not (Travis, harvest, jars, jarring, nervous,
  ordinary Bangla and Banglish).

### Recordings (the owner's)

`tools/voice-bench/recordings/manifest.jsonl`, one JSON object per line (format in
`manifest.py`, example in `recordings/manifest.example.jsonl`):

```
{"file": "s01/laptop-fan/qc02.wav", "kind": "utterance", "item": "qc02",
 "speaker": "s01", "mic": "laptop", "condition": "fan", "distance": "arm",
 "recorded": "2026-12-20", "synthetic": false}
```

- `kind`: `utterance` (a dataset line, or own `text` + `lang` + optional `command`),
  `wake` (a wake.json line, or own `text` + `wake: true/false`), `background` (long ordinary
  sound with no wake word, for false wakes per hour; no text).
- `speaker` is a made-up label (`s01`), never a name. `mic` and `condition` are short
  lowercase labels the report groups by (laptop, usb-headset, bt-earbuds, phone; quiet, fan,
  tv, music, street, kitchen, crowd). `distance`: near, arm or room.
- Audio: 16-bit WAV, any rate (resampled to 16 kHz), mono or stereo (averaged).
- `bench.py check` names every problem by line: unknown item, missing file, bad label, a path
  outside the folder, the same file twice, synthetic and human mixed.

## 3. What the owner records (V2)

`record.py` (it opens the microphone; only the owner runs it) shows each line, records it and
writes the manifest line:

```
wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py --speaker s01 --mic laptop --condition quiet
wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py --speaker s01 --mic laptop --condition quiet --kind wake
wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py --speaker s01 --mic laptop --condition tv --kind background --minutes 30
```

A first set that gives every table at least 20 clips per group:

1. All 81 lines, laptop microphone, quiet room, talking as to Jarvis (not reading aloud).
2. The same with a second microphone (headset or Bluetooth earbuds).
3. The same in one noisy condition (fan, TV or street).
4. The 18 wake lines in each of those three.
5. At least 30 minutes of background (TV or conversation, no wake word) per condition that
   matters. With zero false wakes in 30 minutes the report can only say "none in 0.5 h", not a rate.
6. A second and third speaker (family, colleague) with their consent, for accent.

Recordings are personal data: they stay in `recordings/` (git-ignored), are never uploaded,
and only local engines read them.

## 4. Synthetic harness check (19 Dec 2026) — NOT a quality number

Purpose: show the harness runs end to end on the current pipeline. Audio: made by the offline
TTS voices (Piper lessac English, Mimic 3 Bengali; Banglish made piece by piece), 26 dataset
lines (`en01, en03, bn01, bn07, mx01, mx05, mx11, cm03, cm05, cm09, qc01-qc05, qc07, qc09,
qc10, qc12-qc15, qc18, qc19, nu01, nm02`) x 4 variants (clean, speed 0.9, speed 1.1, pink
noise 15 dB) = 104 speech clips, and the 18 wake lines x 2 (clean, pink noise 15 dB) = 36
wake clips. Engines: app-offline-base, whisper-base, app-kws. Machine: this PC (Windows 11 Pro,
AMD64 Family 25 Model 80, 16 logical CPUs, 15.4 GB RAM, about 1.1 GB free during the run
because other sessions were working), 4 decoder threads, commit edb84bb plus this change.
Command: `bench.py synth --only <ids>` then `bench.py run --set synthetic --engines
app-offline-base,whisper-base,app-kws`. Report: `tools/voice-bench/results/synthetic-20261219-135848.md`.
(Its header first said "Windows 10": `platform.release()` gives "10" on Windows 11. The header
was corrected by hand to Windows 11 build 26300, and `bench.py` now names Windows 11 from the
build number.)

What it showed about the harness (not about quality):

- Every score fills in. The app path and the direct Whisper path agree on the same clips (EN
  WER 7.1% for both, same command accuracy), which checks the adapters.
- Command scoring separates the ears from the matcher: on the perfect transcripts the app's
  matcher routes 93.8% of the 64 quick-command clips right (100% of the English ones); the
  miss is `cm09` "গানটা বন্ধ করো" (stop the song), which the matcher does not know (the -টা form
  of গান) — a real gap in `quickCommands.ts`, found by the labels, for its owner to decide.
  On the heard text, command accuracy is far lower (17.2% Auto, 30.6% English); with the
  synthetic Bengali voice, Whisper base wrote no Bengali script (BN script 0.0%), so no Bangla
  command was matched. No brain line became a false command (0 of 40).
- The wake word fired on 14 of 16 synthetic wake clips and on none of the 20 not-wake clips;
  the misses were a bare "Jarvis." (clean) and "জার্ভিস, এখন কয়টা বাজে?" (noise).
- A first run of the same command at 13:42 had 3 decodes fail inside sherpa-onnx with "bad
  allocation" while memory was short; they came back empty. That is why the report now has an
  `empty` column. The run at 13:53 reported above had none.

Synthetic numbers are kept in the report for comparing engines on identical clips only. They
must not be quoted as how well Jarvis hears Bengali, Banglish or English.

## 5. Speech-to-text alternatives (V3)

Installed and run through the harness: Whisper base and small (app path and direct). Not
installed, not downloaded in this wave (over 300 MB, or not checked): larger Whisper sizes,
Bengali fine-tuned models, and models named in `NEXT_LEVEL_PLAN.md` (for example the
Wav2Vec-BERT figure quoted there). Each can be added later through `--engine-file` or a
sherpa-onnx Whisper folder, and compared on the owner's set with the same scores.

## 6. Bengali text-to-speech alternatives, on paper (V4)

Nothing was downloaded or listened to. Licences and sizes are from the pages named, read on
19 Dec 2026, or from files on this PC; anything not on those pages is marked so.

| voice | licence | size | offline | notes |
|---|---|---|---|---|
| **Mimic 3 `bn/multi_low`** (current, `vits-mimic3-bn-multi_low`) | CC BY-SA 4.0 (repository and OpenSLR 37 data) plus a CMU notice for CMU Indic data (`LICENSING_AND_ATTRIBUTION.md`, R10) | 91 MB on disk here (`du`) | yes, sherpa-onnx | "low" quality tier by its own name; quality never measured on people |
| **Piper `bn_BD` "google", medium** (`rhasspy/piper-voices`) | model card says MIT; data OpenSLR 37 (CC BY-SA 4.0) and CMU Indic (CMU licence), so share-alike on the data still needs the legal answer of R10 | the `bn/` folder is 81.9 MB on the Hugging Face page | yes (Piper) | 16 speakers, 22,050 Hz, fine-tuned from an English base voice; the card says it needs Piper 1.5 or later. **Not checked:** whether sherpa-onnx 1.13.8 loads it. The likeliest drop-in candidate: same data as today, a higher tier, under 300 MB |
| **Meta MMS-TTS `ben`** (`facebook/mms-tts-ben`) | **CC BY-NC 4.0: non-commercial** | 36.3M parameters (page); file size not stated | yes (VITS) | Non-commercial: fine for a private test, rules out a paid build |
| **AI4Bharat Indic Parler-TTS** | Apache 2.0 | 0.9B parameters (page): far over the 300 MB limit | yes in principle | Lists Bengali; too heavy for this wave and for ordinary PCs on CPU (not measured) |
| espeak-ng Bengali | GPL-3.0-or-later | already inside the voices' `espeak-ng-data` | yes | Formant voice; the GPL question is R4 in `LICENSING_AND_ATTRIBUTION.md` |
| Windows voices | Windows | — | yes | This PC has only English voices installed (David, Mark, Zira; registry read 19 Dec) |
| Kokoro | Apache-2.0 | — | yes | No Bengali voice (`NEXT_LEVEL_PLAN.md`) |
| Cloud (Gemini TTS, today's cloud path) | service terms | — | **no** | Not an offline option; out of scope here |

Next step (owner's choice, not done): download the Piper `bn_BD` medium voice (under 300 MB),
check it loads in sherpa-onnx, and have Bengali speakers rate it against the current voice on
the same sentences. A listening test is the only quality measure for a voice; this harness
does not score TTS.

## 7. Tests (19 Dec 2026, this PC)

- `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_voice_bench.py"`:
  39 tests, OK (about 85 s; includes the older runner test and an end-to-end case on two
  generated clips through the app's ears and wake word, skipped when the models are missing).
  New cases: Bengali normalisation (zero-width joiners, khanda ta, য় spellings, tolerant WER),
  command labels and their validation, wake set validation, mixed-language words through,
  keywords, the manifest (example file, every problem named, synthetic and human never mixed,
  record.py lines, generated sets marked synthetic), engine discovery, default choice and
  adapter files, the harness with fake engines (settings per language, routes, ceiling, false
  commands, lang-ID only on Auto, report banner), wake rates and false wakes per hour, the
  real matcher bridge.
- `voice-runtime/venv/Scripts/python.exe -m unittest discover -s jarvis-voice/tests -t jarvis-voice -p "test_voice_bench_resume.py"`: 5 tests, OK.
- `node --test tests/node/voice-bench.test.js`: 4 tests, pass (the matcher bridge on English,
  Banglish and Bangla lines; every `qc` label agrees with the matcher on its perfect transcript).
- `node tools/check-ipc.js`: owed 0 · unreachable 0 (no IPC change).

## 8. Hand checks and limits

Hand checks (owner, real hardware): streaming speech, switching microphone mid-session, echo
cancelling with speakers on, interrupting Jarvis while it speaks, Bluetooth headset (input and
output). None is covered by this harness, which scores whole recorded clips offline.

Limits:
- The scores are only as good as the recordings: a few lines from one speaker say little.
  Groups under 20 clips are marked.
- Roman CER and the word matching use a rough transliteration on purpose; numbers said as
  words ("ten", "পঁচিশ") do not match digits.
- Delay is the decode time of a whole clip; the live pipeline's VAD wait and streaming are not
  in it.
- Cloud ears are not run: sending the owner's recordings to a cloud service needs his approval
  (upload rule), and the cloud path is not part of the offline question.
- The wake check uses the app's offline spotter only; the online wake path (Google) is not run.
- `intent.mjs` needs Node 22.18+ / 23.6+ (type stripping); CI uses Node 24. Without Node the
  report says command accuracy was not scored.

---

# Part B: earlier synthetic comparison — Whisper base vs small (roadmap 7.2, 7 Dec 2026)

**Synthetic audio only (offline TTS voices).** Kept as the record of how the default ears were
chosen. These numbers are not a quality claim: see the status at the top.

Run of 2026-12-07: all 61 lines (the dataset before the quick-command lines were added) x 4
audio variants (clean, speed 0.9, speed 1.1, 15 dB noise) x Whisper base and small, with
Language = auto, forced bn and forced en: 1112 decodes, ~19 min of decoding. Raw results:
`tools/voice-bench/results/tts-20261207-181141.json/.md` (also `tts-latest.*`). The older
21-line clean subset (2026-12-04) is kept as `tts-20261204-153224.*`.

## What it measured

- Dataset: `tools/voice-bench/dataset.json`, 61 short lines: Bangla (Bengali script),
  English, Banglish code-mixed, names/technical terms, numbers/dates/times, Jarvis commands.
- Audio (`make_audio.py`): offline TTS (Piper lessac for English, Mimic3 bn speaker 0 for
  Bengali script; Banglish made piece by piece and joined), 16 kHz mono, variants
  `clean`, `slow` (speed 0.9), `fast` (1.1), `noise` (seeded pink noise at 15 dB SNR).
  WAVs live in `tools/voice-bench/audio/` (git-ignored), regenerated on demand.
- Runner (`run.py`): Whisper base and small (int8, sherpa-onnx, 4 threads like the app),
  Language = auto, forced bn (Bangla + Banglish lines), forced en (English + Banglish lines).
  Scores: WER (English, Banglish), CER (Bangla), **roman CER** (both sides turned into rough
  Latin letters: did it hear the right sounds, whatever script it wrote), language-ID
  accuracy (auto), real-time factor, per-clip latency. Output: `tools/voice-bench/results/<set>-latest.md/.json`.

## Full results (61 lines x 4 variants, TTS audio: synthetic)

Lower is better for error rates. EN WER counts only the English-only lines (lang `en`, 4
categories); BN = Bangla-script lines; Banglish = code-mixed lines. RTF = decode time / audio
time (4 threads; other agents' work was running on the PC, so absolute speed is pessimistic).

### Overall, by model and language setting

| model | language | clips | EN WER | BN CER | BN roman CER | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s | p90 s |
|---|---|---|---|---|---|---|---|---|---|---|---|
| base | auto | 244 | 6.5% | 107.4% | 49.6% | 80.1% | 51.3% | 73.8% | 0.138 | 0.39 | 0.54 |
| base | bn | 136 | - | 107.5% | 46.6% | 76.3% | 42.2% | - | 0.152 | 0.47 | 0.61 |
| base | en | 176 | 6.5% | - | - | 76.9% | 48.0% | - | 0.131 | 0.38 | 0.50 |
| small | auto | 244 | 4.4% | 100.4% | 79.8% | 73.7% | 47.5% | 93.4% | 0.572 | 1.62 | 2.46 |
| small | bn | 136 | - | 100.1% | 82.1% | 103.0% | 86.6% | - | 0.699 | 2.16 | 2.93 |
| small | en | 176 | 4.4% | - | - | 72.0% | 47.7% | - | 0.405 | 1.18 | 1.61 |

BN script (share of Bengali letters in the output for Bangla lines) was **0.0%** for every
model and setting. Model load: base ~1 s, small ~2.7 s.

### Effect of speed and noise (best setting per language)

English: Language = English. Bangla and Banglish: Language = Bangla.

| variant | base EN WER | base BN roman CER | base Banglish roman CER | small EN WER | small BN roman CER | small Banglish roman CER |
|---|---|---|---|---|---|---|
| clean | 5.1% | 57.2% | 50.0% | 2.8% | 86.6% | 84.8% |
| slow (0.9) | 6.8% | 32.7% | 40.7% | 5.1% | 71.8% | 86.8% |
| fast (1.1) | 7.4% | 47.5% | 40.2% | 5.7% | 88.9% | 88.2% |
| noise 15 dB | 6.8% | 49.0% | 37.7% | 4.0% | 81.2% | 86.8% |

Language = Auto, by variant:

| variant | base EN WER | base BN roman CER | base Banglish roman CER | base lang-ID | small EN WER | small BN roman CER | small Banglish roman CER | small lang-ID |
|---|---|---|---|---|---|---|---|---|
| clean | 5.1% | 62.6% | 54.2% | 73.8% | 2.8% | 86.9% | 47.1% | 91.8% |
| slow (0.9) | 6.8% | 35.4% | 51.0% | 72.1% | 5.1% | 69.3% | 44.6% | 96.7% |
| fast (1.1) | 7.4% | 51.7% | 50.7% | 72.1% | 5.7% | 83.7% | 48.0% | 90.2% |
| noise 15 dB | 6.8% | 48.8% | 49.3% | 77.0% | 4.0% | 79.5% | 50.5% | 95.1% |

- **Speed and noise barely matter for English:** +1-2 points WER for either model; speed 1.1
  is the worst case (base 7.4%, small 5.7%). 15 dB pink noise costs about as much as speed 0.9.
- **Bangla/Banglish numbers move a lot between variants** (e.g. base BN roman CER 57% clean
  vs 33% slow), but they move in no steady direction and stay in the "unusable" range: on
  output this poor the variation is mostly which hallucination Whisper lands on, not a real
  effect of speed or noise.
- Speed (RTF) does not change with the variant.

### By category (Language = Auto, clean audio)

| category | base WER | base roman CER | small WER | small roman CER |
|---|---|---|---|---|
| bangla | 126.2% | 66.2% | 100.0% | 84.8% |
| english | 0.0% | 0.0% | 0.0% | 0.0% |
| banglish | 85.1% | 65.4% | 73.1% | 49.3% |
| names_terms | 28.8% | 13.4% | 28.8% | 17.6% |
| numbers | 41.8% | 20.2% | 36.4% | 37.9% |
| commands | 23.9% | 14.9% | 23.9% | 17.4% |

(Categories mix English and Banglish lines, so their WER includes the Banglish lines.) Error
rates can pass 100% when Whisper invents words (e.g. base repeating "very" on bn01).

### Base vs Small, per language

- **English:** both are good. Small is a little more accurate (EN WER 4.4% vs 6.5% overall,
  2.8% vs 5.1% clean); the gap is names, numbers and command phrasing (pure English
  sentences are 0% for both). Base is **~4x faster** (RTF 0.13 vs 0.57; p90 latency 0.5 s vs
  2.5 s per clip) and loads in a third of the time.
- **Bangla (Bengali script):** neither writes a single Bengali letter (0% BN script). Base
  writes Latin/Urdu/Greek-like guesses, small writes Devanagari, Armenian, Telugu or loops.
  Roman CER: base ~47-50%, small ~80%. **Neither is usable.**
- **Banglish:** base with Language = Bangla is best (42% roman CER, 38-41% on non-clean
  variants). Small with Language = Bangla breaks down (87%). Small with Auto/English (~48%)
  is no better than base and 4x slower. All Banglish results are poor: English words come
  through, Bangla words mostly do not.
- **Language ID (auto):** small 93% vs base 74%.

### Recommendation (per language, from synthetic audio only)

| language | pick | why |
|---|---|---|
| English | **Base** | 2 points more WER than small, but ~4x faster (0.4 s vs 1.6 s mean per line) and lighter; Small only if accuracy on names/numbers matters more than latency |
| Banglish | **Base**, Language = Bangla | best roman CER of all settings; never Small + forced Bangla |
| Bangla (Bengali script) | **Neither: keep the cloud ears** | on synthetic audio, no Bengali script from either model; sounds only partly right. Not a quality claim about human speech |

Keep **Base as the default**. Confirm on real voices with the harness of part A (`bench.py run`,
or `bench.py run --set mine` for the older single-folder recordings): TTS audio may flatter or
punish either model.

## The hex-token fix (done in the engine)

Whisper's tokens are byte pieces; one non-Latin letter (3 UTF-8 bytes) is often split across
two tokens. sherpa-onnx 1.13.8 turns each token into text alone, so `result.text` dropped
the split letters. Fixed in `jarvis_voice/whisper_tokens.py` (shared with the bench):
Whisper is loaded with a hex copy of its tokens file (cached in the temp folder, remade when
the source changes) and the tokens' bytes are joined before decoding. English is unchanged.

Effect on the 21-line subset (2026-12-04): 16 of 96 results changed, all non-Latin output (small's Devanagari /
Telugu / Tibetan, one base Japanese line). Before the fix, e.g. "आजके आबहाँ" came out as
"के हा" and several lines came out empty. **Bangla scores did not change** (BN CER and the
old-decode BN CER are equal) because neither model wrote Bengali script on this audio; the
fix matters as soon as a model or voice does produce Bengali script.

## Caveats

- **TTS audio is not human speech.** Two clean synthetic voices, no accent, no room, no mic.
  The Mimic3 Bangla voice is low quality and may sound Hindi-like to Whisper. Treat results
  as a lower bound and a relative base-vs-small comparison only.
- Whisper decoding is not fully deterministic across runs (seen in probes).
- Speed and noise variants are made from the same TTS clips (time-stretch, synthetic pink
  noise), not real fast speech or a real noisy room.
- Roman CER uses a rough rule-based transliteration; it is approximate on purpose.

## How to run

```
# make the TTS audio (about 1.5 min)
voice-runtime/venv/Scripts/python.exe tools/voice-bench/make_audio.py
# full benchmark (about 20-40 min depending on load: small is the slow part)
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py
# stopped part way? every clip is already saved in results/<set>-partial.jsonl:
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --resume       # carry on, skips done clips
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --report-only  # just build the tables from it
# quicker: fewer variants or lines
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --variants clean,noise --only bn01,en01,mx01
```

### Record your own voice set

```
wake-runtime/venv/Scripts/python.exe tools/voice-bench/record.py      # PyAudio lives there
voice-runtime/venv/Scripts/python.exe tools/voice-bench/bench.py run --set mine
```

`bench.py run --set mine` writes its report to `tools/voice-bench/recordings/results/`
(git-ignored). The older `run.py --set mine` still works and writes `mine-*` files to
`tools/voice-bench/results/`; `results/.gitignore` keeps those out of git too, because they
hold transcripts of the owner's voice.

Each line is shown; press Enter, say it as you would to Jarvis, press Enter to stop
(`s` skip, `r` redo last, `q` quit; already recorded lines are skipped, `--redo` to redo).
Files go to `tools/voice-bench/audio/mine/clean/<id>.wav`. This is the result to trust.

With `run.py`, results are appended to `tools/voice-bench/results/<set>-partial.jsonl` one clip at a time
(started fresh unless `--resume`); the tables are built from it at the end. One Whisper model
is in memory at a time.

Tests: `jarvis-voice/tests/test_voice_bench_resume.py` (incremental .jsonl, resume, torn last
line, report-only; fake Whisper) and `jarvis-voice/tests/test_voice_bench.py` (metrics, dataset schema, noise SNR, WAV
round trip, end-to-end runner on 2 lines with Whisper base; skipped when models are missing).
