# Voice benchmark: set `synthetic`

> **SYNTHETIC AUDIO. Not a quality number.** These clips were made by the offline TTS voices (no human, no accent, no room, no microphone). They check that the harness runs end to end; they say nothing about how well Jarvis hears a person. No Bengali quality claim may be made from them.

2026-12-19T13:53:38 · Windows 11 (build 26300; corrected by hand on 2026-12-19, the run printed Windows 10 from platform.release()) · AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD · 16 logical CPUs · Python 3.11.16 · commit edb84bb · 140 clips

Rates are pooled (all errors / all reference words or characters). Lower is better for error rates; higher for command accuracy, words through, keywords, lang-ID and hit rate. A count marked * is under 20 clips: too few to say anything.

- synthetic audio: harness check only, never a quality number

## Speech to text, by engine and language setting

| engine | setting | clips | empty | EN WER | BN WER | BN WER tolerant | BN CER | BN roman CER | BN script | Banglish WER | Banglish roman CER | Banglish BN words | Banglish EN words | command acc (n) | matcher on ref | false command (n) | keywords | lang-ID | RTF | mean s | p50 s | p90 s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| app-offline-base | auto | 104 | 0 | 7.1% | 125.0% | 125.0% | 109.4% | 61.3% | 0.0% | 76.1% | 42.0% | 3.8% | 85.0% | 17.2% (64) | 93.8% | 0.0% (40) | 100.0% | - | 0.276 | 0.59 | 0.55 | 0.85 |
| app-offline-base | bn | 64 | 0 | - | 117.2% | 117.2% | 107.5% | 52.7% | 0.0% | 71.7% | 30.2% | 11.5% | 85.0% | 0.0% (44) | 90.9% | 0.0% (20) | - | - | 0.259 | 0.57 | 0.57 | 0.81 |
| app-offline-base | en | 64 | 0 | 7.1% | - | - | - | - | - | 65.2% | 34.1% | 5.8% | 95.0% | 30.6% (36) | 100.0% | 0.0% (28) | 100.0% | - | 0.227 | 0.51 | 0.51 | 0.76 |
| whisper-base | auto | 104 | 0 | 7.1% | 121.9% | 121.9% | 111.3% | 60.6% | 0.0% | 75.0% | 41.8% | 5.8% | 85.0% | 17.2% (64) | 93.8% | 0.0% (40) | 100.0% | 71.2% | 0.310 | 0.66 | 0.63 | 0.94 |
| whisper-base | bn | 64 | 0 | - | 117.2% | 117.2% | 109.6% | 52.7% | 0.0% | 68.5% | 27.6% | 17.3% | 87.5% | 0.0% (44) | 90.9% | 0.0% (20) | - | - | 0.334 | 0.73 | 0.70 | 1.14 |
| whisper-base | en | 64 | 0 | 7.1% | - | - | - | - | - | 66.3% | 36.9% | 1.9% | 92.5% | 30.6% (36) | 100.0% | 0.0% (28) | 100.0% | - | 0.224 | 0.50 | 0.47 | 0.71 |

## By condition (noise, room): best language setting per line language

English lines with setting en, Bangla and Banglish lines with setting bn (falls back to auto when that setting was not run).

| engine | condition | clips | EN WER | BN roman CER | Banglish roman CER | command acc | false command | RTF |
|---|---|---|---|---|---|---|---|---|
| app-offline-base | quiet | 26 | 6.1% | 62.8% | 29.3% | 12.5% | 0.0% | 0.263 |
| app-offline-base | rate-0_9 | 26 | 8.2% | 46.6% | 27.6% | 18.8% | 0.0% | 0.248 |
| app-offline-base | rate-1_1 | 26 | 8.2% | 49.3% | 28.4% | 18.8% | 0.0% | 0.262 |
| app-offline-base | pink-15db | 26 | 6.1% | 52.0% | 35.3% | 18.8% | 0.0% | 0.253 |
| whisper-base | quiet | 26 | 6.1% | 60.8% | 26.7% | 12.5% | 0.0% | 0.295 |
| whisper-base | rate-0_9 | 26 | 8.2% | 41.9% | 27.6% | 18.8% | 0.0% | 0.295 |
| whisper-base | rate-1_1 | 26 | 8.2% | 55.4% | 22.4% | 18.8% | 0.0% | 0.326 |
| whisper-base | pink-15db | 26 | 6.1% | 52.7% | 33.6% | 18.8% | 0.0% | 0.292 |

## Model load time (s)

| engine/setting | seconds |
|---|---|
| app-offline-base/auto | 2.06 |
| app-offline-base/bn | 1.9 |
| app-offline-base/en | 2.62 |
| whisper-base/auto | 1.22 |
| whisper-base/bn | 3.46 |
| whisper-base/en | 2.51 |

## Command misses (first 30)

| engine | setting | clip | label | matcher on ref | matcher on heard | heard |
|---|---|---|---|---|---|---|
| app-offline-base | auto | tts/clean/mx11.wav | quick:key/volume_down | quick:key/volume_down | brain | Je suis venu à tout comme là |
| app-offline-base | auto | tts/slow/mx11.wav | quick:key/volume_down | quick:key/volume_down | brain | Jervis, volume, ac-c-coma. |
| app-offline-base | auto | tts/fast/mx11.wav | quick:key/volume_down | quick:key/volume_down | brain | Jarvis Volume Actu Kama |
| app-offline-base | auto | tts/noise/mx11.wav | quick:key/volume_down | quick:key/volume_down | brain | Service, volume, at 2,000 |
| app-offline-base | auto | tts/clean/cm05.wav | quick:key/play_pause | quick:key/play_pause | brain | Top the music. |
| app-offline-base | auto | tts/slow/cm05.wav | quick:key/play_pause | quick:key/play_pause | brain | Top the music. |
| app-offline-base | auto | tts/fast/cm05.wav | quick:key/play_pause | quick:key/play_pause | brain | Top the music. |
| app-offline-base | auto | tts/clean/cm09.wav | quick:key/play_pause | brain | brain | نامت بندھو که |
| app-offline-base | auto | tts/slow/cm09.wav | quick:key/play_pause | brain | brain | Nanta Bandhuko |
| app-offline-base | auto | tts/fast/cm09.wav | quick:key/play_pause | brain | brain | なんたもんとこ |
| app-offline-base | auto | tts/noise/cm09.wav | quick:key/play_pause | brain | brain | Nam ta bondho ka |
| app-offline-base | auto | tts/clean/qc01.wav | quick:key/volume_up | quick:key/volume_up | brain | Follow up |
| app-offline-base | auto | tts/slow/qc01.wav | quick:key/volume_up | quick:key/volume_up | brain | Follow up |
| app-offline-base | auto | tts/noise/qc01.wav | quick:key/volume_up | quick:key/volume_up | brain | Follow him up |
| app-offline-base | auto | tts/clean/qc02.wav | quick:key/volume_up | quick:key/volume_up | brain | Bolly Huber |
| app-offline-base | auto | tts/slow/qc02.wav | quick:key/volume_up | quick:key/volume_up | brain | Bolíum Bá |
| app-offline-base | auto | tts/fast/qc02.wav | quick:key/volume_up | quick:key/volume_up | brain | Vou lhe mover. |
| app-offline-base | auto | tts/noise/qc02.wav | quick:key/volume_up | quick:key/volume_up | brain | Bolly Uba |
| app-offline-base | auto | tts/clean/qc03.wav | quick:key/volume_down | quick:key/volume_down | brain | sound |
| app-offline-base | auto | tts/slow/qc03.wav | quick:key/volume_down | quick:key/volume_down | brain | Sound, tá com a mão. |
| app-offline-base | auto | tts/fast/qc03.wav | quick:key/volume_down | quick:key/volume_down | brain | Sound, Taco-mo |
| app-offline-base | auto | tts/noise/qc03.wav | quick:key/volume_down | quick:key/volume_down | brain | สอง ตาก่อนมา |
| app-offline-base | auto | tts/clean/qc04.wav | quick:key/mute | quick:key/mute | brain | Nute |
| app-offline-base | auto | tts/fast/qc04.wav | quick:key/mute | quick:key/mute | brain | Newt |
| app-offline-base | auto | tts/noise/qc04.wav | quick:key/mute | quick:key/mute | brain | Nude |
| app-offline-base | auto | tts/clean/qc05.wav | quick:key/mute | quick:key/mute | brain | نل்டு கார |
| app-offline-base | auto | tts/slow/qc05.wav | quick:key/mute | quick:key/mute | brain | ヌーとカロ |
| app-offline-base | auto | tts/fast/qc05.wav | quick:key/mute | quick:key/mute | brain | Ні у такор. |
| app-offline-base | auto | tts/noise/qc05.wav | quick:key/mute | quick:key/mute | brain | ملتکا |
| app-offline-base | auto | tts/clean/qc07.wav | quick:key/next | quick:key/next | brain | 4 |

## Wake word

| engine | condition | wake lines | hit rate | not-wake lines | false wakes | background h | false wakes / h | RTF |
|---|---|---|---|---|---|---|---|---|
| app-kws | all | 16* | 87.5% | 20 | 0 | - | - | 0.089 |
| app-kws | quiet | 8* | 87.5% | 10* | 0 | - | - | 0.088 |
| app-kws | pink-15db | 8* | 87.5% | 10* | 0 | - | - | 0.090 |

| engine | clip | expected | fired | text |
|---|---|---|---|---|
| app-kws | tts-wake/clean/wk05.wav | wake | nothing | Jarvis. |
| app-kws | tts-wake/noise/wk08.wav | wake | nothing | জার্ভিস, এখন কয়টা বাজে? |
