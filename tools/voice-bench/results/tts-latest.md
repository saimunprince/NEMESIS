# Offline speech benchmark — set `tts`

2026-12-04T15:32:23 · Windows AMD64 AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD · 4 threads · variants: clean

Lower is better for error rates. Rates are pooled (all errors / all reference words or characters).
roman CER = both sides turned into rough Latin letters first (script-blind: did it hear the right sounds).
bn script = share of letters Whisper wrote in Bengali script on Bangla lines.
BN CER app = BN CER on the text the app gets today (sherpa-onnx drops letters split over two tokens).

## Overall, by model and language setting

| model | language | clips | EN WER | BN CER | BN CER app | BN roman CER | BN script | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s | p90 s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| base | auto | 21 | 1.5% | 126.3% | 126.3% | 69.4% | 0.0% | 82.4% | 61.2% | 81.0% | 0.486 | 1.40 | 1.95 |
| base | bn | 11 | - | 126.3% | 126.3% | 70.2% | 0.0% | 79.4% | 34.0% | - | 0.501 | 1.60 | 2.55 |
| base | en | 16 | 1.5% | - | - | - | - | 76.5% | 42.9% | - | 0.371 | 1.10 | 1.62 |
| small | auto | 21 | 0.0% | 100.0% | 100.0% | 83.9% | 0.0% | 70.6% | 45.6% | 95.2% | 1.546 | 4.45 | 7.19 |
| small | bn | 11 | - | 100.0% | 100.0% | 83.9% | 0.0% | 94.1% | 85.0% | - | 1.640 | 5.23 | 7.18 |
| small | en | 16 | 0.0% | - | - | - | - | 70.6% | 45.6% | - | 0.967 | 2.87 | 4.16 |

## Best setting per language, by audio variant

English: WER with Language=English. Bangla: roman CER with Language=Bangla. Banglish: roman CER with Language=Bangla.

| variant | base EN WER | base BN roman CER | base Banglish roman CER | small EN WER | small BN roman CER | small Banglish roman CER |
|---|---|---|---|---|---|---|
| clean | 1.5% | 70.2% | 34.0% | 0.0% | 83.9% | 85.0% |

## By category (Language = Auto, clean audio)

| category | base WER | base roman CER | small WER | small roman CER |
|---|---|---|---|---|
| bangla | 176.2% | 77.1% | 100.0% | 79.2% |
| english | 0.0% | 0.0% | 0.0% | 0.0% |
| banglish | 90.9% | 82.6% | 72.7% | 48.9% |
| names_terms | 27.8% | 12.8% | 27.8% | 18.6% |
| numbers | 35.3% | 19.4% | 35.3% | 45.2% |
| commands | 19.0% | 9.0% | 14.3% | 7.7% |

## Model load time (s)

| model/language | seconds |
|---|---|
| base/auto | 3.79 |
| base/bn | 3.66 |
| base/en | 3.29 |
| small/auto | 7.26 |
| small/bn | 7.65 |
| small/en | 7.83 |

## Sample transcripts (clean audio)

| id | reference | base (auto) | small (auto) |
|---|---|---|---|
| bn01 | আজকে আবহাওয়া কেমন থাকবে? | Today we will make a very very very very very very very very very `bn` | आजके आबहाँ `hi` |
| bn07 | দয়া করে লাইটটা বন্ধ করে দাও। | d'o a core l'aica bondo core d'o `la` | दा कोरे लाइता � `bn` |
| en01 | What is the weather like today? | What is the weather like today? `en` | What is the weather like today? `en` |
| en07 | What should I cook for dinner tonight? | What should I cook for dinner tonight? `en` | What should I cook for dinner tonight? `en` |
| mx01 | Jarvis, আজকে weather কেমন? | Jarvis, Agki, Weather, Gem `en` | Jarvis, Ajki, Wither, Temm, `en` |
| mx07 | Laptop টা একটু slow চলছে। | ラプトップ タイヤック スロー 超チェ `ja` | Laptop, Diac, Slow, Dolce `en` |
| nm01 | Open Visual Studio Code. | Open Visual Studio Code. `en` | Open Visual Studio Code `en` |
| nm07 | Fatema কে Gmail এ একটা reply পাঠাও। | Fatemoth, Gmail, reply, fatau `en` | Theta, Gmail, Reply, Butthole. `en` |
| nu01 | Set a timer for 10 minutes. | Set a timer for 10 minutes. `en` | Set a timer for 10 minutes. `en` |
| nu07 | সাড়ে সাতটায় আমাকে মনে করিয়ে দিও। | شاہے شاہتا ہے اما کے مونے `bn` | ༀༀༀༀༀ `bn` |
| cm01 | Remind me to call my mother at eight. | Remind me to call my mother at 8. `en` | Remind me to call my mother at eight. `en` |
| cm07 | Spotify তে আমার playlist চালাও। | Spotify. Dehama. Playlist. Jalao. `en` | Spotify, Dama, Playlist, Jalow `en` |
