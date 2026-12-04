# Offline speech benchmark (roadmap 7.2) — Whisper base vs small

Status: **PARTIAL.** The full run (61 lines x 4 audio variants x 2 models, ~25 min) was
started and stopped for time. The numbers below come from a **21-line subset on clean
audio** (every third line of each category: bn01/04/07/10, en01/04/07/10, mx01/04/07/10,
nm01/04/07, nu01/04/07, cm01/04/07), run 2026-12-04 after the hex-token fix. Run the full
set (below) before treating the numbers as final.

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

## Subset results (21 lines, clean TTS audio — PARTIAL)

| model | language | clips | EN WER | BN CER | BN roman CER | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s | p90 s |
|---|---|---|---|---|---|---|---|---|---|---|---|
| base | auto | 21 | 1.5% | 126.3% | 69.4% | 82.4% | 61.2% | 81.0% | 0.49 | 1.40 | 1.95 |
| base | bn | 11 | - | 126.3% | 70.2% | 79.4% | 34.0% | - | 0.50 | 1.60 | 2.55 |
| base | en | 16 | 1.5% | - | - | 76.5% | 42.9% | - | 0.37 | 1.10 | 1.62 |
| small | auto | 21 | 0.0% | 100.0% | 83.9% | 70.6% | 45.6% | 95.2% | 1.55 | 4.45 | 7.19 |
| small | bn | 11 | - | 100.0% | 83.9% | 94.1% | 85.0% | - | 1.64 | 5.23 | 7.18 |
| small | en | 16 | 0.0% | - | - | 70.6% | 45.6% | - | 0.97 | 2.87 | 4.16 |

By category (Language = Auto): English 0% WER on both; commands 19.0% (base) vs 14.3%
(small) WER; names/terms 27.8% both; numbers 35.3% both (base roman CER 19% vs small 45%).
Model load: base ~3.5 s, small ~7.5 s. (Error rates can pass 100% when Whisper invents
words, e.g. base repeating "very" on bn01.) Speeds are slower than the pilot (RTF 0.49 vs
0.20 for base) because other work was running on the PC; the base/small ratio (~3x) holds.

What it shows:
- **English:** both near perfect (base 1 error: "8" for "eight"); base ~3x faster.
- **Bangla:** neither writes Bengali script (0%). Base writes Urdu/Latin, small writes
  Devanagari, Telugu, or loops of Tibetan "ༀ" (a hallucination). Roman CER 70% (base) vs
  84% (small): neither is usable.
- **Banglish:** best is base with Language = Bangla (34% roman CER). Small with Language =
  Bangla breaks down (85%, Tibetan loops). With Language = Auto/English small is a bit
  better than base (46% vs 43-61%) but 3x slower.
- **Language ID (auto):** small 95% vs base 81%.

### Recommendation (provisional, per language)

| language | pick | why |
|---|---|---|
| English | **Base** | same accuracy, ~3x faster, half the load time and memory |
| Banglish | **Base**, Language = Bangla or Auto | small is not better enough to pay 3x latency; small + forced Bangla fails |
| Bangla (Bengali script) | **Neither — keep the cloud ears** | no Bengali script from either; sounds only partly right |

Keep **Base as the default**; Small is not worth its latency on this data. Confirm on a
real voice (`--set mine`) — TTS audio may flatter or punish either model.

## The hex-token fix (done in the engine)

Whisper's tokens are byte pieces; one non-Latin letter (3 UTF-8 bytes) is often split across
two tokens. sherpa-onnx 1.13.8 turns each token into text alone, so `result.text` dropped
the split letters. Fixed in `jarvis_voice/whisper_tokens.py` (shared with the bench):
Whisper is loaded with a hex copy of its tokens file (cached in the temp folder, remade when
the source changes) and the tokens' bytes are joined before decoding. English is unchanged.

Effect on this subset: 16 of 96 results changed, all non-Latin output (small's Devanagari /
Telugu / Tibetan, one base Japanese line). Before the fix, e.g. "आजके आबहाँ" came out as
"के हा" and several lines came out empty. **Bangla scores did not change** (BN CER and the
old-decode BN CER are equal) because neither model wrote Bengali script on this audio; the
fix matters as soon as a model or voice does produce Bengali script.

## Caveats

- **TTS audio is not human speech.** Two clean synthetic voices, no accent, no room, no mic.
  The Mimic3 Bangla voice is low quality and may sound Hindi-like to Whisper. Treat results
  as a lower bound and a relative base-vs-small comparison only.
- Whisper decoding is not fully deterministic across runs (seen in probes).
- The subset is 21 lines on clean audio only: slow/fast/noise variants were not run.
- Roman CER uses a rough rule-based transliteration; it is approximate on purpose.

## How to run

```
# make the TTS audio (about 1.5 min)
voice-runtime/venv/Scripts/python.exe tools/voice-bench/make_audio.py
# full benchmark (about 25 min: small is the slow part)
voice-runtime/venv/Scripts/python.exe tools/voice-bench/run.py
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

Tests: `jarvis-voice/tests/test_voice_bench.py` (metrics, dataset schema, noise SNR, WAV
round trip, end-to-end runner on 2 lines with Whisper base; skipped when models are missing).
