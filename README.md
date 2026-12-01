# Jarvis

A voice-first desktop assistant for Windows. It talks, remembers, sees your screen when asked, and does real tasks on your PC. It runs on your own API keys; there are no accounts, plans or hosted services.

## Run

```
pnpm install            # then extract Electron's binary if its dist/ is empty (see docs/PLAN.md)
pnpm engines:setup      # builds the Python runtimes with uv (voice, computer, wake word)
pnpm start
```

On first run the app walks you through name, character and memory. Add a Google Gemini key under Settings → AI Engine; OpenRouter and Anthropic keys are optional.

## Build the installer

```
pnpm dist               # release/Jarvis-Setup-<version>.exe
```

## Layout

| Path | What |
|---|---|
| `electron/main.js` | main process: windows, local account, settings, keys, service wiring |
| `electron/services/` | voice engine manager, memory, awareness, face lock, gestures, push-to-talk, local Notes/To-do store |
| `electron/preload.js` | the IPC allowlist the renderer may call, plus the hider for controls the product does not have |
| `dist/` | renderer bundle (patched by `tools/patch-bundle.js`) |
| `jarvis-voice/`, `jarvis-computer/`, `wake_word_bg.py` | Python engines |
| `tools/` | `setup-runtimes.js`, `patch-bundle.js`, `prepare-dist.js`, `check-ipc.js` |

## Test

`pnpm smoke` boots the app, probes every service and saves a screenshot. Scripted walks use `AXE_SMOKE_STEPS` (see `docs/PLAN.md`).

## Product rules

- The product is named Jarvis.
- No billing, subscription, plans or payment anywhere.
- No third-party vendor, team or personal information anywhere.
