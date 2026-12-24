# Clean-room group "wake-word": behaviour specification (stage 1)

Status: stage 1 (specification) for the PROV-01 file `wake_word_bg.py` at the repository root
(12.6 % of its words in 8-word runs shared with the port commit `6e16a03`, remeasure of
24 Dec 2026). Format as `docs/cleanroom/pilot.md` and `engine-b.md`. It says what the script must
do, not how the current file does it. Do not read the current file, its history or `6e16a03` while
implementing; work from this document, the tests listed in section 12 and the callers.

## 1. Purpose

A background process that listens to the microphone for the assistant's wake word ("Jarvis",
"Hey Jarvis", "OK Jarvis", and the name the user gave their character) and reports each hit to the
Electron main process as one JSON line on stdout. Normal operation is **offline**: a sherpa-onnx
keyword spotter on 16 kHz mono audio; nothing leaves the PC. An **online** path (the
`speech_recognition` package's Google recognizer) still exists for explicit development use only;
the app never asks for it and the script never chooses it by itself (licence clean-up LIC-12).

## 2. How it is started (caller: `electron/main.js` `startWakeWord`)

- Shipped next to the app resources (`electron-builder.yml` `extraResources: wake_word_bg.py`),
  run as `RES_ROOT/wake_word_bg.py` by the **voice runtime's Python**, with environment
  `PYTHONUNBUFFERED=1`, `PYTHONUTF8=1` and `windowsHide`.
- Argument list built by main.js:
  `[script, ('--name', name)?, '--models-dir', <models>, ('--extra-site', <a>{os.pathsep}<b>)?, '--mode', 'offline', '--parent-pid', <app pid>]`.
  `name` has already been reduced to letters, marks and spaces. When Local-only mode is on,
  `electron/services/wake-local-only.js` forces `--mode offline` and refuses to start without
  `--models-dir`.
- main.js does not start the script when the folder `<models>/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`
  is missing (offline speech pack not installed).
- main.js reads stdout line by line, `JSON.parse` per line (non-JSON lines are only logged):
  - `type == "WAKE_WORD"` → forwards the whole object to the page as the IPC event
    `wake-word-detected` (`src/renderer/types/ipc.ts`: `{ type?, text?, command?, mode? }`;
    `src/renderer/hooks/useCoreState.ts`) and brings the main window forward;
  - any other type is logged; if the type contains `error` (case-insensitive) its `msg` becomes the
    last error (first 300 characters) shown by the self-check.
- stderr is logged and also kept as the last error.
- On exit main.js restarts the listener with back-off and gives up after repeated quick failures;
  it classes the last error with `wakeReason()`:
  `/input device|portaudio|-999[0-9]|microphone|no default input|errno -9/i` → microphone,
  `/model|onnx|sherpa|tokens\.txt|keywords/i` → model,
  `/modulenotfound|no module named|importerror|dll load failed/i` → runtime. So microphone errors
  must contain the word "microphone" and model errors the word "model" (contract).
- main.js stops the listener with `child.kill()`.

## 3. Command line and environment

| Flag | Env fallback | Meaning |
|---|---|---|
| `--name NAME` | none | The character's name. Only the **first word**, lower-cased, is used, and only if it has **3 or more** characters. May appear more than once (each adds a name). A `--name` with no value after it is ignored. |
| `--models-dir DIR` | `JARVIS_OFFLINE_MODELS` | The offline models folder holding the keyword-spotting model folder. |
| `--extra-site P1{os.pathsep}P2` | none | Folders **appended** (never prepended) to `sys.path`, only those that exist and are not already there, before any audio or model module is imported. |
| `--mode auto\|offline\|online` | `JARVIS_WAKE_MODE` | Default `auto`. Trimmed and lower-cased. The flag wins over the environment. |
| `--parent-pid PID` | `JARVIS_WAKE_PARENT_PID` | The app's process id; non-numeric or missing = 0 = do not watch. |

Flag lookup: the value is the argument right after the first occurrence of the flag; a flag in last
position has no value (default used).

The set of names is computed **once, at import time, from `sys.argv[1:]`** and kept in the module
global `CUSTOM_NAMES` (a `set` of lower-case strings). Tests replace `CUSTOM_NAMES` and expect every
function to read it at call time.

## 4. Output protocol (stdout; true contract)

One JSON object per line, flushed after every line, written only through the module function
`emit(obj)` (tests replace `wake.emit` with a collector; every output must go through the module
global at call time).

| `type` | Other fields | When |
|---|---|---|
| `INFO` | `msg` | Start-up notes (listening, a name that cannot be spotted offline, online fallback note). |
| `ERROR` | `msg` | A problem. Hard failures are followed by exit code 1. |
| `WAKE_WORD` | `text`, `command`, `mode` | A hit. `mode` is `"offline"` or `"online"`. |

`WAKE_WORD` offline: `text` = the spotted keyword label with `_` replaced by a space, lower case
(`"hey jarvis"`, `"jarvis"`, `"ayesha"`); `command` = `""`. Online: `text` = the whole transcript in
lower case; `command` = the transcript with the trigger word removed (section 6).

`msg` prefixes that are contracts (the app, the self-check or tests match them):
`MICROPHONE_ERROR: ` (cannot open or lost the microphone; the text must also say a microphone should
be connected, wording free), `MICROPHONE_SILENT: ` (section 8), `OFFLINE_WAKE_UNAVAILABLE: ` + the
reason (section 9), `DEPENDENCY_MISSING: ` (online path without its package or without any
microphone reader).

## 5. Exit codes

- `1` after an `ERROR` line for: offline unavailable, microphone cannot be opened or is lost,
  online dependency missing.
- `0` on `KeyboardInterrupt` and when the parent process is gone (section 10).

## 6. Word matching (online path; also used by tests)

- `WAKE_WORD_VARIANTS` (module global `set`): `jarvis`, `jarvisk`, `jarviss`, `stonik`, `stdonic`,
  `stonnick`. Spellings that are ordinary English words are **not** allowed in it, and there is no
  suffix rule: `panic`, `organic`, `clinic`, `electronic`, `picnic`, `mechanic`, `nick`, `stink`,
  `chronic`, `sonic` must not match.
- `is_wake_word(word) -> bool`: the word is lower-cased and trimmed. True if it equals a name in
  `CUSTOM_NAMES`, or (for a name of **4 or more** letters) the heard word has 4 or more letters, its
  length differs from the name's by at most one, and it starts with the name's first four letters;
  or it is in `WAKE_WORD_VARIANTS`. Examples with names `theo`, `anna`, `andy`: `the`, `theory`,
  `an`, `ann`, `and`, `then`, `answer` false; `theo`, `Anna`, `andy`, `annas`, `theos` true. With
  `ayesha`: `ayeshaa`, `ayesh` true; `aye`, `ayes`, `ayeshaaa` false. A 3-letter name matches only
  exactly.
- `find_trigger_word(words: list) -> str | None`: the first word (as given) for which
  `is_wake_word` is true.
- `split_wake_text(text) -> (trigger | None, rest)`: split on whitespace; the first wake word is
  removed **by position** and the rest joined with single spaces; the trigger is returned as heard.
  No wake word: `(None, text.strip())`. `"can anna open the door"` with `anna` →
  `("anna", "can open the door")`.

## 7. Offline keyword spotting

### 7.1 Model files (facts of the published model; contract)

- `KWS_DIR = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"` (also hard-coded in main.js
  and `electron/services/addons/offline-models.js`).
- `KWS_FILES` (dict, keys exactly `encoder`, `decoder`, `joiner`, `tokens`, `bpe`):
  `encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx`,
  `decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx`,
  `joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx`, `tokens.txt`, `bpe.model`.
- `SAMPLE_RATE = 16000`.
- `find_kws_model(models_dir) -> dict | None`: absolute paths for each key under
  `models_dir/KWS_DIR`, or `None` when `models_dir` is empty or **any** file is missing.

### 7.2 Keywords (tuning values are contracts; tests pin them)

- `keyword_phrases(names) -> list[(phrase, boost, threshold)]`: always starts with
  `("HEY JARVIS", 1.5, 0.20)`, `("OK JARVIS", 1.5, 0.20)`, `("JARVIS", 1.0, 0.25)` in that order;
  then, for each name in **sorted** order, `(NAME.upper(), 1.0, 0.25)` only if the upper-cased name
  is ASCII, all letters, at least **5** letters long (`NAME_MIN_LETTERS`), and not already present.
  So `maya`, a Bengali-script name and `o'neil` are left out; `jarvis` is not added twice.
- Spotter-wide defaults: keywords score 1.0, keywords threshold 0.25.
- `load_bpe(path) -> dict[piece, float]`: reads a sentencepiece `ModelProto` file directly (the
  runtime has no `sentencepiece` package). Returns only **normal** pieces (type 1; a piece with no
  type field is normal) with their scores. Raises `ValueError` if the trainer spec says the model
  type is not unigram (type 1). Protobuf facts used: field 1 = pieces (sub-fields 1 piece string,
  2 score float32 little-endian, 3 type varint), field 2 = trainer spec (sub-field 3 model type).
  Wire types 0, 1, 2, 5 must be skipped correctly; any other wire type raises `ValueError`.
- `encode_bpe(text, vocab) -> list[str] | None`: text upper-cased, words joined with `▁` (U+2581)
  and prefixed with `▁`; the split into vocabulary pieces with the **highest total score**
  (Viterbi). `None` if no split exists. Must agree exactly with the model's own sample keywords
  (`keywords_raw.txt` → `keywords.txt` in the model folder; existing test).
- `keywords_text(phrases, vocab) -> str`: one line per phrase that can be encoded:
  `"<pieces joined by space> :<boost> #<threshold> @<PHRASE with spaces as _>"`, numbers in
  Python `str()` form (`:1.5 #0.2`), phrases that cannot be encoded skipped, text ending in `\n`.
  Example: `▁HE Y ▁JA R VI S :1.5 #0.2 @HEY_JARVIS` with the real model.
- `write_keywords_file(model, names) -> path`: writes `keywords_text(keyword_phrases(names),
  load_bpe(model["bpe"]))` (UTF-8) to a new temp file in the system temp folder named
  `jarvis-wake-*.txt` and returns its path.

### 7.3 Spotter

- `make_spotter(model, keywords_file, num_threads=1)`: `sherpa_onnx.KeywordSpotter(tokens, encoder,
  decoder, joiner, keywords_file, num_threads, sample_rate=16000, max_active_paths=4,
  keywords_score=1.0, keywords_threshold=0.25, num_trailing_blanks=1, provider="cpu")` (keyword
  names are the library's). `sherpa_onnx` is imported inside the call (tests put a fake in
  `sys.modules`).
- `feed(spotter, stream, samples) -> list[str]`: `stream.accept_waveform(16000, samples)`, then while
  `spotter.is_ready(stream)`: `decode_stream`, `get_result`; each non-empty result is collected and
  followed by `reset_stream(stream)`. Returns the results in order.
- `spot_samples(spotter, samples, chunk=1600, keywords=None) -> list[str]`: a fresh stream
  (`create_stream(keywords)` when given, else `create_stream()`), the clip framed by near-silence
  (0.3 s = 4800 samples before, 1 s = 16000 after; tiny alternating ±1e-4 values, not exact zero),
  fed in `chunk`-sized pieces; returns all hits. Used by the real-model tests and
  `tools/voice-bench`.

### 7.4 Offline listening (`listen_offline(models_dir)`)

1. Find the model, write the keywords file for `CUSTOM_NAMES`, build the spotter, then **delete the
   keywords file** whether building succeeded or not (ignore a delete error).
2. Open the microphone at 16 kHz with 100 ms reads (1600 samples). If it cannot be opened:
   `MICROPHONE_ERROR: ...` and exit 1.
3. `INFO`: which phrases are listened for (title case, "OK Jarvis" left out of the sentence; the
   spotted names included). Then, if some names cannot be spotted offline (too short or not English
   letters), one more `INFO` naming them (capitalised, sorted, joined by `, `) and suggesting
   "Hey Jarvis". Wording free; the names and "Hey Jarvis" must appear.
4. Loop: read, convert int16 to float32 / 32768, `feed`, emit one `WAKE_WORD` per hit.
5. An `OSError` while reading: `MICROPHONE_ERROR: <error>. ...` and exit 1. The microphone is closed
   on every way out.

## 8. Microphone readers

- Choice by what really imports, never by OS name, in this order: PyAudio; then `sounddevice`
  (PortAudio bundled in its macOS/Windows wheels); then, on Linux only, a recorder program writing
  raw samples to a pipe.
- `have_pyaudio() -> bool`, `have_sounddevice() -> bool` (false on `ImportError` **or** `OSError`,
  the latter meaning PortAudio is missing).
- `mic_recorder_command(rate, which=None) -> list | None`: `None` on anything but Linux. On Linux,
  using `which` (default `shutil.which`), the first available of:
  `["pw-record", "--rate", R, "--channels", "1", "--format", "s16", "--raw", "-"]`,
  `["parecord", "--raw", "--format=s16le", "--rate=R", "--channels=1"]`,
  `["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", R, "-c", "1"]` (R = `str(rate)`); else `None`.
- `mic_problem() -> str | None`: `None` if any reader is available; else a sentence containing
  "microphone" that says what to install (on Linux PyAudio or one of the three recorders; elsewhere
  PyAudio or sounddevice via `node tools/setup-runtimes.js wake`).
- `open_mic(rate, chunk)`: an object with `read(samples, exception_on_overflow=False) -> bytes`
  (exactly `samples` 16-bit mono samples) and `close()`. PyAudio first (`PyAudioMic(rate, chunk)`);
  else `SoundDeviceMic(rate, chunk)`; if that raises and no recorder exists, raise `OSError` whose
  text contains `sounddevice could not open the microphone` (existing test); else the recorder pipe
  (`PipeMic(command, rate)`). Nothing available: `OSError(mic_problem())`.
- `PipeMic(command, rate)`: starts the recorder (stdin and stderr to null). `read(n)` returns exactly
  `2*n` bytes, reading repeatedly; if the recorder ends first, raises `OSError`. `close()` terminates
  it (wait up to 2 s, then kill). Every live recorder process is tracked in module-level state so the
  parent watch can kill it before leaving. Tests reach `mic._proc` (the `Popen`).
- `SoundDeviceMic(rate, chunk, module=None)`: `module.RawInputStream(samplerate=rate, channels=1,
  dtype="int16", blocksize=chunk)`, started at once (closed again if start fails); `read` returns
  bytes and feeds the silence watch; `close` stops then closes. Tests pass a fake `module`.
- `SilenceWatch(rate, report=None)`, `SILENT_SECS = 3.0`: `feed(bytes)` counts samples while every
  byte is zero; at `rate * 3` samples of exact zeros it calls `report()` once (default: emit
  `ERROR` with `SILENT_MSG`). Any non-zero byte ends the watch for good. Empty data is ignored.
- `SILENT_MSG` starts with `MICROPHONE_SILENT: ` and must contain
  `Privacy & Security > Microphone` (existing test; it tells macOS users where the permission is).
  The rest is free.

## 9. Mode choice and `main`

- `offline_problem(models_dir) -> str | None`: model missing → a sentence containing "model" and
  "not found" and the folder (or a note that no folder was given); `numpy` or `sherpa_onnx` cannot
  be imported → a sentence naming sherpa-onnx; else `mic_problem()`.
- `choose_mode(argv, environ) -> (mode, reason)`:
  - wanted mode `online` → `("online", "online mode requested")`;
  - otherwise (auto or offline, the same) → `("offline", "offline model ready")` when
    `offline_problem` is `None`, else `("offline", <problem>)`. **Auto never goes online.**
  The two reason strings `"online mode requested"` and `"offline model ready"` are compared by
  tests (contract).
- `main(argv)`: apply `--extra-site`; start the parent watch; choose the mode; offline with a
  problem → `ERROR` `OFFLINE_WAKE_UNAVAILABLE: <reason>` and exit 1; offline ready →
  `listen_offline`; online → the online listener (an `INFO` note first if the reason is not
  "online mode requested", which with the current rules cannot happen).
- Run as a script: `main(sys.argv[1:])`, `KeyboardInterrupt` → exit 0.

## 10. Parent watch (safety)

- `PARENT_POLL_SECS = 2.0`.
- `open_parent(pid)`: `None` for `pid <= 0` / falsy (= do not watch). On Windows a process handle
  with SYNCHRONIZE access opened once (so a reused pid cannot fool the check); a failed open is kept
  as "no handle" and counts as gone. Elsewhere the pid.
- `parent_alive(parent) -> bool`: `None` → True; Windows handle → not yet signalled; pid → signal 0
  succeeds, or `PermissionError` (exists) → True; other `OSError` → False.
- `watch_parent(pid, poll_s=PARENT_POLL_SECS, on_gone=<leave>)`: `None` when not watching; else a
  started **daemon** thread that polls and calls `on_gone()` once the parent is gone. The default
  `on_gone` kills every tracked recorder process and ends the process immediately with code 0
  (`os._exit(0)`), so a crashed app never leaves the microphone held (existing end-to-end test).
- `_parent_pid(argv, environ) -> int` (private, reached by tests): `--parent-pid`, else
  `JARVIS_WAKE_PARENT_PID`, else 0; non-numeric → 0.

## 11. Online path (development only)

- `listen_for_jarvis()`: `import speech_recognition as sr`; missing → `ERROR`
  `DEPENDENCY_MISSING: ...` (wording after the prefix free) and exit 1. `mic_problem()` not `None` →
  `ERROR` `DEPENDENCY_MISSING: <problem>`, exit 1. Source: `sr.Microphone` with PyAudio, else an
  `sr.AudioSource` wrapping `open_mic(16000, 1024)` (16-bit, `SAMPLE_RATE` 16000, `CHUNK` 1024).
  Recognizer with energy threshold 300 and dynamic threshold on; ambient-noise adjustment 0.5 s;
  two `INFO` lines (tuning; listening for the names and "Jarvis"; wording free); then `online_loop`.
  `OSError` → `MICROPHONE_ERROR: ...`, exit 1.
- `online_loop(r, source, sr, sleep=time.sleep)` (`ONLINE_ERROR_BACKOFF_SECS = 1.0`): forever:
  `r.listen(source, phrase_time_limit=10)`; an `OSError` there is **re-raised at once** (no emit, no
  sleep); another exception → `ERROR` with its text, `sleep(1.0)`, continue. Then
  `r.recognize_google(audio).lower()`: `sr.UnknownValueError` → continue silently;
  `sr.RequestError` → `ERROR` (connection problem; wording free), sleep, continue; other exception
  (including a timeout `OSError` here) → `ERROR` with its text, sleep, continue. A transcript with a
  wake word → `WAKE_WORD` `{text, command, mode: "online"}`.

## 12. Platform

- Windows: parent watch uses `kernel32.OpenProcess` / `WaitForSingleObject` through `ctypes`.
- Linux: recorder-pipe fallback.
- macOS: a refused Microphone permission gives exact zeros, caught by `SilenceWatch`.
- `tests/node/platform-guard-allowlist.json` allows `wake_word_bg.py` **3** OS-check lines
  (`tools/platform-guard.js` scans it). A rewrite must not exceed 3 lines with `os.name`,
  `sys.platform` or `platform.system()` checks (fewer is fine; then lower the count).

## 13. Exact strings and values that are contracts (summary)

JSON keys `type`, `msg`, `text`, `command`, `mode`; type values `INFO`, `ERROR`, `WAKE_WORD`; mode
values `offline`, `online`; message prefixes `MICROPHONE_ERROR: `, `MICROPHONE_SILENT: `,
`OFFLINE_WAKE_UNAVAILABLE: `, `DEPENDENCY_MISSING: `; the words "microphone" and "model" in the
matching errors (main.js `wakeReason`); `Privacy & Security > Microphone` in `SILENT_MSG`;
`sounddevice could not open the microphone`; the reasons `online mode requested` and
`offline model ready`; "not found" in the missing-model reason; flag names and env names of
section 3; `KWS_DIR`, `KWS_FILES`, `SAMPLE_RATE`; the base keywords and all tuning numbers; the
keywords-file line format; the temp file prefix `jarvis-wake-` and suffix `.txt`; the recorder
command lines; `WAKE_WORD_VARIANTS`.

Module-level names tests reach (keep them, looked up at call time): `emit`, `CUSTOM_NAMES`,
`KWS_DIR`, `KWS_FILES`, `SAMPLE_RATE`, `SILENT_MSG`, `SilenceWatch`, `SoundDeviceMic`, `PipeMic`,
`PyAudioMic`, `have_pyaudio`, `have_sounddevice`, `mic_recorder_command`, `mic_problem`, `open_mic`,
`find_kws_model`, `load_bpe`, `encode_bpe`, `keyword_phrases`, `keywords_text`,
`write_keywords_file`, `make_spotter`, `feed`, `spot_samples`, `offline_problem`, `choose_mode`,
`listen_offline`, `online_loop`, `is_wake_word`, `find_trigger_word`, `split_wake_text`,
`open_parent`, `parent_alive`, `watch_parent`, `_parent_pid`, `main`. Tests patch `have_pyaudio`,
`have_sounddevice`, `mic_recorder_command`, `mic_problem`, `SoundDeviceMic`, `PyAudioMic`,
`find_kws_model`, `write_keywords_file`, `make_spotter`, `feed`, `open_mic`, `offline_problem` on the
module, so internal calls must go through those module names.

## 14. Not contracts (reword freely)

- The module docstring, all comments and the tuning notes (the current ones describe test runs).
- The wording of every `INFO` line ("Listening offline for ...", "Microphone initialized ...",
  "Listening in background for ...", the too-short-name note, the online fallback note), as long as
  the names and "Hey Jarvis" still appear where section 7.4 says.
- The text after each `ERROR` prefix, except the words listed in section 13.
- The Google connection-problem message.
- The wording of `mic_problem()` and `offline_problem()` apart from "microphone" / "model" /
  "not found" / the folder / the setup command.
- `SILENT_MSG` apart from its prefix and `Privacy & Security > Microphone`.
- Internal helper names not listed in section 13 (the varint and protobuf readers, the flag reader,
  the leave function, the recorder list).

## 15. Existing tests

- `jarvis-voice/tests/test_wake_kws.py`: recorder order and format, `PipeMic` reads and end, parent
  watch (own pid alive, no pid, dead parent, end-to-end exit with the recorder killed), BPE agreement
  with the model's sample keywords and keyword text (real model; skipped when not installed), names
  the model cannot spell, `find_kws_model`, mode choice (online override, auto never online, forced
  offline reason, auto ready, one JSON error line and exit 1), online matching, online loop
  (dead mic, back-off), real spotter hits and non-hits.
- `jarvis-voice/tests/test_wake_mic.py`: `SoundDeviceMic`, reader order, the sounddevice failure
  message, `mic_problem` with sounddevice alone, `have_sounddevice` when PortAudio is missing,
  `SilenceWatch`, `SILENT_MSG`.
- `tests/node/wake-local-only.test.js`: the app-side Local-only rule for the arguments.
- New black-box tests: `jarvis-voice/tests/test_cleanroom_wake_protocol.py` (28 tests): constants
  and base keywords, `emit` line format, `CUSTOM_NAMES` from argv, matching edge cases, BPE reader
  on a hand-built protobuf (normal pieces only, non-unigram refused), Viterbi split, keywords-file
  format and temp file, `feed`/`spot_samples` with a fake spotter, `make_spotter` settings with a
  fake `sherpa_onnx`, problem messages, `open_mic` order, silence limit, mode choice and env names,
  online event shape, `listen_offline` with fakes (start lines, events, keywords file deleted, mic
  closed, `MICROPHONE_ERROR` exits), `main` (`--extra-site` appended, missing model exit 1,
  online without `speech_recognition`).

## 16. Owner findings

- W-1: the online path (Google recognizer with the library's built-in test key, GPL FLAC helper
  programs) is still in the script although the app never uses it. Keeping it costs nothing at run
  time, but removing it in the rewrite (and the tests that call `online_loop`) would drop the last
  licence question about this file. Owner decision; this spec keeps it.
- W-2: on Windows, a `--parent-pid` the listener cannot open (access denied) counts as "parent gone"
  and the listener exits at once. main.js always passes its own pid, which can be opened, so this
  only matters if another caller starts the script.
- W-3: the keywords temp file holds the user's character name in plain text in the temp folder for
  the moment between writing and building the spotter; it is deleted right after, also on failure.
  Acceptable; a crash in between would leave it behind.
