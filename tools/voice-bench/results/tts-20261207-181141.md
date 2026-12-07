# Offline speech benchmark — set `tts`

2026-12-07T18:11:40 · Windows AMD64 AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD · 4 threads · variants: clean, slow, fast, noise

Lower is better for error rates. Rates are pooled (all errors / all reference words or characters).
roman CER = both sides turned into rough Latin letters first (script-blind: did it hear the right sounds).
bn script = share of letters Whisper wrote in Bengali script on Bangla lines.
BN CER app = BN CER on the text the app gets today (sherpa-onnx drops letters split over two tokens).

## Overall, by model and language setting

| model | language | clips | EN WER | BN CER | BN CER app | BN roman CER | BN script | Banglish WER | Banglish roman CER | lang-ID | RTF | latency mean s | p90 s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| base | auto | 244 | 6.5% | 107.4% | 107.4% | 49.6% | 0.0% | 80.1% | 51.3% | 73.8% | 0.138 | 0.39 | 0.54 |
| base | bn | 136 | - | 107.5% | 107.5% | 46.6% | 0.0% | 76.3% | 42.2% | - | 0.152 | 0.47 | 0.61 |
| base | en | 176 | 6.5% | - | - | - | - | 76.9% | 48.0% | - | 0.131 | 0.38 | 0.50 |
| small | auto | 244 | 4.4% | 100.4% | 100.4% | 79.8% | 0.0% | 73.7% | 47.5% | 93.4% | 0.572 | 1.62 | 2.46 |
| small | bn | 136 | - | 100.1% | 100.1% | 82.1% | 0.0% | 103.0% | 86.6% | - | 0.699 | 2.16 | 2.93 |
| small | en | 176 | 4.4% | - | - | - | - | 72.0% | 47.7% | - | 0.405 | 1.18 | 1.61 |

## Best setting per language, by audio variant

English: WER with Language=English. Bangla: roman CER with Language=Bangla. Banglish: roman CER with Language=Bangla.

| variant | base EN WER | base BN roman CER | base Banglish roman CER | small EN WER | small BN roman CER | small Banglish roman CER |
|---|---|---|---|---|---|---|
| clean | 5.1% | 57.2% | 50.0% | 2.8% | 86.6% | 84.8% |
| slow | 6.8% | 32.7% | 40.7% | 5.1% | 71.8% | 86.8% |
| fast | 7.4% | 47.5% | 40.2% | 5.7% | 88.9% | 88.2% |
| noise | 6.8% | 49.0% | 37.7% | 4.0% | 81.2% | 86.8% |

## By audio variant, Language = Auto

| variant | base EN WER | base BN roman CER | base Banglish roman CER | base lang-ID | base RTF | small EN WER | small BN roman CER | small Banglish roman CER | small lang-ID | small RTF |
|---|---|---|---|---|---|---|---|---|---|---|
| clean | 5.1% | 62.6% | 54.2% | 73.8% | 0.143 | 2.8% | 86.9% | 47.1% | 91.8% | 0.573 |
| slow | 6.8% | 35.4% | 51.0% | 72.1% | 0.134 | 5.1% | 69.3% | 44.6% | 96.7% | 0.557 |
| fast | 7.4% | 51.7% | 50.7% | 72.1% | 0.140 | 5.7% | 83.7% | 48.0% | 90.2% | 0.594 |
| noise | 6.8% | 48.8% | 49.3% | 77.0% | 0.137 | 4.0% | 79.5% | 50.5% | 95.1% | 0.565 |

## By category (Language = Auto, clean audio)

| category | base WER | base roman CER | small WER | small roman CER |
|---|---|---|---|---|
| bangla | 126.2% | 66.2% | 100.0% | 84.8% |
| english | 0.0% | 0.0% | 0.0% | 0.0% |
| banglish | 85.1% | 65.4% | 73.1% | 49.3% |
| names_terms | 28.8% | 13.4% | 28.8% | 17.6% |
| numbers | 41.8% | 20.2% | 36.4% | 37.9% |
| commands | 23.9% | 14.9% | 23.9% | 17.4% |

## Model load time (s)

| model/language | seconds |
|---|---|
| base/auto | 0.95 |
| base/bn | 0.91 |
| base/en | 1.09 |
| small/auto | 2.66 |
| small/bn | 2.96 |
| small/en | 2.57 |

## Sample transcripts (clean audio)

| id | reference | base (auto) | small (auto) |
|---|---|---|---|
| bn01 | আজকে আবহাওয়া কেমন থাকবে? | Today we will make a very very very very very very very very very `bn` | आजके आबहाँ `hi` |
| bn03 | তুমি কি আমার কথা শুনতে পাচ্ছ? | Δομή και άμαρκο τα σιντε `el` | Այմ եհամալ `hy` |
| bn07 | দয়া করে লাইটটা বন্ধ করে দাও। | d'o a core l'aica bondo core d'o `la` | दा कोरे लाइता � `bn` |
| en01 | What is the weather like today? | What is the weather like today? `en` | What is the weather like today? `en` |
| en03 | I need to finish this report before lunch. | I need to finish this report before lunch. `en` | I need to finish this report before lunch. `en` |
| en07 | What should I cook for dinner tonight? | What should I cook for dinner tonight? `en` | What should I cook for dinner tonight? `en` |
| mx01 | Jarvis, আজকে weather কেমন? | Jarvis, Agki, Weather, Gem `en` | Jarvis, Ajki, Wither, Temm, `en` |
| mx03 | একটা email লিখে দাও boss কে। | Act up email, liquid up force `la` | (Email) `en` |
| mx07 | Laptop টা একটু slow চলছে। | ラプトップ タイヤック スロー 超チェ `ja` | Laptop, Diac, Slow, Dolce `en` |
| nm01 | Open Visual Studio Code. | Open Visual Studio Code. `en` | Open Visual Studio Code `en` |
| nm03 | Check the GitHub pull request from Karim. | Check the GitHub pull request from Kaurim. `en` | Check the GitHub pull request from Karim `en` |
| nm07 | Fatema কে Gmail এ একটা reply পাঠাও। | Fatemoth, Gmail, reply, fatau `en` | Theta, Gmail, Reply, Butthole. `en` |
| nu01 | Set a timer for 10 minutes. | Set a timer for 10 minutes. `en` | Set a timer for 10 minutes. `en` |
| nu03 | My flight is on the 15th of January. | My flight is on 15 January. `en` | My flight is on the 15th of January. `en` |
| nu07 | সাড়ে সাতটায় আমাকে মনে করিয়ে দিও। | شاہے شاہتا ہے اما کے مونے `bn` | ༀༀༀༀༀ `bn` |
| cm01 | Remind me to call my mother at eight. | Remind me to call my mother at 8. `en` | Remind me to call my mother at eight. `en` |
| cm03 | Open the calculator app. | Open the calculator app. `en` | Open the calculator app. `en` |
| cm07 | Spotify তে আমার playlist চালাও। | Spotify. Dehama. Playlist. Jalao. `en` | Spotify, Dama, Playlist, Jalow `en` |
