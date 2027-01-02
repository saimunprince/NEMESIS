# Environment variables

This page is for a developer of Jarvis. A person using the app never needs any of these: everything
a person may want to change is in Settings.

Every `JARVIS_*` and `AXE_*` environment variable the code reads is listed here, in one of four
groups. `tests/node/environment-doc.test.js` fails when the code reads a name that is not on this
page, or this page lists a name the code no longer reads.

- **Internal wiring**: the app sets it for a process it starts. Nobody sets it by hand.
- **Developer and test switches**: set by hand, by a test, or by a tool in `tools/`.
- **Overrides of something Settings has**: the setting is the normal way; the variable wins over it.
- **Reached only through the environment**: a behaviour with no switch in Settings.

"Development build" means the app started from the source tree (`app.isPackaged` is false). An
installed copy ignores the switches marked so.

## Internal wiring

The app sets these when it starts the voice engine (`jarvis-voice/server.py`), the wake word
listener (`wake_word_bg.py`) or the Teach recorder. The values are made in
`electron/services/voice-beta/shared.js`, `electron/services/voice-beta-manager.js`,
`electron/services/addons/index.js`, `electron/services/download-folders.js`,
`electron/services/undo-key.js` and `electron/services/teach/recorder.js`.

| Name | What it carries | Read in |
|---|---|---|
| `JARVIS_VOICE_AGENT_HOME` | The engine's own data folder, `<userData>/voice-beta-agent` | `jarvis_voice/config.py` and the modules that keep files there |
| `JARVIS_VOICE_TOKEN` | The secret the app and the engine share for this run. The engine takes it out of its environment at once | `jarvis-voice/server.py` |
| `JARVIS_VOICE_UNDO_KEY` | The key that signs undo records. Taken out of the environment as the engine loads | `jarvis_voice/undo.py` |
| `JARVIS_VOICE_LOG` | The engine's log file. Not set: the engine logs to stderr only | `jarvis-voice/server.py` |
| `JARVIS_VOICE_PARENT_PID` | The app's process id. The engine ends itself when that process is gone | `jarvis-voice/server.py`, `jarvis_voice/pipeline.py` |
| `JARVIS_VOICE_SPAWNED_AT` | When the engine was started, for start-up timing | `jarvis-voice/server.py` |
| `JARVIS_VOICE_MEMORY_ROOT` | The folder that holds the account memory folders | `jarvis_voice/config.py` |
| `JARVIS_VOICE_MEMORY` | `1` when the app's memory service is there, so the engine offers its memory tools | `jarvis_voice/app_memory.py` |
| `JARVIS_VOICE_CHROME` | `1` when the app can drive the person's Chrome | `jarvis_voice/chrome.py` |
| `JARVIS_VOICE_BROWSER` | `1` when the app has its hidden web agent | `jarvis_voice/browser.py` |
| `JARVIS_VOICE_WORKSPACES` | `1` when the app has workspaces | `jarvis_voice/workspaces.py` |
| `JARVIS_VOICE_JBROWSER` | `1` when the app has the Jarvis Browser | `jarvis_voice/browser_ui.py` |
| `JARVIS_VOICE_GEOMAP` | `1` when the app has the map service | `jarvis_voice/geomap.py` |
| `JARVIS_VOICE_ADDON_SITE` | The site-packages folder of the offline speech pack | `jarvis_voice/config.py` |
| `JARVIS_IDENTITY_GATE` | The stage the engine's People gate starts in: `off`, `log` or `enforce`. The app always sets it, so a value in the person's environment never reaches the engine | `jarvis-voice/server.py`, `jarvis_voice/identity_gate.py` |
| `JARVIS_DOWNLOAD_FOLDERS` | The download folders. A file read from one counts as content from outside | `jarvis_voice/taint.py` |
| `JARVIS_TEACH_APP_PID` | The app's process id, so the Teach recorder skips the app's own windows | `jarvis_voice/teach/watch.py` |
| `JARVIS_TEACH_MAX_S` | The longest a Teach recording may run, in seconds | `jarvis_voice/teach/watch.py` |
| `JARVIS_COCKPIT_X11` | Set to `1` when the app starts itself again as an X11 client for the cockpit on Linux, so it does so once only | `electron/platform/cockpit-window.js`, `electron/main.js` |

Two names are both wiring and an override (see below): `JARVIS_DATA_DIR` and `JARVIS_OFFLINE_MODELS`.

## Developer and test switches

### The smoke harness (development build only)

`AXE_SMOKE=1` starts the app as a test run: it takes screenshots, prints what the services answer
and quits by itself. All of these are read in `electron/main.js` unless another file is named, and
none works in an installed copy.

| Name | What it does | Values and default |
|---|---|---|
| `AXE_SMOKE` | Turns the smoke run on | `1`; off |
| `AXE_PROFILE` | A second, independent profile (its own userData folder and single-instance lock). Read in `electron/main/bootstrap/jarvis-bootstrap.js` | a name; the real profile `jarvis` |
| `AXE_SMOKE_MS` | When the run takes its last screenshot and quits | milliseconds; 25000 |
| `AXE_SMOKE_SKIP_ONBOARDING` | Marks first-time setup as seen | `1`; off |
| `AXE_SMOKE_SKIP_SIGNIN` | `1` skips the sign-in screen, `0` shows it. Read in `electron/services/signin-gate.js` | not set: follows `AXE_SMOKE_SKIP_ONBOARDING` |
| `AXE_SMOKE_SEED` | JSON of extra `localStorage` values to put in the page (with `AXE_SMOKE_SKIP_ONBOARDING=1`) | JSON object; `{}` |
| `AXE_SMOKE_SIZE` | The window size | `WIDTHxHEIGHT`, for example `1872x1080`; the normal size |
| `AXE_SMOKE_STEPS` | A JSON file of timed steps: real input, script in the page, screenshots | a file path; none |
| `AXE_SMOKE_VOICE` | Warms the voice engine during the run | `1`; off |
| `AXE_SMOKE_TASK` | Hands the engine one PC-work task with this text | text; none |
| `AXE_SMOKE_USER` | The user name sent with `AXE_SMOKE_TASK` | text; empty |
| `AXE_SMOKE_AWARENESS` | Lets Awareness start as the saved setting says (a smoke run holds it otherwise, because its thoughts are real model calls). Read in `electron/services/smoke-gates.js` | `1`; held |
| `AXE_SMOKE_COCKPIT` | Lets the cockpit interface start in a smoke run. Read in `electron/main/build-services.js` | `1`; not started |
| `AXE_SMOKE_SAFE_MODE` | Starts the run in safe mode (optional services off) | `1`; off |
| `AXE_SMOKE_TRIAL_MS` | How long a new version's trial lasts before it is confirmed | milliseconds; 120000 |
| `AXE_SMOKE_APP_CONFIG` | JSON used in place of the server's app config (payment and the like). Read in `electron/services/app-config.js` | JSON object; the server's values |
| `AXE_LOCAL_EMAIL` | The local account's email in a development build | an address; `<OS user>@local` |

### Test and measuring switches

| Name | What it does | Values and default | Read in |
|---|---|---|---|
| `JARVIS_SIMULATE_STARTUP` | Treats this start as a quiet start at login | `1`; off | `electron/main.js`, `electron/services/launch-at-login.js` |
| `JARVIS_IN_PROCESS_GPU` | Runs the GPU work inside the main process, for measuring | `1`; a separate process | `electron/main.js` |
| `JARVIS_SEPARATE_GPU` | Keeps the GPU and audio work in separate processes | `1`; separate after an unclean exit only | `electron/main.js` |
| `JARVIS_SEPARATE_AUDIO` | Keeps the audio service in a separate process | `1`; in the main process | `electron/main.js` |
| `JARVIS_HW_VIDEO_ENCODE` | Keeps hardware video encoding, to compare | `1`; off | `electron/main.js` |
| `JARVIS_V8_DEFAULT_HEAP` | Leaves V8's heap settings as they are, to compare | `1`; optimised for size | `electron/main.js` |
| `JARVIS_VOICE_START_TIMEOUT_MS` | How long the app waits for the engine to start | milliseconds; 5 minutes | `electron/services/voice-beta/shared.js` |
| `JARVIS_VOICE_KEEP_WARM_MS` | How long an idle engine is kept running | milliseconds; 2 minutes | same |
| `JARVIS_VOICE_WORK_KEEP_WARM_MS` | The same, after PC work | milliseconds; 10 minutes | same |
| `JARVIS_VOICE_WORK_CLOUD_TTL_MS` | How long a cloud ticket for PC work is reused | milliseconds; 5 minutes | same |
| `JARVIS_VOICE_PORT` | A fixed port for the engine | 1 to 65535; a free port | `jarvis-voice/server.py` |
| `JARVIS_VOICE_LOG_LEVEL` | The engine's log level | `DEBUG`; `INFO` | `jarvis-voice/server.py` |
| `JARVIS_VOICE_AUDIT` | Adds the list of loaded Python packages to the engine's status answer | any value; off | `jarvis-voice/server.py` |
| `JARVIS_VOICE_GEMINI_URL` | Sends the engine's Gemini calls to a stand-in. Only an address that starts with `http://127.0.0.1:` or `http://localhost:` is taken | an address; Google | `jarvis_voice/gemini_relay.py` |
| `JARVIS_VOICE_ALL_TOOLS` | Sends the brain every tool at once instead of loading groups when needed | `1`, `true`, `yes`, `on`; off | `jarvis_voice/tool_picker.py` |
| `JARVIS_LEAN_MODE` | Forces the small-model setup on or off | `on`, `off`; decided from the model | `jarvis_voice/lean.py` |
| `JARVIS_LEARN` | `off` stops learned procedures (the engine's tests set it); `on` turns them on without the Settings switch | `on`, `off`; not set | `jarvis_voice/procedures.py` |
| `JARVIS_MACHINE_PROFILE` | `off` leaves the facts about this PC out of the prompt (the engine's tests set it) | `off`; on | `jarvis_voice/machine.py` |
| `JARVIS_SCREEN_HANDS` | `off` switches Linux screen control off for the run (the engine's tests set it) | `off`; on | `jarvis_voice/linux_hands.py` |
| `JARVIS_VOICE_UNDO_DIR` | The folder for undo records | a folder; `<agent home>/undo` | `jarvis_voice/undo.py` |
| `JARVIS_DOCUMENTS_DIR` | The folder saved documents go to | a folder; `Documents/Jarvis Data/documents` | `jarvis_voice/documents.py` |
| `JARVIS_RESEARCH_DIR` | The folder research reports go to | a folder; `Documents/Jarvis Data/research` | `jarvis_voice/research.py` |
| `JARVIS_WHISPER_TOKENS_CACHE` | The cache folder for the offline speech model's token files | a folder; the system temp folder | `jarvis_voice/whisper_tokens.py` |
| `JARVIS_WAKE_MODE` | The wake word listener's mode when it is started by hand without `--mode`. The app always passes `--mode offline` | `auto`, `offline`, `online`; `auto` | `wake_word_bg.py` |
| `JARVIS_WAKE_PARENT_PID` | The same for `--parent-pid`, which the app always passes | a process id; none | `wake_word_bg.py` |
| `JARVIS_OVERLAY_LOG` | The log level of the on-screen overlay helper | a Python level name; `INFO` | `jarvis-computer/overlay_hud.py` |
| `JARVIS_VOICE_PYTHON` | The Python that runs the voice engine | a file path; the shipped runtime | `electron/services/voice-runtime.js` |
| `JARVIS_COMPUTER_PYTHON` | The Python that runs the computer-control runtime | a file path; the shipped runtime | `electron/services/computer-runtime.js` |
| `JARVIS_EVAL_KEY` | The provider key for a real run of the agent evaluation. It goes only into the brain's environment | a key; none | `tools/eval/engine/harness.py` |
| `JARVIS_KEEP_TMPDIR` | Lets the Linux build keep the `TMPDIR` it was given | `1`; `release/.tmp` | `tools/build-linux.js` |

`JARVIS_VOICE_PYTHON` and `JARVIS_COMPUTER_PYTHON` are also read by an installed copy.

## Overrides of something Settings has

| Name | What it does | The setting | Read in |
|---|---|---|---|
| `JARVIS_PROCEDURES` | `on` turns learned procedures on, `off` turns them off, whatever the switch says | Settings, Brain, "Remember ways that worked" | `jarvis_voice/procedures.py` |
| `JARVIS_MEMORY`, `AXE_MEMORY` | `0` switches the memory service off for the run. The two names do the same | The Memory page can pause memory | `electron/main/build-services.js` |
| `JARVIS_FILE_MEMORY`, `AXE_FILE_MEMORY` | `0` switches the notes folder ("file memory") off for the run. The two names do the same | Settings, Memory (the notes folder) | `electron/main/build-services.js` |
| `JARVIS_OFFLINE_MODELS` | The folder of the offline speech models. The app also sets it for the engine when it is not given | The offline speech pack in Settings, Voice | `electron/main/wake-word.js`, `electron/services/addons/index.js`, `jarvis_voice/config.py`, `wake_word_bg.py`, `tools/fetch-offline-models.js` |
| `JARVIS_SPEAKER_MODEL` | The speaker-print model file, in place of the one in the offline models folder | People is shown only when the model is there | `jarvis_voice/speaker.py`, `electron/services/addons/offline-models.js` |
| `JARVIS_DIARIZE_MODEL` | The speaker segmentation model file, in place of the one in the offline models folder | none of its own; it serves People's meeting notes | `jarvis_voice/diarize.py` |
| `JARVIS_DATA_DIR` | The Jarvis data folder, in place of `Documents/Jarvis Data` (tests, a portable copy). The app honours a given value for the real profile only, and sets it for the engines of a smoke run | none | `electron/main.js`, `electron/main/bootstrap/jarvis-bootstrap.js`, `electron/services/usage-log.js`, `electron/services/data-wipe.js`, `electron/services/voice-beta/config.js`, `jarvis_voice/tasks/store.py` and others |

## Reached only through the environment

These change what the app does and have no switch in Settings.

| Name | What it does | Values and default | Read in |
|---|---|---|---|
| `JARVIS_SKILLS_VIA_APP` | The brain saves a skill through the app, which asks the person to confirm, and may not write into the skills folder itself | `1`; off (the brain writes the skill file itself) | `electron/services/voice-beta/config.js` |
| `JARVIS_MEETING_REQUIRE_GESTURE` | A meeting recording's screen-audio request is granted only on the person's own press | `1`; off | `electron/main/session-setup.js`, `electron/services/meeting-notes.js` |
| `JARVIS_HUB_ORIGIN` | Visual Hub pages are served from a scheme of their own, so the app's page needs no inline script | `1`; off | `electron/services/hub-origin.js`, `electron/main.js`, `electron/main/session-setup.js` |
| `JARVIS_LOCAL_BACKGROUND` | When a slow local brain may run jobs nobody asked for: `idle` (only after a quiet spell), `on`, or `off` | `idle`, `on`, `off`; `idle` | `jarvis_voice/bg_gate.py` |
| `JARVIS_VOICE_PTT_CLIP` | `0` stops push-to-talk speech from being transcribed as one clip by Gemini or Jarvis Cloud; the engine's other speech-to-text is used | `0`; clips are used when a Gemini key or the cloud's transcription is there | `electron/services/voice-beta-manager.js` |

## Other developer switches

- `<userData>/safety-rules.json` with exactly `{"rules_mode":"log"}` makes the safety rule table
  record what it would refuse instead of refusing it (`electron/services/safety/index.js`). A
  missing or unreadable file, or any other content, means the table is enforced. The app writes a
  warning to its log while the mode is `log`.
