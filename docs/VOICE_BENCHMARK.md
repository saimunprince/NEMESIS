# Offline speech benchmark (roadmap 7.2) — Whisper base vs small

Status: **PARTIAL.** The tooling is built and tested; the full run (61 lines x 4 audio
variants x 2 models) was stopped when the session ended. The numbers below come from a
**5-line pilot** (bn01, bn07, en01, mx01, nu02; clean + 15 dB noise). They are too few to
decide on; run the full set (below) before changing the default.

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

## Pilot results (5 lines, TTS audio — PARTIAL)

| model | language | clips | EN WER | BN CER | BN roman CER | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s |
|---|---|---|---|---|---|---|---|---|---|---|
| base | auto | 10 | 0.0% | 145.5% | 79.6% | 62.5% | 27.3% | 80% | 0.20 | 0.52 |
| base | bn | 6 | - | 145.5% | 80.6% | 87.5% | 36.4% | - | 0.23 | 0.64 |
| base | en | 6 | 0.0% | - | - | 62.5% | 27.3% | - | 0.18 | 0.51 |
| small | auto | 10 | 0.0% | 100.0% | 59.2% | 87.5% | 34.1% | 80% | 0.78 | 2.05 |
| small | bn | 6 | - | 100.0% | 68.4% | 100.0% | 100.0% | - | 0.76 | 2.06 |
| small | en | 6 | 0.0% | - | - | 87.5% | 34.1% | - | 0.58 | 1.61 |

(Error rates can pass 100% when Whisper invents extra words, e.g. base repeating "very".)

What the pilot shows:
- **English:** both perfect on clean TTS English; base is ~4x faster (0.5 s vs 2 s per line).
- **Bangla:** neither writes Bengali script (0% of letters). Base writes Urdu/Latin, small
  writes Devanagari — but the *sounds* are often right ("दा कोरे लाइता" for "দয়া করে লাইটটা").
  On roman CER small is better (59% vs 80%) but both are far from usable.
- **Banglish:** base did as well or better; small with Language = Bangla returned empty text.
- **Speed:** small is ~4x slower (RTF ~0.8 on this AMD 16-core PC at 4 threads).

Provisional recommendation (to confirm on the full set and on a real voice):
**English and Banglish: Base** (same or better accuracy, 4x faster). **Bangla: Small hears
more, but neither is usable offline for Bengali script** — keep the cloud ears for Bangla.

## Finding: the app loses Bengali letters (engine bug, not fixed here)

Whisper's tokens are byte pieces; one Bengali letter (3 UTF-8 bytes) is often split across
two tokens. sherpa-onnx 1.13.8 turns each token into text alone, so `result.text` drops the
split letters. The bench works around it (`benchlib.hex_tokens_file`: a tokens file whose
tokens read as hex, joined to bytes before decoding) and records the app's text too
(`BN CER app` column / `hyp_app`). The same fix can go into `offline_voice.py` (lead's call).

## Caveats

- **TTS audio is not human speech.** Two clean synthetic voices, no accent, no room, no mic.
  The Mimic3 Bangla voice is low quality and may sound Hindi-like to Whisper. Treat results
  as a lower bound and a relative base-vs-small comparison only.
- Whisper decoding is not fully deterministic across runs (seen in probes).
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
