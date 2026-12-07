# Offline speech benchmark (roadmap 7.2) — Whisper base vs small

Status: **FULL RUN DONE** (2026-12-07): all 61 lines x 4 audio variants (clean, speed 0.9,
speed 1.1, 15 dB noise) x Whisper base and small, with Language = auto, forced bn and forced en:
1112 decodes, ~19 min of decoding. Raw results: `tools/voice-bench/results/tts-20261207-181141.json/.md`
(also `tts-latest.*`). The older 21-line clean subset (2026-12-04) is kept as `tts-20261204-153224.*`.

## What it measures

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

## Full results (61 lines x 4 variants, TTS audio)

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

### Recommendation (per language)

| language | pick | why |
|---|---|---|
| English | **Base** | 2 points more WER than small, but ~4x faster (0.4 s vs 1.6 s mean per line) and lighter; Small only if accuracy on names/numbers matters more than latency |
| Banglish | **Base**, Language = Bangla | best roman CER of all settings; never Small + forced Bangla |
| Bangla (Bengali script) | **Neither: keep the cloud ears** | no Bengali script from either model; sounds only partly right |

Keep **Base as the default**. Confirm on a real voice (`--set mine`): TTS audio may flatter
or punish either model.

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
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py --set mine
```

Each line is shown; press Enter, say it as you would to Jarvis, press Enter to stop
(`s` skip, `r` redo last, `q` quit; already recorded lines are skipped, `--redo` to redo).
Files go to `tools/voice-bench/audio/mine/clean/<id>.wav`. This is the result to trust.

Results are appended to `tools/voice-bench/results/<set>-partial.jsonl` one clip at a time
(started fresh unless `--resume`); the tables are built from it at the end. One Whisper model
is in memory at a time.

Tests: `jarvis-voice/tests/test_voice_bench_resume.py` (incremental .jsonl, resume, torn last
line, report-only; fake Whisper) and `jarvis-voice/tests/test_voice_bench.py` (metrics, dataset schema, noise SNR, WAV
round trip, end-to-end runner on 2 lines with Whisper base; skipped when models are missing).
