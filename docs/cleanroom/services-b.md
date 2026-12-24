# Clean-room group "services-b": behaviour specifications (stage 1)

Status: stage 1 (specification) for the PROV-01 group "services-b". See `docs/SOURCE_PROVENANCE.md`
and the format set by `docs/cleanroom/pilot.md` and `docs/cleanroom/services-a.md`.

This document describes what thirteen main-process services do, so that an engineer who has never
seen the current files can write new ones. It states the public API, who calls it and what they rely
on, the observable behaviour, the formats on disk, over IPC and between processes, the limits and the
security rules. It does not describe how the current code is built. Do not read the current files
while implementing. Read this document, the listed tests and the callers.

Modules in this group (all in `electron/services/`; all thirteen exist today):

1. `push-to-talk-keys.js`: the push-to-talk shortcut table and its rules (no Electron)
2. `python-runtime.js`: how a bundled Python venv is started (no Electron)
3. `voice-runtime.js`: where the voice engine's Python and `server.py` are (no Electron)
4. `computer-runtime.js`: where the HUD's Python and script are; killing a process tree (no Electron)
5. `static-server.js`: the HTTP request handler that serves the built page (no Electron)
6. `chat-store.js`: the chat history file `chats.json` (no Electron)
7. `launch-at-login.js`: "Start at sign-in" and the quiet-start wait (Electron `app` passed in)
8. `media-browser.js`: play media in the user's browser and control playback (IPC)
9. `desktop-manager.js`: the page's `desktop-screenshot` channel (Electron)
10. `computer-overlay.js`: state owner of the on-screen HUD process for screen work (no Electron import)
11. `desktop-presence-native.js`: the Windows helper process for the floating window and wallpaper
12. `desktop-presence.js`: the floating window ("Live on desktop") and the living wallpaper (Electron)
13. `voice-beta-manager.js`: the voice engine's process, its settings read and its line protocol

## Shared rules for all thirteen

- CommonJS modules for the Electron main process. Modules marked "no Electron" must load under plain
  Node with no `electron` import at load time (`media-browser.js` imports `electron` only lazily,
  inside `register()` and the default `openExternal`). The others import `electron` at load; tests
  replace it through `require.cache` (`tests/node/_monitors-fixtures.js` `stubElectron`), so every
  Electron object must come from the `electron` module export and only the members named here may be
  used.
- Which OS this is comes from the platform layer (`electron/platform`: `current().os` is
  `'windows' | 'linux' | 'macos' | 'unknown'`, `osName(nodePlatform)`). Code outside
  `electron/platform` must not read `process.platform` (`tests/node/platform-guard.test.js`). Six files
  of this group are on `tests/node/platform-guard-allowlist.json` today, with the number of lines that
  may read it:

  | File | Lines allowed |
  |---|---|
  | `computer-runtime.js` | 1 |
  | `desktop-presence-native.js` | 1 |
  | `desktop-presence.js` | 2 |
  | `launch-at-login.js` | 1 |
  | `media-browser.js` | 3 |
  | `python-runtime.js` | 1 |

  A rewrite may read it on the same number of lines or fewer, never more. If fewer, lower or remove
  the allowlist entry in the same change (the guard fails on a stale entry). Several tests change
  `process.platform` with `Object.defineProperty` before or after loading a module. Where this spec
  says "decided at load" or "read at call time", keep that timing, because tests rely on it.
- Channel names in `ipcMain.handle('…')` / `ipcMain.on('…')` must stay literal strings in the source.
  `tools/check-ipc.js` finds handlers by that literal pattern and matches them to the preload
  allowlist in `electron/preload.js`.
- Generated helper scripts kept as JavaScript template strings (`desktop-presence-native.js`) must
  contain no backslash, no backtick and no `${` (the same rule as `awareness-focus-watch.js` in
  services-a). JSON quote and backslash characters inside such a script are made from character
  codes 34 and 92.
- No telemetry. Network use is limited to: `voice-beta-manager.js` (the engine on `127.0.0.1` and the
  Jarvis Cloud gateway, only when the user picked Cloud) and `media-browser.js` (through
  `media-finder.js`, which searches the public video site when the user asks for media).
  `static-server.js` serves only on whatever socket main.js binds (`127.0.0.1`).
- Child processes are always started with an argument array (no shell) and `windowsHide: true`.

Acceptance: each module passes its listed tests unchanged, and the whole suite
(`node --test "tests/node/*.test.js"`) stays green, as does `node tools/check-ipc.js`.

A note on "test-visible members": existing tests (written before this clean-room work) and main.js
reach members whose names begin with `_`, or plain fields. They are listed per module. They are part
of the contract only because those callers must keep working; give them the stated meaning.

## Dependency map

Arrows read "uses". Modules outside this group are in brackets; they stay as they are.

```
push-to-talk-keys  <- [push-to-talk.js]
python-runtime     -> [platform: current, python-dirs (pythonStateDirs, insideAppBundle)]
voice-runtime      -> python-runtime.venvLaunch, [platform/paths.venvPython], [platform/engine-support.voiceEngineBlock]
computer-runtime   -> python-runtime.venvLaunch, [process-tree.killTreePosix]
static-server      -> [path-guard.isInside]
chat-store         -> fs only
launch-at-login    -> [platform.osName], [platform/login-item.loginItemAdapter]
media-browser      -> [media-finder: createMediaFinder, isAllowedExternal, PLATFORM_NAMES], electron.shell (lazy), electron.ipcMain (lazy)
desktop-manager    -> electron, [platform.current], [linux-desktop], [screen-shots], [look-sign], [platform/permissions], [area-select] (lazy), [main/ipc/index] (lazy)
computer-overlay   -> python-runtime.pythonSpawnEnv, computer-runtime (default runtime), [look-sign], [platform/hud.hudRoute], [overlay-marks]
desktop-presence-native -> child_process.spawn, fs
desktop-presence   -> electron, desktop-presence-native.PresenceNative, [presence-placement], [platform/floating-windows], [platform/gnome-wallpaper], [app-window-prefs] (lazy)
voice-beta-manager -> voice-runtime, computer-runtime.killProcessTree, [key-store], [undo-key], [engine-auth], [approval-requests], [supervisor], [speech-languages], [voice-beta/* parts and shared], [problems], [local-only], [platform/shell-env], [download-folders], [platform/paths.pathKey]
```

Callers into the group from outside: `electron/main.js` (most), `electron/services/push-to-talk.js`,
`electron/services/addons/index.js`, `electron/services/engine-policy.js`,
`electron/services/teach/recorder.js`, `electron/services/mcp/stdio.js`,
`electron/services/voice-beta/shared.js`, `electron/services/voice-beta/screen.js`,
`electron/services/answer-cards` (through main.js), and many tests.

---

## 1. push-to-talk-keys (`electron/services/push-to-talk-keys.js`)

### Purpose

The list of keys the push-to-talk shortcut may use, their Windows virtual-key codes and labels, and
the rules that stop a shortcut from stealing something the user needs (typing, Ctrl+C, Alt+F4). A
system-wide hotkey swallows its key in every app, so a bad choice must be refused before it is
registered. Also the same shortcut spelled for the Linux GlobalShortcuts portal. Pure data and
functions; no Electron, no I/O.

### Public API

| Export | Kind | Meaning |
|---|---|---|
| `KEYS` | frozen object | `code -> { vk, label, kind, scan }`, keyed by `KeyboardEvent.code` |
| `DEFAULT_SHORTCUT` | frozen `{ code: 'Backquote', mods: [] }` | the key under Esc, alone |
| `FALLBACK_SHORTCUT` | frozen `{ code: 'Space', mods: ['ctrl'] }` | used where the default key types a letter |
| `LEGACY_DEFAULT_SHORTCUT` | frozen `{ code: 'Space', mods: ['ctrl', 'alt'] }` | the default before 14 Nov; a saved file holding it means "never chosen" |
| `validateShortcut(input)` | function | see below |
| `sameShortcut(a, b)` | function | true when both are given, codes are equal and normalised modifier lists are equal |
| `xdgTrigger(shortcut)` | function | portal spelling, or `''` |
| `MESSAGES` | object | the four refusal texts below |

### The key table

`kind` is `'solo'` (may be used alone), `'nav'` (needs one modifier other than Shift) or `'type'`
(a key that types; needs two modifiers, at least one not Shift). `scan` is 0 except where noted.

| Codes | vk | label | kind |
|---|---|---|---|
| `KeyA` .. `KeyZ` | 0x41 + i | the capital letter | type |
| `Digit0` .. `Digit9` | 0x30 + i | the digit | type |
| `F1` .. `F24` | 0x70 + (n - 1) | `F<n>` | solo |
| `Pause` | 0x13 | `Pause` | solo |
| `ScrollLock` | 0x91 | `Scroll Lock` | solo |
| `Insert` | 0x2d | `Insert` | solo |
| `Space` | 0x20 | `Space` | nav |
| `Home` / `End` | 0x24 / 0x23 | same | nav |
| `PageUp` / `PageDown` | 0x21 / 0x22 | `Page Up` / `Page Down` | nav |
| `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight` | 0x26 / 0x28 / 0x25 / 0x27 | `Up` / `Down` / `Left` / `Right` | nav |
| `Numpad0` .. `Numpad9` | 0x60 + i | `Num <i>` | type |
| `NumpadMultiply` / `NumpadAdd` / `NumpadSubtract` / `NumpadDecimal` / `NumpadDivide` | 0x6a / 0x6b / 0x6d / 0x6e / 0x6f | `Num *` / `Num +` / `Num -` / `Num .` / `Num /` | type |
| `Backquote` | 0xc0 | `` ` `` | solo, scan 0x29 |
| `Minus` 0xbd `-`, `Equal` 0xbb `=`, `BracketLeft` 0xdb `[`, `BracketRight` 0xdd `]`, `Backslash` 0xdc `\`, `Semicolon` 0xba `;`, `Quote` 0xde `'`, `Comma` 0xbc `,`, `Period` 0xbe `.`, `Slash` 0xbf `/` | | | type |

No other code is in the table (no CapsLock, no Tab, no Escape, no Enter, no modifiers alone).

### `validateShortcut(input)`

Input `{ code, mods }` from the renderer. Modifier names are lower-cased, unknown ones dropped,
duplicates removed, and put in the order `ctrl, alt, shift, win`. Bits: alt 0x1, ctrl 0x2, shift
0x4, win 0x8.

1. Code not in `KEYS` -> `{ ok: false, code: 'bad_key', message: MESSAGES.bad_key }`.
2. `nav` key with no modifier other than Shift -> `needs_modifier`.
3. `type` key: no modifier other than Shift -> `needs_modifier`; otherwise fewer than two modifiers
   in total -> `needs_two`.
4. The id `mods.join('+') + '+' + code` (for example `alt+F4`) in the blocked set -> `blocked`. The
   blocked set (exported as `BLOCKED_SHORTCUTS`): `ctrl+F4`, `alt+F4`. Other Windows shortcuts never
   reach this step: `Tab` and `Delete` are not in the key table (`bad_key`) and `win+<letter>` is
   `needs_two`.
5. Otherwise `{ ok: true, shortcut: { code, mods, vk, scan, modBits, label } }`, where `label` is the
   modifier labels (`Ctrl`, `Alt`, `Shift`, `Win`) and the key label joined with `' + '`.

Exact messages:

- `bad_key`: `That key can’t be used as a shortcut. Try the key below Esc, or Ctrl + Space.` (the
  apostrophe is U+2019)
- `needs_modifier`: `Add Ctrl or Alt to this key, so normal typing keeps working.`
- `needs_two`: `Use two keys with this one (for example Ctrl + Alt + K), so your usual shortcuts keep working.`
- `blocked`: `Windows uses this shortcut. Pick a different one.`

### `xdgTrigger(shortcut)`

Modifiers map `ctrl -> CTRL`, `alt -> ALT`, `shift -> SHIFT`, `win | meta | super -> LOGO` (unknown
dropped; order as given, not normalised). Key names: `Space space`, `Backquote grave`, `Tab Tab`,
`Enter Return`, `Escape Escape`, `Backspace BackSpace`, `Delete Delete`, `Insert Insert`, `Home Home`,
`End End`, `PageUp Page_Up`, `PageDown Page_Down`, `ArrowLeft Left`, `ArrowRight Right`, `ArrowUp Up`,
`ArrowDown Down`, `Minus minus`, `Equal equal`, `BracketLeft bracketleft`, `BracketRight
bracketright`, `Backslash backslash`, `Semicolon semicolon`, `Quote apostrophe`, `Comma comma`,
`Period period`, `Slash slash`, `CapsLock Caps_Lock`, `Pause Pause`, `ScrollLock Scroll_Lock`;
`KeyX -> x` (lower case), `DigitN -> N`, `F1..F24` unchanged, `NumpadN -> KP_N`. Anything else ->
`''` (the desktop then lets the user pick keys). Result: modifiers then key, joined with `+`, for
example `CTRL+ALT+space`.

### Callers

- `electron/services/push-to-talk.js`: `DEFAULT_SHORTCUT`, `FALLBACK_SHORTCUT`,
  `LEGACY_DEFAULT_SHORTCUT`, `validateShortcut`, `sameShortcut`, `xdgTrigger`.

### Tests

- `tests/node/push-to-talk-linux.test.js` (portal spelling, defaults).
- `tests/node/cleanroom-sb-push-to-talk-keys.test.js` (new).

---

## 2. python-runtime (`electron/services/python-runtime.js`)

### Purpose

Every bundled venv (`voice-runtime/venv`, `computer-runtime/venv`) is built on one shipped CPython
(`python-runtime/python`). A venv's `pyvenv.cfg` stores the interpreter folder (`home`) as an
absolute path from the build machine, so it must be pointed at the installed copy. When that cannot
be written, the venv is started another way so the app never depends on writing into its own
install folder. No Electron.

### Public API

| Export | Signature | Meaning |
|---|---|---|
| `venvLaunch(venvRoot, label)` | -> `{ python, env, mode, venvPython, problem }` | how to start that venv's Python |
| `pythonSpawnEnv(baseEnv, launch, { desc } = {})` | -> env object | the environment to spawn with |
| `standInVenv(venvRoot, home, { base } = {})` | -> path of stand-in python, or throws | Linux / macOS stand-in venv |
| `standInBase(env = process.env, desc = current())` | -> folder | where stand-ins live |

Whether this is Windows is decided **at load** from the OS (the one allowlisted line).

### Locations

- Python runtime root: the first of `<process.resourcesPath>/python-runtime` (only when
  `process.resourcesPath` is set) and `<repo>/python-runtime` that contains a `python` folder.
- Interpreter folder (`home`): Windows `<root>/python`; elsewhere `<root>/python/bin`.
- `venvPython`: Windows `<venvRoot>/venv/Scripts/python.exe`; elsewhere `<venvRoot>/venv/bin/python`.

### Pointing `pyvenv.cfg` at the interpreter

Read `<venvRoot>/venv/pyvenv.cfg` as UTF-8. No interpreter folder or unreadable file: `broken`. A
line `home = <path>` (any spacing) whose path equals `home` (case-insensitive on Windows, exact
elsewhere, after resolving) means `ok` with no write. Otherwise replace that one line with
`home = <home>` (or prepend it when absent) and write the file back as UTF-8 (a path holding `$&`,
`$'` or non-English letters must be written literally). Write success: log
`[<label>] pyvenv.cfg home → <home>` and `ok`. Write failure: warn
`[<label>] pyvenv.cfg could not be written (<code or message>).` and `readonly`.

### `venvLaunch` on Windows

The result always carries `venvPython`. `none(problem)` below means
`{ python: null, env: {}, mode: null, venvPython, problem }`.

1. `venvPython` missing -> `none('<venvPython> not found')`.
2. No interpreter folder, or `<home>/python.exe` missing ->
   `none('bundled Python (python-runtime) not found')`.
3. A launcher fallback remembered for this venv (key: resolved `venvRoot`, lower case) -> a copy of it
   (a fresh `env` object each time).
4. Point `pyvenv.cfg`: `ok` -> `{ python: venvPython, env: {}, mode: 'venv', venvPython, problem: null }`;
   `broken` -> `none('<venvRoot>/venv/pyvenv.cfg could not be read')`; `readonly` -> the launcher
   mode: `{ python: <home>/python.exe, env: { __PYVENV_LAUNCHER__: venvPython }, mode: 'launcher',
   venvPython, problem: null }`, remembered for the rest of the process (no new write attempt and no
   new log line on the next call) and warned once:
   `[<label>] Install folder is not writable — the venv runs straight from the bundled Python (__PYVENV_LAUNCHER__).`

### `venvLaunch` on Linux and macOS

1. No interpreter folder -> `none('bundled Python (python-runtime) not found')`.
2. When `venvPython` exists (following links), the venv is not inside a macOS app bundle
   (`insideAppBundle(venvRoot)`) and pointing `pyvenv.cfg` gives `ok` -> mode `venv` as above.
3. A remembered stand-in for this venv (key: resolved `venvRoot`) -> a copy with `env: {}`.
4. Otherwise build a stand-in (`standInVenv(venvRoot, home)`), remember it, log
   `[<label>] using a stand-in venv at <dir>`, return `{ python, env: {}, mode: 'standin', venvPython,
   problem: null }`. A throw -> `none('the Python environment could not be set up (<code or message>)')`.

### `standInVenv(venvRoot, home, { base = standInBase() })`

The interpreter is the first of `<home>/python3`, `<home>/python` that exists, else throw
`no interpreter in <home>`. `<venvRoot>/venv/lib` must exist, else throw `<lib> is missing`. The
stand-in folder is `<base>/<basename of resolved venvRoot>-<first 8 hex of sha256(resolved venvRoot)>`
(one per installed copy). Inside: `bin/python` a symlink to the interpreter, `lib` a symlink to the
venv's lib (each replaced only when it points elsewhere), and `pyvenv.cfg` with exactly
`home = <home>\ninclude-system-site-packages = false\n` (rewritten only when different). Returns
`<dir>/bin/python`.

`standInBase(env, desc)` is `pythonStateDirs({ desc, env, home: os.homedir() }).venvs` (Linux:
`$XDG_STATE_HOME/jarvis/venvs` or `~/.local/state/jarvis/venvs`; macOS under `~/Library`).

### `pythonSpawnEnv(baseEnv, launch, { desc = current() })`

A copy of `baseEnv` without any `__PYVENV_LAUNCHER__`; when `pythonStateDirs(...).pycache` is set
(macOS) and the copy has no `PYTHONPYCACHEPREFIX`, set it; then `launch.env` laid on top. On Windows
and Linux the result is exactly `baseEnv` minus the old launcher variable plus `launch.env`.

### Callers

- `electron/main.js`: `venvLaunch(<resources>/voice-runtime, 'Voice Runtime')` and `pythonSpawnEnv`
  for a one-off engine helper spawn.
- `voice-runtime.js`, `computer-runtime.js`: `venvLaunch`.
- `computer-overlay.js`, `voice-beta/shared.js` (`engineLaunch`), `addons/index.js`: `pythonSpawnEnv`.

### Tests

- `tests/node/python-standin.test.js` (stand-in, POSIX only), `tests/node/macos-desktop.test.js`
  ("pythonSpawnEnv: macOS sends bytecode to the cache folder…", "Python write locations…").
- `tests/node/cleanroom-sb-python-runtime.test.js` (new; Windows modes with a fake runtime folder).

---

## 3. voice-runtime (`electron/services/voice-runtime.js`)

### Purpose

Says which Python runs the voice engine (`jarvis-voice/server.py`, a Pipecat pipeline) and where the
script is, and whether the installer shipped compiled bytecode for it. No Electron.

### Public API

| Export | Returns |
|---|---|
| `resolveLaunch()` | `{ python, env, mode, venvPython, problem }` (`python` null = not found, reason in `problem`) |
| `resolvePython()` | `resolveLaunch().python` |
| `resolveServerScript()` | path or null |
| `findVoiceRuntimeRoot()` | path or null |
| `readShippedBytecode(root)` | `{ cacheTag, compiled }` or null |
| `describeRuntime()` | `{ ok, python, env, launchMode, server, root, bytecode, missing }` |

### Resolution

- Runtime root: the first existing of `<resourcesPath>/voice-runtime` (when `process.resourcesPath`
  is set) and `<repo>/voice-runtime`.
- `resolveLaunch()`, in order:
  1. `JARVIS_VOICE_PYTHON` set and the file exists -> `{ python: it, env: {}, mode: 'override',
     venvPython: it, problem: null }`.
  2. `voiceEngineBlock()` (platform/engine-support; the voice packages do not run on macOS 13)
     returns a reason -> `{ python: null, env: {}, mode: null, venvPython: null, problem: reason }`.
  3. Root found and `venvLaunch(root, 'Voice Runtime')` gives a python -> that result.
  4. Problem so far: the venv's problem, or `voice-runtime folder not found`.
  5. A packaged app (`process.resourcesPath` set and not `process.defaultApp`) -> null python with
     that problem.
  6. Development only: the Voice Lab venv, the first existing of `<repo>/../voice-lab/<venvPython('.venv')>`
     and `<repo>/voice-lab/<venvPython('.venv')>` (`platform/paths.venvPython`) -> `{ python, env: {},
     mode: 'lab', venvPython: python, problem: null }`; else null python with the problem.
- `resolveServerScript()`: the first existing of `<resourcesPath>/jarvis-voice/server.py` and
  `<repo>/jarvis-voice/server.py`.

### `readShippedBytecode(root)`

Null unless all hold: `<root>/bytecode.json` parses; `format === 1`; `invalidation ===
'unchecked-hash'`; `Number(compiled) > 0`; `<root>/venv/pyvenv.cfg` readable with a line
`version = X.Y…` or `version_info = X.Y…` (multiline, start of line); and `cacheTag ===
'cpython-' + X + Y`. Then `{ cacheTag, compiled: Number(compiled) }`.

### `describeRuntime()`

`missing` collects, in this order:

- No python: `Python (voice-runtime): <problem or 'bundled venv not found'>. Run \`npm run
  engines:setup\`, or set JARVIS_VOICE_PYTHON. In dev these were also checked: <lab candidates
  joined with ' | '>` (backticks are literal characters in the message).
- No server: `server.py: jarvis-voice/server.py not found.`

`bytecode` is `readShippedBytecode(root)` only when python is set, the root is known, and the
launch's `venvPython` lies strictly inside the root (an override Python elsewhere gets null; in
`launcher` mode the venv path, not the interpreter, decides). `ok` is `missing.length === 0`.
`env` and `launchMode` come from the launch.

### Callers

- `voice-beta-manager.js`: default `describeRuntime` (constructor option overrides it).
- `addons/index.js`: `resolveLaunch`, `findVoiceRuntimeRoot`. `engine-policy.js`: the module.
  `teach/recorder.js`: `describeRuntime()`.
- `tests/node/command-rules.test.js`, `tests/node/identity-bench.test.js`: `resolveLaunch()` to find
  a real Python (they skip when none).

### Tests

- `tests/node/cleanroom-sb-voice-runtime.test.js` (new).

---

## 4. computer-runtime (`electron/services/computer-runtime.js`)

### Purpose

Which Python runs the on-screen HUD (`jarvis-computer/overlay_hud.py`), and the one helper that kills
an engine's whole process tree. No Electron.

### Public API

| Export | Meaning |
|---|---|
| `resolveLaunch()` | `{ python, env, mode, problem }` |
| `resolveOverlayScript()` | path or null |
| `killProcessTree(pid, { sync = false } = {})` | -> boolean |

- Runtime root: first existing of `<resourcesPath>/computer-runtime`, `<repo>/computer-runtime`.
- `resolveLaunch()`: `JARVIS_COMPUTER_PYTHON` set and existing -> `{ python: it, env: {}, mode:
  'override', problem: null }`; root found and `venvLaunch(root, 'Computer Runtime')` gives a python
  -> that result; else `{ python: null, env: {}, mode: null, problem: <venv problem or 'computer-runtime
  folder not found'> }`.
- `resolveOverlayScript()`: first existing of `<resourcesPath>/jarvis-computer/overlay_hud.py`,
  `<repo>/jarvis-computer/overlay_hud.py`.

### `killProcessTree`

Why the tree: a venv's `Scripts/python.exe` is a launcher that starts the real interpreter as a
child, so killing only the spawned pid leaves the real Python (which may hold the mouse, keyboard and
agent) running after the app quits.

- Falsy pid -> false.
- Windows (decided at load, the one allowlisted line): `taskkill /PID <pid> /T /F`, argument array,
  `stdio: 'ignore'`, `windowsHide: true`. `sync: true` uses `execFileSync` with a 5000 ms timeout (the
  quit path, where async work never runs); otherwise `spawn` with an `'error'` listener that ignores
  errors. `child_process` is required at call time.
- Elsewhere: `require('./process-tree').killTreePosix(pid)`; its false -> false.
- Any throw -> false (the process is usually already gone). Otherwise true.

### Callers

- `computer-overlay.js` (default runtime: `resolveLaunch`, `resolveOverlayScript`, `killProcessTree`).
- `voice-beta-manager.js`, `teach/recorder.js`, `mcp/stdio.js` (`killProcessTree`).

### Tests

- `tests/node/computer-runtime-lock.test.js` (the runtime's install lock, not this module's code).
- `tests/node/cleanroom-sb-computer-runtime.test.js` (new).

---

## 5. static-server (`electron/services/static-server.js`)

### Purpose

The request handler of the packaged app's local HTTP server. It serves the whole built page
(`dist/next/index.html` and its files), so a bug here is a blank window for every user. No Electron.

### Public API

`createStaticHandler({ distPath })` -> `(req, res) => void`, a Node `http` request listener.

### Behaviour, per request

1. URL: `decodeURIComponent(req.url)`; on failure log
   `[Production Server] Failed to decode URL:` and keep the raw URL. Cut at the first `?`.
2. File path: `path.join(distPath, <that path>)`. When it is not inside `distPath`
   (`path-guard.isInside(distPath, file)`; the root itself counts as inside) -> `403`, body
   `Forbidden`.
3. Content type by lower-cased extension:

   | Ext | Type | Ext | Type |
   |---|---|---|---|
   | `.html` | `text/html` | `.mp3` | `audio/mpeg` |
   | `.js`, `.mjs` | `application/javascript` | `.mp4` | `video/mp4` |
   | `.css` | `text/css` | `.woff` | `font/woff` |
   | `.json` | `application/json` | `.woff2` | `font/woff2` |
   | `.png` | `image/png` | `.ttf` | `font/ttf` |
   | `.jpg` | `image/jpeg` | `.ico` | `image/x-icon` |
   | `.gif` | `image/gif` | `.wasm` | `application/wasm` |
   | `.svg` | `image/svg+xml` | `.task` | `application/octet-stream` |
   | `.wav` | `audio/wav` | other | `application/octet-stream` |

   (`.mjs` matters: the map worker is an ES module and the browser refuses it under another type.
   `.wasm` must be exact for streaming compile.)
4. `fs.stat`: `ENOENT` -> `404` `Not Found`; another error -> `500` `Server Error: <code>`. Not a
   regular file (a folder, including `/`) -> `404` `Not Found`. There is no fallback to `index.html`
   (the page has no routes of its own).
5. Media (`video/*` or `audio/*`) with a `Range` header: only `bytes=<start>-[<end>]` (trimmed) with
   safe integers and `0 <= start <= end < size` is served (no `end` means `size - 1`); anything else
   (`bytes=abc-`, `bytes=5-2`, `bytes=-500`, start past the end) -> `416` with
   `Content-Range: bytes */<size>` and an empty body. A valid range -> `206` with `Content-Range: bytes
   <start>-<end>/<size>`, `Accept-Ranges: bytes`, `Content-Length: <end-start+1>`, `Content-Type`, and
   those bytes streamed. A `Range` header on a non-media file is ignored.
6. Media without `Range` -> `200` with `Content-Type`, `Content-Length: <size>`, `Accept-Ranges:
   bytes`, streamed (never read whole into memory).
7. Any other file -> weak validator `W/"<size hex>-<floor(mtimeMs) hex>"`. Headers `Content-Type`,
   `ETag`, `Cache-Control: no-cache` (every file revalidates; nothing is cached for good, because the
   page is served from the same address on every launch and an old `index.html` would point at asset
   names that no longer exist). `If-None-Match` equal to the tag -> `304` with those headers and no
   body. Else `200` with `Content-Length` and the file streamed.
8. Every stream gets an `'error'` listener: log `[Production Server] Stream failed:` with the path and
   code, then `res.destroy()`. An unreadable file must never become an uncaught exception, and the
   server stays up.

### Security

Only files inside `distPath` are served; encoded traversal (`%2e%2e`, `..%2f`) is decoded before the
check. main.js binds the server to `127.0.0.1` only and puts its own `/__api/` bridge in front.

### Callers

- `electron/main.js` `startStaticServer()`: `createStaticHandler({ distPath: DIST_DIR })`, wrapped by
  the api bridge, on `http.createServer`, listening on `127.0.0.1` with a list of preferred ports.

### Tests

- `tests/node/static-server-pages.test.js` (4), `tests/node/static-server-range.test.js` (3).
- `tests/node/cleanroom-sb-static-server.test.js` (new).

---

## 6. chat-store (`electron/services/chat-store.js`)

### Purpose

The chat history file (`<userData>/chats.json`). The list grows to megabytes, so saves are async,
atomic (temp file then rename), coalesced (only the newest waiting snapshot is written), one chat at
a time can be upserted with a debounce, the file is capped (older chats move to an archive, never
deleted), and an unreadable file is moved aside, never thrown away. No Electron.

### Public API

| Export | Meaning |
|---|---|
| `createChatStore(opts)` | the store (below) |
| `looksLikeJsonArray(text)` | first non-whitespace character (space, LF, CR, tab, BOM skipped) is `[`; false for non-strings and blank text |
| `parseChatsText(text)` | `JSON.parse`; a JSON string inside is parsed again (double-encoded file); array -> it, else null; throws on bad JSON |
| `splitForLimit(list, { maxChats, maxBytes })` | `{ keep, archive, text }` |
| `archivePathFor(file)` | `file` with a trailing `.json` (any case) removed, plus `-archive.jsonl` |
| `MAX_CHATS` | `500` |
| `MAX_BYTES` | `5 * 1024 * 1024` (characters of JSON text) |

`createChatStore({ getFilePath, logger = console, maxChats = MAX_CHATS, maxBytes = MAX_BYTES,
debounceMs = 1500, getArchivePath = null })`. `getFilePath` must be a function, else throw
`createChatStore: getFilePath is required`. The file path is read again on every operation (the
profile can change). Archive path: `getArchivePath()` when given, else `archivePathFor(getFilePath())`.

The store object: `save`, `upsert`, `load`, `flushSync`, `archivePath`, `forget`, `idle`.

### `splitForLimit`

`text = JSON.stringify(list)`. Under both limits (`length <= maxChats` and `text.length <=
maxBytes`) -> `{ keep: list (same array), archive: [], text }`. Otherwise drop chats oldest first by
`timestamp` (a non-finite or missing timestamp counts as 0; ties: the later index goes first), one
at a time, subtracting each chat's `JSON.stringify(chat).length + 1` from the running size, until both
limits hold or one chat is left (the newest always stays, whatever its size). `keep` keeps the
original order; `archive` is sorted oldest first; `text` is the JSON of `keep`.

### `save(chats)` -> Promise<boolean>

Accepts the array or its JSON text. Refusals resolve `false`, write nothing and warn:

- a string that does not look like an array: `[Chats] Refusing to save: payload is not a JSON list.`
- a string that does not parse to an array: `[Chats] Refusing to save: payload is not valid JSON.`
- anything else that is not an array: `[Chats] Refusing to save: payload is not a list.`

A whole list cancels any waiting upsert debounce, then commits (below). Resolves true once the newest
snapshot reached the disk, false when its write failed.

### Commit (shared by save and upsert)

1. `splitForLimit`. A serialisation error -> warn `[Chats] Could not serialize chats:`, settle
   waiting upserts with false, resolve false.
2. Something to archive: append one JSON line per archived chat (each followed by `\n`) to the archive
   file **synchronously, before** the shorter file replaces the old one (a crash between leaves a chat
   in both places, never in neither). Warn `[Chats] <n> older chats moved to <archive> (limit
   <maxChats> chats / <maxBytes> bytes).` If the append fails, warn `[Chats] Could not write the chat
   archive; the file keeps every chat:` and keep the whole list.
3. The kept list becomes the in-memory list for this file path; its text becomes the newest pending
   snapshot with the next sequence number.
4. Drain: one writer at a time; while a write runs only the newest pending snapshot waits. Each write:
   write `<file>.tmp` (UTF-8), skip the rename (and delete the temp) when a synchronous flush already
   wrote a newer snapshot, else rename onto the file, retrying `EPERM`, `EACCES`, `EBUSY` up to 4 more
   times with waits of 40, 80, 120, 160 ms. Rename still failing: warn
   `[Chats] Atomic replace failed (<code>); writing in place.`, write the file directly, delete the
   temp. A failed write warns `[Chats] Could not save chats:` and makes the result false.
5. Upserts waiting on this commit resolve with the same result.

The file format is unchanged from older versions: one JSON array (compact), so older app versions read it.

### `upsert(chat)` -> Promise<boolean>

Refuses (warn `[Chats] Refusing to save: not a chat.`, resolve false) unless `chat` is a non-array
object whose `id` is a number or a non-empty string. Gets the in-memory list for the current file
(reading the file once if needed; concurrent upserts share one read). A read error other than
"missing" -> warn `[Chats] Could not read chats before saving one:`, resolve false. Then: an entry
with the same `id` is replaced by `{ ...old, ...chat }` (old fields kept); otherwise the chat is put
first. The debounce timer restarts (`debounceMs`, unref'd); when it fires, the in-memory list is
committed. The promise resolves when that write finished (true / false).

### `load()` -> Promise<array | null>

The in-memory list (a copy) when it belongs to the current file path. Otherwise read the file:
missing -> null; other read errors throw. Contents that do not parse to an array: rename the file to
`<file>.corrupt-<Date.now()>` (warn `[Chats] chats.json unreadable (<reason>); keeping it as
<aside>.`), then try `<file>.tmp` and `<file>.quit.tmp`; the first that parses to an array is
returned (warn `[Chats] Recovered <n> chats from <candidate>.`); else `[]`. A list read is kept in
memory.

### `flushSync()` -> boolean

For quit. A waiting upsert debounce is committed now without draining. If nothing is pending ->
false. Otherwise the newest pending text is written to `<file>.quit.tmp` and renamed onto the file
(falling back to a direct write and deleting the temp); that snapshot's sequence number is recorded so
an older async write finishing later is discarded. Waiting upserts resolve true; on failure warn
`[Chats] Final save failed:`, they resolve false and the result is false.

### `forget()`, `idle()`, `archivePath()`

- `forget()`: cancel the debounce, settle waiting upserts with false, drop the in-memory list and the
  pending snapshot (the next read goes to the file). Used by "delete my data".
- `idle()`: a promise that resolves when no write is running.
- `archivePath()`: the archive path in use.

### Callers

- `electron/main.js`: `createChatStore({ getFilePath: paths.getChatsPath })`; IPC `load-chats` ->
  `load()`; `save-chats` -> `save()` (main refuses non-array non-string first with `bad_chats`, maps
  `false` to `write_failed`); `chats:upsert` -> `upsert()`; quit -> `idle()` then `flushSync()`;
  delete-my-data -> `forget()`; diagnostics / memory features -> `load()`.

### Tests

- `tests/node/chat-store.test.js` (9).
- `tests/node/cleanroom-sb-chat-store.test.js` (new).

---

## 7. launch-at-login (`electron/services/launch-at-login.js`)

### Purpose

"Start at sign-in" (Settings > Startup), default off, and the quiet start that follows: when the
system started Jarvis at sign-in, the main window stays hidden and only the floating window shows.
The system's own state is the truth (Task Manager / Settings > Startup apps on Windows, the autostart
file on Linux, the login item on macOS); Jarvis never switches itself back on. In development the
switch is only remembered in a file and the system is never touched.

### Public API

| Export | Meaning |
|---|---|
| `QUIET_LAUNCH_ARG` | `'--jarvis-startup'` |
| `isQuietLaunch(argv, { simulate, openedAtLogin = false } = {})` | true when argv includes the argument, or `openedAtLogin === true`, or `simulate === '1'` |
| `LaunchAtLogin` | class below |
| `QUIET_DEFAULTS` | frozen `{ freshBootUptimeS: 180, minFreshMs: 15000, minLateMs: 4000, maxFreshMs: 90000, maxLateMs: 30000, sampleMs: 2000, calmBusy: 0.5, calmSamples: 2 }` |
| `cpuBusy(before, after)` | 0..1 |
| `waitForQuietMoment(opts)` | `{ promise, release }` |

### `new LaunchAtLogin({ app, userDataDir, isPackaged, platform = <node platform>, execPath = process.execPath, log = console, autostartDir, env = process.env })`

`platform` is a Node platform string (`'win32' | 'linux' | 'darwin' | …`); the default is the one
allowlisted OS read. Fields used by callers / tests: `app`, `isPackaged` (boolean), `platform`,
`execPath`, `log`, `devFile = <userDataDir>/launch-at-login.dev.json`, `ipcRegistered`,
`autostartFile = <autostartDir or ($XDG_CONFIG_HOME or ~/.config)/autostart>/jarvis.desktop`,
`linuxTarget = env.APPIMAGE || execPath`, `loginItem = loginItemAdapter({ app, desc: { os:
osName(platform) } })` (an object with `read()` -> `{ registered, willLaunch } | null` and
`write(on)` on macOS; null elsewhere).

Methods:

- `supported()`: `win32`, `linux`, or a login-item adapter exists.
- `itemOptions()`: `{ path: '"' + execPath + '"', args: ['--jarvis-startup'] }`. The path is quoted
  (an unquoted path with a space is a known Windows hazard) and the same object shape is used for set
  and get, or Electron cannot match the entry.
- `autostartEntry()`: lines `[Desktop Entry]`, `Type=Application`, `Name=Jarvis`, `Comment=Jarvis
  desktop assistant`, `Exec="<linuxTarget>" --jarvis-startup`, `Icon=jarvis`, `Terminal=false`,
  `X-GNOME-Autostart-enabled=true`, then a final empty line (joined with `\n`, so the text ends with
  `\n`). Inside the quotes, each `"`, `` ` ``, `$` and `\` is preceded by a backslash.
- `getState()` -> `{ supported, enabled, blockedBySystem, dev, error? }`:
  - not supported -> all false;
  - not packaged -> `{ supported: true, enabled: <dev file enabled === true>, blockedBySystem: false,
    dev: true }` (a missing or bad file is false);
  - packaged: read the system (below); null -> `{ supported: true, enabled: false, blockedBySystem:
    false, dev: false, error: 'read' }`; else `enabled = registered && willLaunch`, `blockedBySystem =
    registered && !willLaunch`, `dev: false`.
- System read: macOS adapter `read()`. Linux: read the autostart file; `ENOENT` -> `{ registered:
  false, willLaunch: false }`, other errors -> null; present -> registered, and `willLaunch` unless a
  line `Hidden=true` or `X-GNOME-Autostart-enabled=false` (case-insensitive, spaces allowed) is in it.
  Windows: `app.getLoginItemSettings(itemOptions())` -> `registered = openAtLogin === true`,
  `willLaunch = executableWillLaunchAtLogin === true`; a throw -> warn `[Startup] Windows startup
  entry could not be read:` and null.
- `setEnabled(on)` -> `{ ok, code?, state }`:
  - not a boolean -> `{ ok: false, code: 'invalid', state }`; unsupported -> `code: 'unsupported'`;
  - not packaged: write `{ "enabled": on }` (pretty, 2 spaces) to the dev file (creating the folder;
    a failure only warns `[Startup] (dev) preference was not saved:`), log `[Startup] (dev) Start at
    sign-in ON|OFF — nothing was written to the system.` (the same words on every OS), return ok;
  - Linux: on -> create the folder and write `autostartEntry()`; off -> remove the file (no error if
    absent). A failure -> warn `[Startup] autostart entry not written:`, `code: 'system'`. Else log
    `[Startup] Start at sign-in ON|OFF (<file>).`, ok;
  - macOS adapter: `write(on)`; a throw -> warn `[Startup] login item was not written:`, `system`.
    Then read the state; it fails only when `enabled !== on` and not (`on` and `blockedBySystem`)
    (waiting for the user's approval in System Settings is not a failure): warn `[Startup] Login item
    is still ON|OFF after writing (asked for ON|OFF).`, `system`. Else log `[Startup] Start at sign-in
    ON|OFF` plus ` (waiting for approval in System Settings > General > Login Items)` when blocked;
  - Windows: `app.setLoginItemSettings({ openAtLogin: on, ...itemOptions() })` (turning on also
    clears a "disabled in Task Manager" mark, because the user asked here). A throw -> warn
    `[Startup] Windows startup entry was not written:`, `system`. Read back; `enabled !== on` -> warn
    `[Startup] State is still ON|OFF after writing (asked for ON|OFF).`, `system`. Else log
    `[Startup] Start with Windows ON|OFF.`, ok.
- `registerIpc(ipcMain)`: once per instance: `startup:get-state` -> `getState()`;
  `startup:set-enabled` `(event, on)` -> `setEnabled(on)`.

### `cpuBusy(before, after)`

Two `os.cpus()` samples. Over the common number of cores: per core `idle = after.idle - before.idle`
and `all = Δuser + Δnice + Δsys + Δirq + idle`; cores with `all <= 0` are skipped; busy is `(Σall -
Σidle) / Σall`, clamped to 0..1; 0 when nothing counted.

### `waitForQuietMoment({ cpus, uptimeS, isOnline, now, setTimer, clearTimer, options } = {})`

Defaults: `os.cpus`, `os.uptime`, always online, `Date.now`, `setTimeout`, `clearTimeout`;
`options` override `QUIET_DEFAULTS`. Fresh boot when uptime `< freshBootUptimeS` (an uptime read that
throws counts as fresh). `min`/`max` are the fresh or late values. One CPU sample is taken at start;
then every `sampleMs` a tick: busy from the previous and this sample (null when either is missing or
threw), online read (a throw counts as online), the calm counter grows when busy is null or `<=
calmBusy`, else resets to 0. A tick finishes with `calm` when elapsed `>= min`, calm count `>=
calmSamples` and online; else with `max-wait` when elapsed `>= max`; else schedules the next tick.
`release()` finishes at once with `released`. Only the first finish counts; finishing clears the
timer. The promise resolves `{ reason, waitedMs, busy: <last busy or null>, online: <last online or
null> }`. Extra options (main.js passes `log`) are ignored.

### Callers

- `electron/main.js`: `new LaunchAtLogin({ app, userDataDir, isPackaged: app.isPackaged, log:
  console })`, `registerIpc(ipcMain)`, `getState()` and `setEnabled(false)` (delete-my-data);
  `isQuietLaunch(process.argv, { simulate: process.env.JARVIS_SIMULATE_STARTUP, openedAtLogin })`;
  `waitForQuietMoment({ log: console })` before loading the page on a quiet start, `release()` when
  the user opens Jarvis.
- Renderer: `startup:get-state`, `startup:set-enabled`.

### Tests

- `tests/node/linux-desktop.test.js` ("start at sign-in on Linux writes and removes an autostart
  entry"), `tests/node/macos-desktop.test.js` (three LaunchAtLogin / quiet tests),
  `tests/node/presence-prefs.test.js` (isQuietLaunch, waitForQuietMoment).
- `tests/node/cleanroom-sb-launch-at-login.test.js` (new).

---

## 8. media-browser (`electron/services/media-browser.js`)

### Purpose

"Play a song / video" (voice or chat tool `play_media`) opens the right video's own page in the
user's default browser, and voice commands (pause, play, next, previous) control whatever plays,
through the system's media sessions. Jarvis has no player of its own (removed 6 Nov 2026).

### Public API

| Export | Meaning |
|---|---|
| `createMediaBrowser({ isFaceLocked, fetchImpl, openExternal, mediaControl, log } = {})` | `{ register, play, control }` |
| `runMediaControl(action, hint = '')` | -> Promise of an answer (never rejects) |
| `runMediaControlLinux(action, hint = '', run = execFile)` | Linux answer |
| `buildSmtcScript(action, hint = '')` | the Windows script text |

Actions: `pause`, `resume`, `next`, `previous`, `quiet` (pause everything that plays). Answer shape
for all paths: `{ ok, action, title?, app?, already?: 'paused' | 'playing', paused?: number, reason?:
'none' | 'unsupported' | 'error' | 'timeout', error? }`.

### `runMediaControl(action, hint)`

OS read at call time: Linux -> `runMediaControlLinux(action, hint)` (a rejection becomes `{ ok:
false, action, reason: 'error', error }`); not Windows -> `{ ok: false, action, reason: 'unsupported'
}`. Windows: build the script (an unknown action -> `{ ok: false, action, reason: 'error', error:
'Unknown media action "<action>"' }`), spawn
`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (`SystemRoot`, else `windir`, else
`C:\Windows`) with `-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <base64 of the
script as UTF-16LE>`, stdout piped, stdin and stderr ignored. After 9000 ms the child is killed and
the answer is `reason: 'timeout'`. On close the last non-empty stdout line (BOM stripped) is parsed as
the answer; unparsable -> `reason: 'error', error: 'no answer from media control'`. A spawn throw or
child `'error'` -> `reason: 'error'` with its message. Only the first outcome counts.

### The Windows script (`buildSmtcScript`)

Throws `Unknown media action "<action>"` for anything outside the five actions. The hint is cut to 200
characters and embedded only as base64 of its UTF-8 bytes, and the action only from the fixed set, so
no outside text is ever placed in the script as code. The script (Windows PowerShell 5.1, UTF-8
output, stop on errors) uses the WinRT `GlobalSystemMediaTransportControlsSessionManager`:

- Each async WinRT call is awaited with a 4000 ms limit (else `media API timeout`).
- It lists every session with its app id, title (media properties; '' when unreadable), playback
  status, whether it is the system's current session, and whether it matches the hint: both the hint
  and the title, lower-cased with everything but letters and digits removed, are at least 4 long and
  one contains the other.
- `quiet`: pause every playing session; print `{ ok: true, action, paused: <count> }`.
- No sessions: `{ ok: false, action, reason: 'none' }`.
- `pause`: target = first playing that matches the hint, else the playing current one, else any
  playing; none -> `{ ok: true, action, already: 'paused' }`; else try pause.
- `resume`: something already playing -> `{ ok: true, action, already: 'playing', title, app }` of
  the first playing; else target among paused (hint, current, any); none -> `reason: 'none'`; else try
  play.
- `next` / `previous`: target = hint match among all, else first playing, else current, else first;
  skip; then poll the title every 250 ms up to 12 times and report the new title when it changes.
- Result `{ ok: <try succeeded>, action, title, app }`. Any exception -> `{ ok: false, action, reason:
  'error', error: <message> }`. Every answer is one compact JSON line.

### Linux (`runMediaControlLinux`)

MPRIS through the `playerctl` command, fixed arguments, no shell, each call with a 4000 ms timeout
(`run(file, args, { timeout }, callback)`; a call result is `{ code, missing, out }` where `missing`
is an `ENOENT` error).

- Unknown action -> `{ ok: false, action, reason: 'error', error: 'Unknown media action "<a>"' }`.
- `playerctl --list-all`; missing -> `{ ok: false, action, reason: 'unsupported', error: 'playerctl
  is not installed' }`. Players = non-empty trimmed lines.
- `quiet`: for each player, `-p <name> status` = `Playing` and `-p <name> pause` exit 0 -> count;
  `{ ok: true, action, paused }`.
- No players -> `reason: 'none'`.
- For each player read `status` and `metadata title`. Target: a player whose title (lower case)
  contains the hint (lower case, cut to 200) or is contained in it, else the first `Playing`, else the
  first `Paused`, else the first.
- `pause` and target not playing -> `{ ok: true, action, already: 'paused', title, app: name }`;
  `resume` and target playing -> `already: 'playing'`.
- Verb: pause -> `pause`, resume -> `play`, next -> `next`, previous -> `previous`. Non-zero exit ->
  `{ ok: false, action, reason: 'error', error: 'the player did not take the command' }`.
- next / previous: up to 8 polls 250 ms apart of the title; the first new non-empty title wins.
- `{ ok: true, action, title, app: name }`.

### `createMediaBrowser`

Options: `isFaceLocked()` (locked -> refuse), `fetchImpl` (passed to `createMediaFinder({ fetchImpl
})`), `openExternal(url)` (default `electron.shell.openExternal`, required lazily), `mediaControl`
(default `runMediaControl`), `log` (default console; `log.warn?.()`).

Remembered: the last opened list `{ mode, query, items, title }` (null at first).

Opening an item: its `pageUrl` must pass `isAllowedExternal` (media-finder), else `{ ok: false, code:
'UNSUPPORTED_LINK', error: 'This video link cannot be opened.' }`. Then `mediaControl('quiet')` (so two
sounds never play at once; a non-ok answer other than `unsupported` warns `[MediaBrowser] quiet:
<reason or 'failed'>`), then `openExternal(url)`; a throw -> warn `[MediaBrowser] browser did not
open: <msg>` and `{ ok: false, code: 'BROWSER_FAILED', error: 'The browser did not open (<msg>).' }`.

`play(args = {})`:

- Locked -> `{ ok: false, code: 'LOCKED', error: 'Jarvis is locked right now.' }`.
- Request to the finder: `{ query: <string or ''>, mode: args.mode, url: <string or ''>, platform:
  args.platform, related: false }`.
- Finder throws: with `error.code` -> `{ ok: false, code: error.code, error: error.message }`;
  without -> `code: 'SEARCH_FAILED'`, `error: 'Could not reach YouTube right now (<msg>). Check the
  internet connection.'`; warn `[MediaBrowser] search failed: <msg>`.
- Open `found.items[0]`; failure -> that result.
- Remember `{ mode: found.mode, query: request.query || item.title, items: found.items, title:
  item.title }`.
- Return `{ ok: true, mode, query, notice: found.notice || '', playing: brief(item), list }` where
  `brief(item) = { title, channel, platform: PLATFORM_NAMES[item.platform] || item.platform, duration,
  published, live }` and `list` is, only for mode `latest`, the first 7 items as `{ n: 1.., ...brief }`,
  else `[]`.

`control(args = {})`: action lower-cased; `close` and `stop` mean `pause`.

- `pick`: locked -> LOCKED; `n = floor(Number(args.number))`; no item at `n` -> `{ ok: false, code:
  'NO_LIST', error: <'There is no number <n> in the last list.' when a list exists, else 'Nothing was
  searched yet.'> }`; open it (failure -> that result); remember its title; `{ ok: true, result:
  'Opened it in their browser.', playing: brief(item) }`.
- Other than pause / resume / next / previous -> `{ ok: false, code: 'BAD_ACTION', error: 'Unknown
  action "<action>".' }`.
- `mediaControl(action, <last title or ''>)`. Not ok: `none` -> `{ ok: false, code:
  'NOTHING_PLAYING', error: 'Nothing is playing in the browser right now.' }`; `unsupported` ->
  `code: 'UNSUPPORTED'`, error (OS read at call time) Linux: ``Media control needs the `playerctl`
  program, which is not installed on this PC.``, else `Media control works on Windows and Linux only.`;
  other -> `code: 'CONTROL_FAILED'`, `error: 'The browser did not take the command. They can use the
  play/pause button there.'`.
- A new title from next / previous is remembered (creating `{ items: [] }` when nothing was).
- `result`: already paused -> `It was already paused.`; already playing -> `It is already playing.`;
  pause -> `Paused.`; resume -> `Playing again.`; next -> `Skipped to the next video.`; previous ->
  `Went back.`. Returned `{ ok: true, result }` plus `playing: { title: <cut to 200> }` when the answer
  has a title and the action is not pause.

`register()`: `ipcMain.handle('media:play', (_e, args) => play(args || {}))` and
`ipcMain.handle('media:control', (_e, args) => control(args || {}))`.

### Callers

- `electron/main.js`: `createMediaBrowser({ isFaceLocked: isLocked, log: console })`, `register()`.
- Renderer / tool layer: `media:play`, `media:control`.
- `tests/node/linux-desktop.test.js`: `runMediaControlLinux` with a fake `run`.

### Tests

- `tests/node/linux-desktop.test.js` ("media keys on Linux go through playerctl").
- `tests/node/cleanroom-sb-media-browser.test.js` (new).

---

## 9. desktop-manager (`electron/services/desktop-manager.js`)

### Purpose

The page's screenshot channel `desktop-screenshot`. Pictures go to an AI model, so they are scaled
and compressed (JPEG, at most 1280 px wide) before they leave. Mouse and keyboard control is not here.

### Public API

| Export | Meaning |
|---|---|
| `registerDesktopHandlers()` | registers the IPC handler (logs `[DesktopManager] Registering desktop control handlers...` and a "registered" line) |
| `pickScreenSource(sources, displayId, primaryId)` | a valid integer index `0 <= displayId < length` wins; else the source whose `display_id` equals `primaryId` (as text; only when `primaryId` is truthy); else the first; non-array -> undefined |

Uses from `electron`: `ipcMain`, `nativeImage`, `desktopCapturer`, `screen`. Whether this is Linux is
decided at load from `platform.current().os`.

### `desktop-screenshot` handler, `(event, args = {})`

`opts` = args when it is an object, else `{}`.

1. Face Lock on (`require('../main/ipc/index').getFaceLockManager()?.isLocked?.()`, read lazily; a
   throw counts as unlocked) -> `{ success: false, code: 'LOCKED', error: screenShots.LOCKED }`.
2. `permissions.permissionGate('screen', 'A screen picture')` returns a denial -> `{ success: false,
   code: 'PERMISSION_DENIED', error: denied.errorMessage }` (macOS without Screen Recording).
3. `opts.area` is neither undefined nor null -> return `require('./area-select').takeArea(opts.area)`
   (never falls back to all screens, even for a malformed area).
4. Not Linux: return `screenShots.captureScreens({ desktopCapturer, screen, nativeImage, lookSign:
   getLookSign(), isLocked, focus }, { screen: opts.screen, displayId: opts.displayId })`, where
   `focus` is the Awareness manager's `currentFocus()` (lazy, null on error). If it throws, warn
   `[DesktopManager] every-screen picture failed, trying one screen:` and continue.
5. Privacy: not Linux -> `await screenShots.privacyRefusal({ desktopCapturer, focus })`; a refusal is
   returned as is. Linux -> when the focused window (Awareness) is private, `{ success: false, code:
   'PRIVATE_WINDOW', error: screenShots.PRIVATE }`.
6. Capture, first that works:
   - Linux: `getLookSign().beforeCapture()`, then `linuxDesktop.screenshotPng()` (the desktop portal;
     a picture of every screen). When one screen was asked for (`opts.screen` set, not `''` and not
     `all`, or an integer `opts.displayId`): order the displays (`screenShots.orderDisplays(all,
     primaryId, screen)`), `screenShots.pickTargets(ordered, { screen, displayId })`; an `error` there
     is returned as `{ success: false, error }`; with more than one screen and one target, crop that
     screen out (`screenShots.cropForScreen(ordered, target, size)` on the whole image). Portal failure
     warns and falls through.
   - The `screenshot-desktop` package (required lazily; a load failure logs and counts as a failure):
     `{ format: 'png' }`, plus `screen: <list[displayId].id>` when `args.displayId` is set and in range
     of `listDisplays()`; `beforeCapture()` first.
   - `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } })`,
     `pickScreenSource(sources, args.displayId, <primary display id as text or ''>)`, its thumbnail as
     PNG. No sources or a throw -> `{ success: false, error: 'Screenshot failed: All capture methods
     exhausted. Last error: <msg>' }`.
7. Compress: wider than 1280 -> resize to width 1280, height scaled and rounded; `toJPEG(50)`.
8. Flash the look sign on the pictured screens: all screens when the picture holds all, the cropped
   screen on Linux, else the asked (`all[opts.displayId]`) or primary display. Errors ignored.
9. Return `{ success: true, data: <base64 JPEG>, mimeType: 'image/jpeg', resolution: { width, height
   } (after scaling), note }`. `note`: the Linux crop -> `screenShots.noteFor(ordered, [target], [])`;
   a picture of all screens -> `''`; one screen while more exist -> `It shows only one screen; the other
   screens could not be read this time.`; else `''`.
10. Any other throw -> `{ success: false, error: 'Screenshot failed: <msg>' }`.

### Callers

- `electron/main.js`: `registerDesktopHandlers()` once at start.
- Renderer: `desktop-screenshot`.

### Tests

- `tests/node/monitors-screen-source.test.js` (pickScreenSource), `tests/node/screens-shots.test.js`,
  `tests/node/screens-linux-portal.test.js`, `tests/node/ask-area-select.test.js`,
  `tests/node/platform-permissions.test.js`.
- `tests/node/cleanroom-sb-desktop-manager.test.js` (new).

---

## 10. computer-overlay (`electron/services/computer-overlay.js`)

### Purpose

The marks on screen while Jarvis works on the computer: a glow around every screen and a status HUD
(step, thought, time, source, a details panel with every step), plus "show me how" pointers, a
walkthrough ring, free drawings and the "recording" sign. Drawing is done by a separate Python
process (a Windows layered window that screenshots cannot see; Tk windows on Linux and macOS),
because an Electron transparent window would come out black in the agent's own screenshots. This
class owns the state and the process; it sends full snapshots to the process as JSON lines. The HUD
has no buttons and is click-through; its Esc (the user's real key) is an emergency stop.

### Public API

`ComputerOverlay` and constants `LINGER_MS = 6000`, `POINTER_MAX_MS = 300000`, `RING_MAX_MS =
300000`, `SIGN_WAIT_MS = 10000`, `DRAW_GRACE_MS = 400`, `DRAW_READY_WAIT_MS = 10000`. Internal limits:
leave animation starts 450 ms before the hide, idle shutdown 15 minutes, history 40 rows, pointer 8
steps.

`new ComputerOverlay({ onStop, onGuideStop, spawnProcess, runtime, lookSign, isLocked, route } = {})`:

- `onStop(taskId, via)`: the HUD's stop (main.js: the app's one emergency stop). Default no-op.
- `onGuideStop(via)`: Esc while only a walkthrough ring shows (ends the walkthrough only).
- `spawnProcess`: default `child_process.spawn` (tests inject).
- `runtime`: default `require('./computer-runtime')` (`resolveLaunch`, `resolveOverlayScript`,
  `killProcessTree`).
- `lookSign`: default `getLookSign()` (look-sign.js), used through `setSteady(bool)`.
- `isLocked()`: Face Lock; default false.
- `route()`: default `hudRoute()` (platform/hud.js) -> `{ ok, kind: 'windows-layered' | 'linux-tk' |
  'macos-tk', command?, args?, script?, reason? }`.
- Assignable hook: `onRecordingLost` (set by teach/recorder.js).

Methods: `event(ev)`, `getState()`, `getMarks()`, `showPointer(steps)`, `clearPointer()`,
`getPointer()`, `showRing(ring)`, `clearRing()`, `getRing()`, `showDrawing(drawing)`,
`clearDrawing()`, `getDrawing()`, `isSteady()`, `setRecording(rec)`, `showRecording(rec, timeoutMs =
SIGN_WAIT_MS)`, `getRecording()`, `destroy()`.

Test-visible members (existing tests): `child`, `ready`, `_onLine(child, line)`, `_onExit(child,
reason)`, `_ensureProcess()`, `_unavailable`, `_drawTimer` (null when no drawing clock runs),
`_hideNow()`, `onStop`, `onRecordingLost`.

The marks themselves (target box, ripple, refusal, ring, draw) are computed by `overlay-marks.js`
(`emptyMarks(seq)`, `reduceMarks(marks, ev, now)`, `marksForHud`, `resultOf`, `resultFor`,
`withResult`, `settleRunning`, `cleanRecording`, `recordingForHud`), which is not part of this group;
call it, do not re-implement it. `marks.ring`, `marks.draw` (with `seconds`) and `marks.seq` are read
here.

### State (`getState()` returns a copy)

`{ phase: 'idle' }` at first. Phases: `idle`, `starting`, `running`, `stopping`, `done`. Fields while
a task runs: `id, task, source ('unknown' default), maxSteps, step, startedAt, history[], loadingFor?,
thought?, action?, status?, summary?, steps?, finishedAt?, leaving?`. History rows: `{ step, thought,
action, at (ms since start, >= 0), result? }`.

### `event(ev)` (from voice-beta/screen.js)

Ignored after `destroy()`, or without `ev.event`. "Mismatch" below means `ev.id`, the state's `id` and
they differ.

- `pointer` -> `showPointer(ev.steps)`; `pointer_clear` -> clear pointer, ring and drawing; `draw` ->
  `showDrawing(ev.drawing)`; `draw_clear` -> `clearDrawing()`; `ring` -> `showRing(ev.ring)`;
  `ring_clear` -> `clearRing()`. These send no state.
- `task_queued`: clear pointer and ring; clear the drawing unless `ev.engine === true` (the engine's
  own run only looks; its inputs clear a drawing themselves); clear the linger / leave / idle timers;
  state `{ phase: 'starting', id, task, source: ev.source || 'unknown', maxSteps: ev.max_steps, step:
  0, startedAt: now, history: [] }`; start the process; marks reset to `emptyMarks(seq + 1)` keeping a
  remaining drawing.
- `task_starting`: only in `starting` without mismatch; adds `loadingFor = Number(ev.elapsed) || 0`.
- `task_started`: ignored when idle or mismatch; phase `running`, `id = ev.id || id`, `maxSteps =
  ev.max_steps ?? maxSteps`.
- `step`: ignored when idle or mismatch; phase stays `stopping` if stopping else `running`; `step`,
  `maxSteps` (`??`), `thought` (`ev.thought || old`), `action`; history: earlier rows still running are
  settled (no result), a new row appended, last 40 kept; marks reduced with `{ event: 'step', step }`.
- `screen_mark`: ignored when idle, done or mismatch, and a `target` phase while stopping; marks reduced
  with the event and now; when the reduced marks no longer hold a drawing, the drawing clock stops;
  that step's history row gets its result (`withResult(history, step, resultOf(ev, resultFor(history,
  step)))`); no change -> nothing sent.
- `stopping`: ignored when idle or done; phase `stopping`, running rows settled as `{ result:
  'stopped', reason: '' }`; marks cleared.
- `task_done`: ignored when idle or mismatch; phase `done`, `status`, `summary`, `steps: ev.steps ??
  step`, `finishedAt`; running rows settled as stopped when the phase was stopping or status is
  `stopped`, else no result; marks cleared; hide is scheduled: after `LINGER_MS - 450` the state gains
  `leaving: true` (sent), after `LINGER_MS` the HUD hides.
- `process_exit`: when not done and not idle -> hide now.
- After the handled cases above that change state, the state is sent (`{"cmd":"state"}`) and the look
  sign updated.

Hide now: clear timers, state `{ phase: 'idle' }`, marks cleared, send `{"cmd":"hide"}`; when a ring
remains, send the marks again (the ring outlives a screen run); update the look sign; arm idle.

### Pointer ("show me how")

`showPointer(steps)`: after destroy -> false. Keep at most 8 steps, each `{ x: round(Number(x)), y:
round(Number(y)), label: <whitespace collapsed, trimmed, at most 160> }`, dropping non-finite or `|v|
> 100000`. None left or locked -> clear and false. Else `pointer = { steps, index: 0 }`, arm the
5-minute timer (cleared when it fires), start the process, send `{"cmd":"pointer","pointer"}`, true.
`clearPointer()`: stop the timer; when a pointer exists drop it, send `pointer: null`, and arm idle
when idle. `getPointer()`: a deep copy or null. HUD answers `{"event":"pointer","action"}`: `next`
moves to the next step (when not on the last step and not locked; timer re-armed), anything else
(Done, last step) clears.

### Ring (R4 walkthrough)

`showRing(ring)`: after destroy -> false; no ring or locked -> clear, false; marks reduced with
`{ event: 'ring', ring }`; unchanged -> false; else arm the 5-minute ring timer, start the process,
send marks, true. `clearRing()`: stop timer; when a ring exists reduce with `ring_clear`, send marks,
arm idle when idle and no pointer. `getRing()`: `marksForHud(marks).ring` or null.

### Drawing

`showDrawing(drawing)`: after destroy -> false; none or locked -> clear, false; reduce with `{ event:
'draw', drawing }`; unchanged -> false; cancel the idle timer; start the process; no process (no HUD
here) -> clear, false; set marks, arm the drawing clock, true. Clock: when the process is ready,
`round(seconds * 1000) + DRAW_GRACE_MS`; before ready, `DRAW_READY_WAIT_MS` (a drawing waiting for
the process longer than that is dropped unseen, never shown late); `ready` restarts the clock with the
full time. When it fires, the drawing clears. `clearDrawing()`: stop clock (`_drawTimer = null`);
when a drawing exists reduce with `draw_clear`, send marks, arm idle when idle and no pointer.
`getDrawing()`: `marksForHud(marks).draw` or null.

### Recording sign (R6)

- `setRecording(rec)`: after destroy -> false. `rec` cleaned with `cleanRecording`; a rec that cleans
  to nothing -> false. On: cancel idle, start the process; no process -> recording null, waiting
  `showRecording` calls answered false, return false. Off: answer waiting calls false; arm idle when
  idle and no pointer. Send `{"cmd":"recording","recording": recordingForHud(rec),"seq":n}` (only when
  the process is ready; each send increases `seq`). True.
- `showRecording(rec, timeoutMs)`: remembers the current `seq` as its base; `setRecording(rec)` false
  -> resolves false. Else waits for the HUD's `{"event":"recording","shown":<bool>,"seq":<n>}` with `n
  > base`: resolves `shown === true` and a recording is still on. No answer within `timeoutMs`
  (unref'd timer) -> false, and the sign is taken down.
- HUD answer handling: ignored unless `seq` is an integer `1..<last sent>`. Answers waiting calls with
  a lower base. If not shown, this is the last sent seq and a recording is on: recording becomes null
  and, unless a start was waiting (it already got false), `onRecordingLost()` is called (errors
  ignored).
- `getRecording()`: a copy or null.

### The process

Start (`_ensureProcess`): nothing when a child exists or the HUD said `unavailable`. Route: a throw
means `{ ok: false, reason: 'unavailable: <msg>' }`. Not ok -> log once `[Overlay] no on-screen HUD
here (<reason>); running without it.` and stop.

- `linux-tk`: command `route.command`, args `route.args`, cwd the script's folder, env = the process
  env plus `PYTHONIOENCODING=utf-8`, `PYTHONUNBUFFERED=1`, without `PYTHONHOME`, `PYTHONPATH`,
  `VIRTUAL_ENV`, `__PYVENV_LAUNCHER__` (it runs on the system Python).
- Otherwise: `runtime.resolveLaunch()`; script = `route.script` for `macos-tk` when given, else
  `runtime.resolveOverlayScript()`; no python or no script -> warn once `[Overlay] Python runtime not
  found — running without the overlay.`; command python, args `[script]`, cwd the script folder, env
  `pythonSpawnEnv(process.env, launch)` plus the two variables.
- Spawn with `windowsHide: true`, stdio all piped. A throw -> warn `[Overlay] spawn fail:`.
- stdout lines are JSON events; stderr lines are logged `[Overlay/py]`; a stdin error is ignored; child
  `'error'` and `'exit'` go to the exit handling. Lines or exits from a child that is no longer current
  are ignored.

HUD -> app events (one JSON object per line):

| Event | Effect |
|---|---|
| `ready` | ready = true; send state, marks, pointer (if any), recording (if any); restart the drawing clock |
| `pointer` `{action}` | pointer Next / Done (above) |
| `recording` `{shown, seq}` | recording answer (above) |
| `layout` `{pill, stop, panel}` | `layout = { pill, stop, panel }` (null for missing) |
| `stop` `{id?, via?}` | log, `onStop(<ev.id or state id or ''>, <via or 'hud'>)` (errors caught) |
| `guide_stop` `{via?}` | clear the ring, `onGuideStop(<via or 'hud'>)` |
| `draw_stop` | clear the drawing |
| `unavailable` `{reason}` | remember the reason (at most 300 chars); no new start until the app restarts |
| `error` `{message}` | log |
| non-JSON | logged |

App -> HUD commands: `{"cmd":"state","state"}`, `{"cmd":"marks","marks"}`, `{"cmd":"pointer",
"pointer"}`, `{"cmd":"recording","recording","seq"}`, `{"cmd":"hide"}`, `{"cmd":"shutdown"}`. Sent
only to a writable stdin; state, marks, pointer and recording only once ready.

Exit: child, ready, layout cleared; pointer dropped with its timer; ring and drawing dropped from the
marks with their timers; look sign updated; waiting recording starts answered false; a running
recording becomes null and `onRecordingLost()` is called unless a start was waiting.

Idle: 15 minutes after the HUD has nothing (idle phase, no pointer, recording, ring or drawing) the
process is stopped: send `shutdown`, end stdin, and 1.5 s later `kill()` plus
`runtime.killProcessTree(pid, { sync: false })`.

`isSteady()`: phase starting, running or stopping and a child exists. The look sign's `setSteady`
follows it on every state send and exit (its errors ignored): while the glow is on every screen, the
one-off "Jarvis is looking" sign is not shown.

`destroy()`: marks destroyed, clears every timer, pointer, state, marks (`emptyMarks()`), recording
(answers waiting calls false); a child gets `shutdown`, stdin end, `kill()` and
`killProcessTree(pid, { sync: true })` at once (the app is quitting).

### Callers

- `electron/main.js`: `new ComputerOverlay({ onStop, onGuideStop, isLocked })`; on lock
  `clearPointer()`, `clearDrawing()`; quit `destroy()`; passes it to the teach recorder and to
  `voiceBeta.setOverlay()`.
- `voice-beta/screen.js`: `overlay.event(ev)`.
- `teach/recorder.js`: `showRecording`, `setRecording`, `onRecordingLost`.

### Tests

- `tests/node/emergency-stop.test.js`, `eyes-pointer.test.js`, `linux-computer-control.test.js`,
  `overlay-draw.test.js`, `overlay-marks.test.js`, `screens-look-sign.test.js`,
  `teach-recorder.test.js`, `walkthrough-ring.test.js`.
- `tests/node/cleanroom-sb-computer-overlay.test.js` (new).

---

## 11. desktop-presence-native (`electron/services/desktop-presence-native.js`)

### Purpose

Windows only. One long-lived helper process (Windows PowerShell running a small compiled C# class)
that does what Electron cannot: put the living-wallpaper window behind the desktop icons, and report
once a second whether a full-screen app runs, whether every screen's desktop is covered, and whether
another app is using a microphone (a meeting). It writes a line only on a change.

### Public API

| Export | Meaning |
|---|---|
| `PresenceNative` | class (EventEmitter) |
| `PRESENCE_HELPER_PS1` | the helper script text |
| `hwndToString(buffer)` | `getNativeWindowHandle()` buffer -> decimal string: 8+ bytes little-endian unsigned 64-bit; 4..7 bytes unsigned 32-bit; not a buffer -> `String(value || '0')` |

`PresenceNative.supported()` is a **static method read at call time** (tests replace it): true on
Windows (the one allowlisted line).

`new PresenceNative({ dir })`: fields `dir`, `child` (null), `readyPromise`, `users` (Set),
`pending` (Map), `nextId` (1), `screen = { fullscreen: false, covered: false, mic: false }`,
`micIgnore` ([]), `restarts`, `startedAt`.

Methods:

- `acquire(who)` -> Promise<boolean>: not supported -> false. Adds the user and starts the helper;
  true when it said ready, false on failure. Users are names such as `'overlay'`, `'wallpaper'`.
- `release(who)`: removes the user; none left -> `stop()`.
- `attach(hwndBuffer)`: start if needed, then request `attach`. `place(hwndBuffer)`: no child -> `{ ok:
  false }`, else request `place`. `refresh()`: no child -> `{ ok: false }`, else request `refresh`.
- `probe()`: write `probe` (the next status line is sent even without a change).
- `setMicIgnore(list)`: each item stringified, `|`, CR and LF removed, trimmed, lower-cased, empties
  dropped, at most 32; write `mic-ignore <items joined with |>`. The list is sent again after every
  helper start.
- `stop()`: child, ready promise and screen state reset; pending requests resolve `{ ok: false,
  error: 'stopped' }`; a child gets `quit` and is killed 800 ms later.
- Events: `'screen'` with `{ fullscreen, covered, mic }` (booleans), `'exit'`.

### Starting the helper

1. Write `PRESENCE_HELPER_PS1` to `<dir>/presence-helper.ps1` (UTF-8, folder created); a failure
   rejects.
2. Spawn `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <script> -ParentPid
   <process.pid>`, `windowsHide: true`, stdio piped.
3. Read stdout as UTF-8 lines (BOM stripped, blank and non-JSON lines ignored). `{"ev":"ready"}`
   resolves the start and resends the mic-ignore list when non-empty. No ready within 20 s rejects
   `presence helper did not start` and kills that helper (so the next acquire starts only one new
   one). Other lines go to message handling.
4. Keep the last 2000 characters of stderr. stdin and child errors are ignored.
5. Exit of the current child: clear child and ready promise, resolve pending requests `{ ok: false,
   error: 'helper_exit' }`, reset screen state, warn the last 3 stderr lines `[Presence] helper
   stderr: …` when any, reject the start with `presence helper exited (<code>)`, emit `'exit'`. When
   users remain: reset the restart counter if the helper ran longer than 10 minutes; after 3 restarts
   warn `[Presence] helper keeps stopping — not starting it again.` and stop; else restart after `3000
   ms x restarts` (only if users still remain).
6. A rejected start clears the ready promise, so the next `acquire` tries again.

Messages: `{"ev":"screen",fullscreen,covered,mic}` -> update and emit `'screen'`; `{"ev":"error",
message}` -> warn `[Presence] helper:`; a message whose `id` matches a pending request resolves it
with the whole message.

Requests: id `r<n>`; write `<cmd> <id> <arg>` (or `<cmd> <id>` without arg); no reply within 6 s ->
`{ ok: false, error: 'timeout' }`; a failed write -> `{ ok: false, error: 'helper_down' }`.

### Helper line protocol

stdin commands (one per line): `attach <id> <hwnd>`, `place <id> <hwnd>`, `refresh <id>`, `probe`,
`mic-ignore <a|b|…>` (empty clears), `quit`. End of stdin exits. A command that throws prints
`{"ev":"error","message":…}`.

stdout (one compact JSON object per line, UTF-8 without BOM): `{"ev":"ready"}` once at start;
`{"ev":"screen","fullscreen":b,"covered":b,"mic":b}` whenever the triple changed or a probe /
mic-ignore asked; `{"ev":"attach","id","ok",…}` with `mode` (`raised` or `classic`), `inset`
(`"l,t,r,b"` of a correction or `""`), `parent` (number) and, on failure, `error` (`no_window`,
`no_progman`, `set_parent_failed` or an exception message); `{"ev":"place","id","ok"[,"error"]}`;
`{"ev":"refresh","id","ok":true}`.

### Helper behaviour (Windows APIs; describe, do not copy)

- Per-monitor DPI awareness v2 for the threads (all sizes in real pixels).
- Parent watch: every 5 loops check that the parent pid is alive; exit when not.
- Main loop once a second: full screen = `SHQueryUserNotificationState` is 2, 3 or 4 (busy
  full-screen app, D3D full screen, presentation); covered = full screen or every monitor's work area
  has a visible, non-minimised, non-cloaked (DWM), non-tool / transparent / no-activate top-level
  window (not `Progman`, `WorkerW`, `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`) covering at least 90 %
  of its area; mic = another process has an active capture session.
- Mic check: Core Audio, every active capture endpoint, each session in state active with a process
  id; the process image path (`QueryFullProcessImageName`, cached per pid, cache cleared every 60
  checks or past 256 entries) is lower-cased with `\` and `/` turned into `#`; it counts unless a
  mic-ignore rule matches (a rule starting with `*` matches the end, else the start). A process whose
  path cannot be read is not counted (better to keep showing than to hide by mistake). Read only;
  never opens a microphone.
- Wallpaper placement: find `Progman`; send it message `0x052C` (wParam 0xD, lParam 1, 1000 ms
  timeout) so the wallpaper `WorkerW` exists. Windows 11 24H2 "raised desktop" (Progman has
  `WS_EX_NOREDIRECTIONBITMAP`): the icons view (`SHELLDLL_DefView`) and `WorkerW` are Progman's
  children; our window becomes a `WS_CHILD` of Progman (made layered with full alpha if it was not),
  placed just below the icons view, and `WorkerW` is kept at the bottom. Older Windows (or raised with
  no inner WorkerW): the top-level window holding `SHELLDLL_DefView` is found and the `WorkerW` after
  it becomes the parent (Progman when none). The window's popup, caption and thick-frame styles are
  removed, then it is parented and stretched over the whole virtual screen (in the parent's client
  coordinates); when the measured client area is inset from the virtual screen the window is grown by
  exactly the missing edges once and the inset reported. `ok` = the parent really is the parent.
- `place`: stretch again over the virtual screen inside its current parent. `refresh`: redraw the
  wallpaper parent (erase, all children) after our window left (old Windows); cosmetic.

### Callers

- `desktop-presence.js` only (plus tests). `tests/node/presence-gnome-wallpaper.test.js` replaces
  `PresenceNative.supported`.

### Tests

- Indirect: `presence-gnome-wallpaper.test.js`, `monitors-presence.test.js`.
- `tests/node/cleanroom-sb-desktop-presence-native.test.js` (new; fake child process).

---

## 12. desktop-presence (`electron/services/desktop-presence.js`)

### Purpose

Jarvis outside its main window, both by the user's choice:

1. The floating window ("Live on desktop"): when the main window is minimised, a small transparent
   always-on-top window shows the character, by default as a notch at the top centre of the screen
   (also a corner, or beside the mouse). Hover or talk opens it; empty parts are click-through. The
   main window coming back hides it (one Jarvis at a time).
2. The living wallpaper: a window behind the desktop icons (Windows through the native helper; GNOME
   through a shipped shell extension, `electron/platform/gnome-wallpaper.js`). It pauses when the
   desktop is covered.
3. Background (quiet start): the main window runs hidden and the floating window is Jarvis's face,
   regardless of the floating switch, until the user turns floating off or opens the main window.

Voice never runs here; the main window's page sends its state (`presence:snapshot`) and audio levels
(`presence:frame`, about 30 per second), and this class relays them, and relays the floating window's
commands back. Anything failing here never breaks the app.

### Public API

| Export | Meaning |
|---|---|
| `DesktopPresence` | class |
| `overlayBox(size)` | `{ width, height, stage }`: stage `s 150`, `m 210`, `l 280` (unknown -> m); `width = max(412, stage + 96)`; `height = stage + 4 + 34 + 52 + 8 + 6 + 336` (for `m`: 412 x 650). Must match `src/lib/presence/layout.ts`. |
| `wallpaperLayout(rects)` | `{ width, height, displays: [{ x, y, width, height, primary }] }`: rects with positive size only; the box around them; each as fractions of the box (no negative fraction); `primary` true only for `primary === true`; none -> `{ width: 0, height: 0, displays: [] }` |
| `fractionIn(rects, point)` | the point as fractions of the box around `rects` |

`new DesktopPresence({ userDataDir, loadPage, isLocked, openMain, canFollow, captureMode,
excludeFromCapture, gnome })`:

- `loadPage(win, query, label)`: loads the renderer page into a window (main.js).
- `isLocked()`: Face Lock; `openMain()`: main.js's own way to bring the main window forward.
- Test-only injections: `canFollow` (boolean; default `floating.canFollowPointer()`), `captureMode`
  (string; default `floating.captureExclusionMode()`), `excludeFromCapture(win, on)` (default
  `floating.setCaptureExclusion`, returns `{ success, errorMessage? }`), `gnome` (the gnome-wallpaper
  API or null; `undefined` = decide).
- `native` = `new PresenceNative({ dir: <userDataDir>/presence })` when `PresenceNative.supported()`
  (read when constructing), else null. With a native helper: listen to `'screen'` and send the own
  mic paths (below).
- `gnome`: when not injected and there is no native helper, `gnomeWallpaper.supportInfo()`; supported
  -> the gnome-wallpaper module, else null. `wallpaperReason`: `''` when a wallpaper path exists, else
  the support reason (`not-gnome`, `no-tool`, `no-session`) or `not-linux`.

Own mic paths (never "a meeting"): the folders of `process.execPath`, `process.resourcesPath`,
`app.getAppPath()`, `app.getPath('userData')`, each lower-cased with runs of `\` or `/` turned into
one `#`, trailing `#` removed and one `#` added (prefix rules); in development also `*#python.exe`
and `*#pythonw.exe`.

Public methods: `attachMainWindow(win)`, `watchScreenAgent(agent)`, `handleLock()`,
`setBackground(on)`, `registerIpc()`, `shutdown()`.

Members read by main.js: `overlay` (the floating BrowserWindow or null), `overlayOnScreen`
(answer cards place themselves beside it), `background`. Test-visible members (existing tests):
`prefs`, `native`, `gnome`, `main`, `overlay`, `overlayLoaded`, `overlayOnScreen`, `wantOverlay`,
`hostReady`, `background`, `isLocked`, `wallpaper`, `wallpaperStatus`, `place`, `pointerInside`,
`ghost`, `followTimer`, `followEvery`, `followAt`, `excludeFromCapture`, and methods `_state()`,
`_setPrefs(patch)`, `_syncOverlay()`, `_ensureOverlay()`, `_destroyOverlay()`,
`_afterOverlayChange()`, `_presentForBackground()`, `_onMainRestore()`, `_overlayPosition(box)`,
`_card(box)`, `_followTick(now)`, `_syncFollow()`, `_stopFollow()`, `_sendWallpaperFocus()`,
`_sendWallpaperLayout()`, `_attachWallpaper()`, `_stopGnomeDetachWatch()`,
`_applyPointer(win, interactive, platform)` (the third argument is a Node platform string; default
the real one; tests call it on the prototype with a bare `{ ghost }` this).

### Preferences file (`<userData>/desktop-presence.json`, pretty JSON)

Defaults: `{ enabled: false, size: 'm', wallpaper: false, show: 'always', hideInCalls: true,
stayOpen: false, placement: <presence-placement DEFAULT_PLACEMENT, 'top'>, hideFromCapture: false,
showReplies: false, keepReplies: false }`.

Read: `enabled`, `wallpaper`, `stayOpen`, `showReplies`, `keepReplies` only when `=== true`;
`placement` through `placement.normalPlacement(raw, { canFollow })`; `hideFromCapture` only when true
and capture exclusion is offered; `size`, `show`, `hideInCalls` are always the defaults (fixed since
14 Nov; older values ignored); an old `position` is ignored. Unreadable -> defaults. Saved with all
fields on every change (folder created; failure warns `[Presence] prefs were not saved:`).

### State (`_state()`; IPC `presence:get-state`, broadcast `presence:state`)

```
{ prefs: { enabled, size, wallpaper, show, hideInCalls, stayOpen, placement, hideFromCapture, showReplies, keepReplies },
  supported: { overlay: true, wallpaper: <native or gnome>, placements: PLACEMENTS minus 'mouse' unless canFollow,
               captureExclusion: captureMode is 'left-out' or 'sharing-none' },
  overlay: <wantOverlay>,
  wallpaper: { status: <wallpaperStatus, or 'unsupported' without a path>, error, host: <gnome state when gnome, else null>, reason },
  place: { mode: prefs.placement, anchor, align } }
```

`wallpaperStatus`: `off`, `starting`, `on`, `waiting` (GNOME: needs a log-out or the extension is
off), `error`. `wallpaperError`: `helper`, `window`, `attach`, `lost`, `extension` or null.

### `_setPrefs(patch)` (IPC `presence:set-prefs`)

Not an object -> current state. Only real booleans change `enabled`, `wallpaper` (and only when a
wallpaper path exists), `stayOpen`, `hideFromCapture` (only when offered), `showReplies`,
`keepReplies`; `placement` only when it is a string that `normalPlacement` returns unchanged.
Turning `showReplies` on remembers the current snapshot's reply id as the "floor" (that reply is old
news and is never shown). `size`, `show`, `hideInCalls` are forced to their defaults. Save. Then:

- `enabled: false` while it was on or while in background: background ends (log `[Presence] "Turn
  off floating" while in the background — Jarvis keeps running hidden.`), the overlay is hidden, and
  after `220 + 80` ms destroyed if still unwanted.
- Placement changed: stop the follow watch, reset the place to `top / center` when the new mode is
  `top`, move the window, start or stop the watch.
- `hideFromCapture` changed: apply to the floating window (below).
- Wallpaper turned on: clear error and retries, start it (`force` on GNOME). Turned off: stop it with
  a fade.
- Broadcast the state; return it.

### IPC (`registerIpc()`, once)

| Channel | Kind | From | Effect |
|---|---|---|---|
| `presence:get-state` | handle | any | GNOME with wallpaper on and status `waiting`: try starting again; return state |
| `presence:set-prefs` | handle | any | `_setPrefs(patch)` |
| `presence:go-desktop` | handle | any | `_setPrefs({ enabled: true })`, minimise the main window, return state |
| `presence:host-ready` | on | main page only | `ready` boolean; on change: false while the overlay is wanted hides it; true schedules the wallpaper start (3 s later) and shows the floating window when in background or when the main window is already minimised; always sends the host config (forced) |
| `presence:snapshot` | on | main page only (object) | keep it; to the overlay as `_forOverlay(snapshot)`; to the wallpaper without `reply`; activity check |
| `presence:frame` | on | main page only | `{ ai, mic, rms, airms }` each `Number`, clamped to 0..1 (non-finite -> 0); to the overlay only while on screen, to the wallpaper only while active |
| `presence:overlay-ready` | on | overlay only | loaded; send state and the snapshot; sync and after-change |
| `presence:hit` | on | overlay only | interactive = Boolean; pointer inside |
| `presence:command` | on | overlay only | see below |
| `presence:open-main` | on | overlay only | open the main window |
| `presence:wallpaper-ready` | on | wallpaper only | attach the wallpaper |

"Main page only" = the sender is the attached main window's `webContents`; "overlay only" /
"wallpaper only" likewise. Anything else is ignored.

Commands (`presence:command`): `type` must be one of `toggle`, `mute`, `lane`, `stop-work`,
`settings`, `ptt`, `listen`. `lane` needs `lane` in `beta | standard`. `listen` needs `mode` in
`conversation | ptt` and sends `{ type: 'listen', mode }`. `ptt` needs `state` in `down | up` and
sends `{ type: 'ptt', state, held: <round(Number(held)) clamped 0..600000, non-number 0> }`.
`settings` first opens the main window. Others send `{ type, lane }` to the main window on
`presence:command`. (main.js separately treats `stop-work` from the floating window as the emergency
stop.)

Also registered: Electron `powerMonitor` `lock-screen` / `unlock-screen` / `suspend` / `resume`
(hide while locked or asleep), `on-battery` / `on-ac` (sent to the wallpaper as
`presence:wallpaper-power { battery }`), initial battery read (all inside a try); `screen`
`display-added`, `display-removed`, `display-metrics-changed` (re-place the overlay; re-place and
re-lay-out the wallpaper); `app` `before-quit` -> `shutdown()`.

Messages sent to windows: `presence:state`, `presence:snapshot`, `presence:frame`,
`presence:visible { visible }`, `presence:ghost { ghost }`, `presence:host-config { frames }` (main
only: whether the page should send frames), `presence:command` (main only),
`presence:wallpaper-active { active }`, `presence:wallpaper-layout`, `presence:wallpaper-focus {
present, x, y }`, `presence:wallpaper-power { battery }`. Sending to a missing or destroyed window
does nothing; send errors are ignored.

### Main window

`attachMainWindow(win)` (ignored when missing or destroyed): `main = win`, host not ready; listens
to `minimize` (show the floating window), `restore` and `show` when not minimised (hide it),
`closed` (forget it, destroy everything).

- Minimise: only when enabled, host ready and not locked: want the overlay, create it, sync,
  after-change.
- Restore: background ends; a wanted overlay is unwanted, sync, after-change.
- `setBackground(on)`: no change -> nothing; true -> present for background: when background, host
  ready and not locked: want the overlay and create it; creation failed -> unwant (Jarvis stays hidden
  and opens from its icon).
- `handleLock()`: when the overlay is wanted, unwant it.
- Opening the main window (command `settings`, `presence:open-main`): with `openMain` given, call it
  (errors warn `[Presence] the main window could not open:`); else restore, show, bring forward (macOS:
  `app.focus({ steal: true })`; elsewhere a moment of always-on-top then focus), `moveTop()`. Then
  restore handling.

### Floating window

Created (`_ensureOverlay`) when missing: `BrowserWindow` at the computed position with the box size,
`show: false`, frameless, transparent (`#00000000`), not resizable / minimisable / maximisable /
full-screenable, movable, `skipTaskbar`, `alwaysOnTop` (then level `floating`), no shadow,
`focusable: false` (never steals focus), title `Jarvis`, web preferences from
`app-window-prefs.appWebPreferences({ preload: <electron/preload.js> })`. Capture exclusion and pointer
mode applied; window-open denied; navigation prevented; `closed` forgets it. Loaded with
`loadPage(win, '?mode=presence&size=<size>', 'presence overlay')`. Creation failure warns
`[Presence] overlay window was not created:`.

Visible (`_syncOverlay`) when: wanted, loaded, no full-screen app, system not locked, not suspended,
and (active, or resting-visible = show `always` and not (hideInCalls and mic-hidden), or the pointer
is on it while it shows). Becoming visible: set bounds, `showInactive()`, always on top `floating`,
click-through with forwarding, send `presence:visible { visible: true }`, start the ghost watch and
the follow watch, send the wallpaper focus. Becoming hidden: pointer-inside forgotten, watches
stopped, `presence:visible { visible: false }`, wallpaper focus, and `hide()` 220 ms later unless
visible again.

Active = the snapshot's `phase` is `live` or `connecting`, or `working` or `asking`; plus 4 s of
linger after it stops being active. Another app holding the microphone for 6 s hides the resting
window (mic-hidden); release shows it at once. When the pointer leaves the window, re-check 650 ms
later.

After an overlay change: native `acquire('overlay')` when wanted else `release('overlay')`; send the
host config; wallpaper focus; broadcast state. Host config: frames wanted = host ready and (overlay
on screen, or wanted and no full screen, or the wallpaper active); sent when it changes (or forced).

Position: placement `corner` or `mouse` -> the screen under the mouse (`placement.displayAt`), its
work area, `placement.cornerPlace(area, box)` or `placement.besidePlace({ area, box, cursor, card })`
with `card = { width: 340, height: stage + 4 + 34 + 52 + 8 }`; the place's `anchor/align` kept (a
change sends state to the overlay). Otherwise (and when the mouse or screens cannot be read): place
`top / center`, the display matching the main window's normal bounds (else primary), and
`placement.topPlace(workArea, box)`.

Follow watch: only while the window shows in `corner` (every 500 ms) or `mouse` (every 33 ms). Each
tick: stop when the window is gone; hold while the pointer is on the window or the ghost is on; a
different screen under the mouse -> jump there; in `mouse` mode use `placement.shouldFollow`,
`besidePlace` and `placement.easeToward(bounds, target, dt)`; a side change jumps in one step.

Ghost: while the floating window shows and any watched screen agent (`watchScreenAgent(agent)`,
agents with `getState().phase`) is `starting`, `running` or `stopping` (checked every 600 ms), the
window is fully click-through (`presence:ghost { ghost: true }`).

Pointer mode (`_applyPointer(win, interactive, platform)`): ghost -> ignore mouse (no forwarding);
interactive or Linux (no forwarding exists there) -> take clicks; else ignore with forwarding.

Capture exclusion (R1): when the choice is on, or the window was protected before, call
`excludeFromCapture(win, on)`; success adds or removes it from the protected set; failure logs once
`[Presence] the floating window could not be kept out of screen pictures: <message or 'no answer'>`.

Replies (R12, `_forOverlay`): without `showReplies` the snapshot goes without `reply`. With it, the
reply must be an object with a non-empty string `id` and a string `text` that is not blank, and not
the floor id; then `{ ...snapshot, reply: { id: <first 80>, text: <first 1200> } }`.

### Living wallpaper

- Scheduled 3 s after the host is ready when the pref is on. Windows path: status `starting`,
  broadcast, `native.acquire('wallpaper')`; the pref turned off meanwhile -> release; failure -> fail
  `helper`. Open the window at the virtual screen's corner, 64 x 64, title `Jarvis Wallpaper`.
- GNOME path (at most one at a time): status `starting`; `gnome.prepare({ source, force })` (source =
  `gnome.sourceDir || gnomeWallpaper.sourceDir` called with `{ appPath }`); a throw counts as `{ state:
  'error', detail: 'install' }`. `gnomeHost` = the state. Pref off meanwhile -> status off. State
  `needs-logout` or `disabled` -> status `waiting` (logged). Not `active` -> fail `extension`. Else open
  the window over the whole virtual screen with title `gnome.WINDOW_TITLE || gnomeWallpaper.WINDOW_TITLE`.
- The window: frameless, not focusable / resizable / movable / minimisable / maximisable /
  full-screenable, `skipTaskbar`, no shadow, background `#04060a`, `backgroundThrottling: false`
  (it is "hidden" behind icons and must keep drawing). Window-open denied, navigation and page-title
  changes prevented (the GNOME extension finds the window by its title). On first load: opacity 0,
  ignore mouse, `showInactive()`. Loaded with `loadPage(win, '?mode=wallpaper', 'presence wallpaper')`.
  Creation failure -> fail `window`.
- An unexpected close while the pref is on (Explorer restart, wallpaper change) -> status `starting`,
  retry after `2500 ms x retries` up to 3 times, then fail `lost`.
- `presence:wallpaper-ready` (the page drew its first frame): Windows: opacity 0, show inactive,
  `native.attach(handle)`; failure -> stop and fail `attach`; success -> fade in over 900 ms (ease in
  out), log `[Presence] Living wallpaper attached (<mode>)` plus the inset note, attached handling,
  `native.probe()`. GNOME: `gnome.waitAttached({ pid: process.pid, since: <shown time - 2000> })`;
  false -> stop and fail `attach`; true -> opacity 1, host `active`, attached handling, start the
  detach watch (every 3 s: `readAttached()` saying `attached === false` at or after the watch start ->
  stop the window, keep the pref, host `disabled`, status `waiting` (or `off`), broadcast).
- Attached handling: status `on`, retries 0; send state, snapshot (without reply), layout, focus,
  power, and `presence:wallpaper-active { active: false }`, then recompute active and broadcast.
- Active = status `on` and not covered, not system-locked, not suspended; changes send
  `presence:wallpaper-active`.
- Layout: every display in real pixels (`screen.dipToScreenRect(null, bounds)` when available and
  sane, else the DIP rect), primary marked, through `wallpaperLayout`. Focus: overlay on screen ->
  `{ present: true }` at the window's centre x and `stage * 0.5` (scaled to real pixels) below its
  top; else `{ present: false }` at 70 % x / 42 % y of the primary screen; as fractions of the box.
- Stop: cancel the start timer and detach watch; window forgotten; status `off`; destroy (after a
  600 ms fade when asked), then `native.refresh()` and `release('wallpaper')`; host config sent.
- Failure: status `error`, error reason, pref turned off and saved, native released, broadcast.

### Shutdown

`shutdown()` and the main window closing: unwant, background off, timers cleared, ghost watch
stopped, overlay destroyed, wallpaper stopped (the pref kept), native `release('overlay')`; shutdown
also stops the native helper.

### Callers

- `electron/main.js`: `new DesktopPresence({ userDataDir, loadPage, isLocked, openMain: revealMain })`,
  `registerIpc()`, `attachMainWindow(win)`, `handleLock()`, `setBackground(bool)`, `shutdown()`,
  reads `overlay`, `overlayOnScreen`, `background` (quit decision on window-all-closed).
- `electron/services/answer-cards` (through main.js): `overlay.getBounds()` while `overlayOnScreen`.
- Renderer: the channels above.

### Tests

- `tests/node/presence-prefs.test.js` (10), `roamies-presence-prefs.test.js` (19),
  `monitors-presence.test.js` (12), `presence-gnome-wallpaper.test.js` (5),
  `linux-session-lock.test.js` ("floating bar: Linux always takes clicks…").
- `tests/node/cleanroom-sb-desktop-presence.test.js` (new).

---

## 13. voice-beta-manager (`electron/services/voice-beta-manager.js`)

### Purpose

The owner of the voice engine (`jarvis-voice/server.py`, Python): starts it on demand (nothing runs
at app boot), keeps it warm, pushes the conversation's settings into its memory (never to disk),
stops it, and reads its stdout line protocol. This file is the core only. The rest of the manager's
methods live in `electron/services/voice-beta/*.js` "parts" (config, screen, work, visual, world,
meeting, identity, bridges, providers, runs, files, guide, draw, live) and are copied onto the class
prototype at load (same `this`, non-enumerable). Those parts are not in this group; the core must keep
their names free.

### Public API

`module.exports = { VoiceBetaManager, PROVIDERS, AVAILABLE_PROVIDERS, EXTRA_PROVIDERS,
cleanOllamaUrl, cleanFallback, THINKING, MODES, VOICES, AIMS, DEFAULT_MODELS, engineLaunch,
legacyBytecodeDir, startTiming, localBrainSkipLine }`. All but the class are re-exports from
`voice-beta/shared.js`.

Part mixing: after the class, for each part class in the order `ConfigPart, ScreenPart, WorkPart,
VisualPart, WorldPart, MeetingPart, IdentityPart, BridgesPart, ProvidersPart, RunsPart, FilesPart,
GuidePart, DrawPart, LivePart`, every own prototype property except `constructor` is defined on
`VoiceBetaManager.prototype` with its original descriptor; a name already present throws
`VoiceBetaManager.<name> is defined twice` at load.

Methods the core relies on from the parts (must exist there; do not define them in the core):
`_missing, _mode, _provider, _aim, _acts, _geminiKey, _openRouterKey, _fallbackPayload,
_characterPayload, _blockedPhrases, _phoneOn, _agentPayload, _skillsPayload, _connectorsPayload,
_notesPayload, _selfOn, _modelExtras, _modelExtrasPayload, _walkthroughPayload, _drawPayload,
_pointerPreviewPayload, _livePayload, _liveStored, _liveWatchLocalOnly, _liveEnded, _endScreen,
_overlayEvent, _failOpenWork, _failOpenVisuals, _failOpenWorlds, _failOpenSouls, _endOpenTasks,
_closeBrowser, _sendApprovalClosed, _memoryUserActive, _memoryBusy, _memoryCardChanged,
identityGateStatus, identityStartStage, _identityEngineStarts, _pushSpeakerSwitch, _syncIdentityGate,
_pushSpeakerState, _answerIdentity, pushNotes`, and the event handlers `_onScreen, _onPointer,
_onLive, _onGuide, _onDraw, _onWork, _onVisual, _onWorld, _onSoul, _onRun, _onPhone, _onApprove,
_onTask, _onBrowser, _onWorkspace, _onChrome, _onConnector, _onMemory, _onNotes, _onSelf,
_onSelfFact, _onBoard, _onModelMissing`. Fields the parts read or set: `_trimmed`, `_localAsks`,
`_speakerWanted`, `_identityGate`, `_speakerState`, `_screen`, `_screenRuns`, `_tasks`,
`_approvals`, `_workCloud`, `_routineWaiters`, `_memoryScope`, `fileMemory`, `skills`,
`connectors`, `notesFolder`, `selfAwareness`, `_boards`, `_workspaceBridge`, `_workspaceSides`,
`_unavailableTools`, `_addons`, `listenMode`, `onIdentityQuick`, `onSpeaker`, `onEngineStart` (set by
main.js), `meetingSpeakers` (set by main.js).

Constants used (from `voice-beta/shared.js`): `START_TIMEOUT_MS` (env `JARVIS_VOICE_START_TIMEOUT_MS`,
default 5 min), `KEEP_WARM_MS` (env `JARVIS_VOICE_KEEP_WARM_MS`, 2 min), `WORK_KEEP_WARM_MS` (env, 10
min), `STDERR_TAIL_LINES` 40, `STDERR_REPORT_LINES` 20, `STDERR_REPORT_CHARS` 4000,
`GATEWAY_TIMEOUT_MS` 15 s, `LEGACY_CACHE_SWEEP_DELAY_MS` 60 s, `MAX_PROMPT_CHARS` 6000, `MODEL_ID`
(`/^[A-Za-z0-9._:/@-]{1,120}$/`), `RUN_CHAT`, the lists `PROVIDERS, THINKING, MODES, VOICES, SPEECH,
APPROVALS, EARS, AIMS, KEY_NAMES, DEFAULT_MODELS, IMAGE_MODEL_ID, CHARACTER_ID`, and helpers `clean,
cleanKey, cleanOllamaUrl, cleanFallback, allowedModel, cidOf, markFatal, engineLaunch, startTiming,
legacyBytecodeDir`. The core's own limit: an engine HTTP request times out after 20 s.

### Constructor

`new VoiceBetaManager({ userDataDir, getAppGeminiKey, getAppOpenRouterKey, isAllowed,
describeRuntime, getCloudState, getCloudAccess, fetchImpl, availableProviders, recordRun, getLanguage,
phoneReady, sendToPhone, onSecurity, onTask, webAgent, chromeControl, memory } = {})`:

- `_available` = `availableProviders || AVAILABLE_PROVIDERS`; `_recordRun` (no-op default);
  `_language` (default `() => 'auto'`); `_phoneReady` (false); `_sendToPhone` (or null); `_onSecurity`
  (or null); `_tasks` (Map); `_onTaskHook` (or null); `_webAgent` only when it has `run()`; `_chrome`
  only with `run()`; `_memory` only with `remember()`, and when it has `on()`, subscribe `'changed'` ->
  `_memoryCardChanged(info)`.
- `userDataDir`, `configPath = <userDataDir>/voice_beta.json`, `logPath =
  <userDataDir>/logs/voice-beta.log`, `_getAppGeminiKey` / `_getAppOpenRouterKey` (default null
  getters), `isAllowed` (default true), `_describeRuntime` (default `voiceRuntime.describeRuntime`),
  `_getCloudState` (default `{ signedIn: false, active: false }`), `_getCloudAccess` (default resolves
  `{ ok: false, code: 'cloud_signin' }`), `_fetch` (default global fetch).
- State: `mainWindow` null, `child` null, `state 'stopped'`, `error` null, `port` null, `token`
  null, `_starting` null, `_idleTimer` null, `_stderrTail` [], `_shuttingDown` false, `overlay` null,
  `_screen` null, `_screenRuns` 0, `_legacySweep` null, `_session` null, `_workTasks` Map,
  `_classicLive` false, `_workCloud` null, `_visualRuns` / `_soulRuns` / `_worldRuns` Sets,
  `_routineWaiters` Map, `_approvals = createApprovalRequests()`, `onNotice` null.
- `_supervisor = createSupervisor({ name: 'voice-engine', start: () => this._restartEngine(), log,
  onChange })`; when the supervisor reports `failed`, record a Problems entry: kind `failed`, source
  `engine`, title `The engine kept stopping, so it was not restarted again`, detail `Last exit:
  <lastError or 'code <lastExitCode>'>. Restarts tried: <restarts>. <tail>` (trimmed), where
  `voice-beta-manager.js (engine supervisor)`.
- Finally `_liveWatchLocalOnly()`.

### Small setters and getters

- `setWindow(win)`, `setOverlay(overlay)` (`|| null`), `setFileMemory(service)`, `setMemoryScope(scope)`
  (kept only with `active()`), `setSkills(library)`, `setToolAvailability(fn)` (function or null),
  `setConnectors(service)` (needs `forEngine`), `setNotes(service)` (needs `forEngine`), `setSelf(service)`
  (needs `forEngine`), `setBoards(service)` (needs `run`), `setWorkspaceBridge(bridge, sides)` (bridge
  needs `run`; sides a function or null), `setListenMode(getMode)`, `setAddons(addons)`.
- `inConversation()`: a session or the classic lane is open.
- `brainHealth()`: `{ at, providers }` of the last engine `brain_health` event, only while a child
  runs; else null. `modelResolved()`: `{ at, provider, wanted, using }` of the last `model_resolved`
  event from the current child; else null. `lastCharacter()`: the last character sent, or null.
- `getStatus()`: `{ ok: true, state, error, running: Boolean(child), identityGate:
  identityGateStatus() }`.
- `engineAuth()`: `{ port, token }` of the running engine, both null unless child, port and token are
  all set. Never sent to a page.
- `getSupervisorStatus()`: the supervisor's status.
- `_listen()`: `'ptt'` when `listenMode()` returns `'ptt'`, else (and on a throw) `'conversation'`.
- `_memoryDir(requested)`: the requested folder (cleaned, at most 1024) goes to the engine only when it
  is exactly the file-memory service's current `folder()` (compared resolved, trailing separators
  removed, through `pathKey`); then `<resolved folder><path separator>`; otherwise `''`.

### Settings read (`_read()`)

From `keyStore.readObject(configPath)` (encrypted file; `{}` when absent). Returns:

- `keys`: for each of `KEY_NAMES`, `cleanKey(stored.keys[name])`.
- `models`: per provider in `PROVIDERS`, the stored model (cleaned, 120) when `allowedModel(provider,
  model)`, else `DEFAULT_MODELS[provider]`.
- `provider`: stored when in `PROVIDERS`, else null. `thinking`: in `THINKING` else `'low'`. `mode`:
  in `MODES` else null. `voice`: in `VOICES` else `'live'`. `screen`: in `AIMS` else null.
- `captions`: `stored.captions !== false`. `stayQuiet`, `askBeforeIrreversible`: `=== true`.
- `approvals`: in `APPROVALS`, else `'ask'` when `askBeforeIrreversible === true`, else `'full-trust'`.
- `speech`: in `SPEECH` else `'cloud'`. `offlineEars`: in `EARS` else `'base'`. `imageModel`: matches
  `IMAGE_MODEL_ID` else `''`. `speechLanguages`: `cleanSpeechLanguages(...) || []`. `characterId`:
  matches `CHARACTER_ID` else null. `ollamaUrl`: `cleanOllamaUrl(...) || ''`. `fallback`:
  `cleanFallback(...) || []`.
- `..._modelExtras(stored)`, `walkthrough`, `drawOnScreen`, `pointerPreview` (`=== true`),
  `..._liveStored(stored)`, `elementTable`, `textLane` (`=== true`).

Keys never go back to the renderer (only "set" and the last 4 characters, handled in the config part).

### Engine payload (`_enginePayload(config, character, cloud = null, agent = null)`)

Fields from `_enginePayloadFields`:

- Cloud session (`cloud` given): `{ mode: 'cloud', cloud, brain: { thinking }, character:
  _characterPayload(character), screen: { aim: <_aim(config) when cloud.brain_provider is
  'anthropic', else 'off'> }, stay_quiet, blocked_commands: _blockedPhrases(), language: _language(),
  phone: _phoneOn(), approvals_mode, approve_irreversible: <approvals 'ask' and askBeforeIrreversible>,
  speech: <or 'cloud'>, offline_ears: <or 'base'>, extra_languages: <copy>, listen: _listen(), clip:
  _clipEars(config, cloud) }` plus `agent`, `skills`, `connectors` when present. No provider keys.
- Custom session: `provider = _provider(config)`; `gemini = _geminiKey(config).key`; the screen aim
  is `_aim(config)` when `_acts(config, provider)` and (provider is not `ollama`, or `textLane ===
  true` for ollama), else `'off'`; `fallback = _fallbackPayload(config, provider)`; keys go only for
  brains this session may use (main or a fallback rung): `{ gemini, gemini_backup: <backup key only
  beside a main gemini key>, anthropic, groq, openrouter: _openRouterKey(config).key }`, unused ones
  `''`. Then `{ mode: 'custom', voice, keys, brain: { provider, model: models[provider], thinking,
  url? (ollama only) }, fallback? (when non-empty), character, screen: { aim }, stay_quiet,
  blocked_commands, language, phone, approvals_mode, approve_irreversible, speech, offline_ears,
  extra_languages, listen, clip: _clipEars(config, null), images: { model: imageModel || '' } }` plus
  `agent`, `skills`, `connectors` when present.

Then: `local_only: true` only while Local-only mode is on (`require('./local-only').enabled()`);
`notes` when `_notesPayload()` gives one; `self: true` when `_selfOn()`; remember `lastCharacter` as
`{ id (80), name (60), description: prompt (600) }` from `payload.character` (null when not an object);
finally the payload passes through, innermost first, `_modelExtrasPayload`, `_walkthroughPayload`,
`_drawPayload`, `_pointerPreviewPayload`, `elementTablePayload`, `textLanePayload`, `_livePayload`
(each `(payload, config)`).

`_clipEars(config, cloud)`: false unless listening is `ptt`; false when env
`JARVIS_VOICE_PTT_CLIP` trimmed is `'0'`; with cloud, `cloud.transcribe === true`; else whether a
Gemini key exists.

### Jarvis Cloud (`_openCloudSession(config)`)

1. `access = await _getCloudAccess()`; a throw -> `{ ok: false, code: 'cloud_unavailable', message }`.
   Not ok, or missing `gateway` / `token` -> `{ ok: false, code: access.code || 'cloud_signin' }`.
2. URL: the gateway with `ws:`/`wss:` turned into `http:`/`https:` and trailing slashes removed. POST
   `<url>/v1/voice-beta/session` with headers `content-type: application/json` and `authorization:
   Bearer <token>`, body `'{}'` (a body is required; the edge refuses a body-less POST), aborted after
   `GATEWAY_TIMEOUT_MS`. Body parsed as JSON (failure -> `{}`). A fetch throw -> `cloud_unavailable`
   with the message.
3. Status not 200: 401 / 403 -> `cloud_signin`; 402 -> `cloud_no_plan`; 429 -> `cloud_limit`; 404 ->
   `cloud_not_live`; other -> `cloud_unavailable`. `message` is `resets_at=<error.resets_at>` for a
   limit with that field, else `''`.
4. `brain.model` (cleaned) must match `MODEL_ID`, else `{ ok: false, code: 'cloud_unavailable',
   message: 'the gateway did not name a model' }`.
5. `{ ok: true, cloud: { url, token, brain_model, brain_provider: <'anthropic' when the body says so,
   else 'openai'>, reasoning: clean(brain.reasoning[config.thinking], 20), purpose:
   <clean(brain.purpose, 40) or 'voice_beta_brain'>, transcribe: true (only when transcribe.model
   matches MODEL_ID) } }`.

### Engine process

`_ensureEngine()`: resolved when a child runs and state is `ready`; a start in progress is shared;
else spawn (the shared promise is cleared when it settles).

`_spawn()`:

1. `runtime = _describeRuntime()`. Not ok -> warn `[VoiceBeta] runtime not found: <missing joined
   ' | '>`, error `{ code: 'runtime_missing', message: <missing joined ' '> }` marked fatal, state
   `error`, reject with it.
2. Create the log folder (ignore failure). `token` = 32 random bytes as hex (64 characters), new each
   start. `launch = engineLaunch({ runtime, userDataDir, baseEnv: process.env, token, parentPid:
   process.pid, logPath })` -> `{ args, env, shipped }`.
3. Environment additions: the login-shell `PATH` first on Linux / macOS (`platform/shell-env.loginEnv`;
   ignored on error); `JARVIS_VOICE_MEMORY_ROOT` = `fileMemory.rootDir` when it is an absolute
   string; the download folders (`download-folders.addDownloadFolders(env, { userDataDir })`); `1`
   flags: `JARVIS_VOICE_BROWSER` (web agent), `JARVIS_VOICE_CHROME` (chrome control),
   `JARVIS_VOICE_BOARDS` (boards `isEnabled()`), `JARVIS_VOICE_WORKSPACES` / `JARVIS_VOICE_JBROWSER`
   (workspaces and browser) / `JARVIS_VOICE_GEOMAP` (workspaces and geo) from `_workspaceSides()`,
   `JARVIS_VOICE_MEMORY` (memory store); add-ons `engineEnv(env)` merged (errors warned
   `[VoiceBeta] add-ons:`); `JARVIS_IDENTITY_GATE = identityStartStage()`; the undo key
   (`undoKeys.undoKey(userDataDir)`) under `undoKeys.ENV` when present. Then `_identityEngineStarts()`.
4. Tail cleared, `token` set, `port` null, state `starting`, log `[VoiceBeta] engine starting
   (<"installer's .pyc" or '.pyc in the data folder'><', venv straight from the bundled Python' in
   launcher mode>): <python>`.
5. Spawn `runtime.python` with `launch.args`, `cwd: userDataDir` (never the install folder, which an
   update must rename), `env`, `windowsHide: true`, `stdio: ['ignore', 'pipe', 'pipe']` (the engine
   does not read stdin). A spawn throw -> fail `engine_failed`, `Engine could not start: <msg>`.
6. Start timeout `START_TIMEOUT_MS` -> fail `engine_timeout`, `Engine was not ready in <s> s. <tail>`.
7. Failing (once): error `{ code, message }` (fatal-marked when the engine said fatal); when this child
   is current: forget it, kill its tree, state `error`; reject.

stdout lines (JSON; others ignored), from the current child only unless noted:

| `event` | Effect |
|---|---|
| `ready` with integer `port` | (once) port kept, log `[VoiceBeta] engine ready — port <p>, pipecat <v>`, state `ready`, `supervisor.started()`, legacy cache sweep when shipped, re-push speaker switch / identity gate / speaker state when wanted, resolve |
| `fatal` | fail `engine_failed` with `message`, `code` or `engine fatal`, fatal-marked |
| `identity_ask` | `_answerIdentity(message)` |
| `identity_quick` | `onIdentityQuick(quickContext(message))` when set (errors ignored) |
| `speaker` | `onSpeaker(message)` when set; never logged, never sent to a window |
| `screen`, `pointer`, `live`, `guide`, `draw`, `work`, `visual`, `world`, `soul`, `run`, `phone`, `approve`, `task`, `self_fact` | the matching `_on<Name>(message)` |
| `browser`, `workspace`, `chrome`, `connector`, `memory`, `notes`, `self`, `board` | the matching async `_on<Name>(message)` |
| `model_resolved` | warn `[VoiceBeta] model <wanted> -> <using> (<provider>)`; remember `{ at, child, provider (20), wanted (120), using (120) }`; send `voice-beta:model-resolved { provider, wanted, using }` |
| `model_missing` | `_onModelMissing(message)` (errors warned) |
| `screen_share` | `_onScreenShare(message)` (below) |
| `brain_health` | remember `{ at, providers }` (providers object or `{}`); send `voice-beta:brain-health { changed (80), state (20), providers }` |
| `security` | only kinds `tool_denied`, `command_blocked`, `approval`, `workspace_tool`, and only with `onSecurity`: fields without `event`/`kind`, `cid` replaced by `cidOf(message)` when present; warn `[VoiceBeta] security <kind>[ tool=<tool>][ cid=<cid>]`; `onSecurity(kind, { source: 'engine', ...fields })` |

stderr lines: every line goes to `problems.createEngineLineReader(record)` (ERROR lines and
tracebacks become Problems entries); non-blank lines go to the tail (last 40).

`_tail()`: the last 20 tail lines joined with `\n`, cut to its last 4000 characters, as `Last
lines:\n<text>`; `''` when empty.

Child `'error'` -> fail `engine_failed`. Child exit: when it was current, forget child / port /
token, `_liveEnded('engine_stopped')`, `_endScreen('stopped')`, overlay `pointer_clear`,
`_failOpenWork('The engine stopped before the work finished.')`, fail open visuals / worlds / souls,
end open tasks, close the browser (`engine_stopped`), clear approvals and send approval closed (null),
and answer every local ask with false. Not yet ready -> fail `engine_failed`, `Engine stopped right
after starting (code <code or signal>). <tail>`. Ready, current and not shutting down -> warn, state
`error` with `{ code: 'engine_exited', message: 'Engine stopped (code <c>). <tail>' }` (trimmed),
then `_engineDied(code)`: the supervisor decides; on `restart` record a Problems entry (title `The
engine stopped unexpectedly and is being restarted`, detail `Exit code <c>; restart in <s> s. <tail>`).
`_restartEngine()` (the supervisor's start): nothing when shutting down; ensure the engine; schedule
the idle stop when no session.

`_onScreenShare(message)`: text = `clean(message, 300)` or `Screen sharing was stopped. Ask again and
allow it when the desktop asks.`; warn `[VoiceBeta] screen sharing <state or 'stopped'> (<reason or
'unknown'>)`; Problems entry (kind `failed`, source `tool`, title `Screen sharing stopped: <text>`,
detail `reason: <reason or 'unknown'>[; the desktop said: <detail 200>]`, where `linux_hands.py
(screen sharing portal)`); `onNotice({ key: 'screen-share-stopped', title: 'Screen sharing stopped',
body: text })` when set. Nothing ever answers the desktop's question for the user.

`_setState(state, error = null)`: set both and send `voice-beta:state { state, error }` to the window.
`_sendToWindow(channel, payload)`: send when a live window exists; errors ignored.

### Engine HTTP (`_request(method, route, body)`)

No child, port or token -> throws `{ code: 'engine_stopped', message: 'Engine is not running.' }`.
Else `fetch('http://127.0.0.1:<port><route>')` (`fetchImpl` when given, else the global fetch) with headers
`content-type: application/json` and `x-jarvis-voice-token: <token>`, JSON body when given, aborted
after 20 s; returns `{ status, data }` (`data` `{}` when not JSON). A throw becomes `{ code:
'engine_unreachable', message }`. The engine listens on `127.0.0.1` only and checks the token on every
request; the page gets only a placeholder token (`engineAuth.pageToken(token)`); main's session adds
the real header (engine-auth.js).

Routes used here: `GET /beta/health` (`{ sessions }`), `POST /beta/config` (the payload; 200 with
`{ config: { agent: { on } } }`, else `{ code, message }`), `POST /beta/hangup`, `POST /beta/forget`.

### Conversation lifecycle

- `start({ character, agent, startedAt } = {})`: `_memoryUserActive()`, cancel the idle stop, read
  settings, `missing = _missing(config)`. Ensure the engine. `starting` = the character has a prompt
  (cleaned, `MAX_PROMPT_CHARS`). Warm-up only (no prompt, no session, no classic lane): schedule the
  idle stop with `WORK_KEEP_WARM_MS`. Cloud mode and starting: open the cloud session; failure ->
  `{ ok: false, code, message: <or ''>, missing }`. Build the payload; when starting add `timing =
  startTiming({ startedAt, engineWaitMs, gatewayMs })`. When starting: `_memoryBusy(true)`; POST
  `/beta/config`; non-200 -> `{ ok: false, code: data.code || 'config_rejected', message: data.message
  || '' }`; `agentOn = data.config.agent.on === true`; push notes when a notes folder is set; session
  = `{ mode: 'cloud' | 'custom', provider: <null for cloud> }` plus `chat` when `agent.chat` (trimmed)
  matches `RUN_CHAT`. Return `{ ok: true, url: 'http://127.0.0.1:<port>', token:
  engineAuth.pageToken(token), missing, agent: agentOn, clip: <starting and payload.clip === true> }`
  plus `trimmed` (copy) when `_trimmed` is non-empty. Any throw -> `{ ok: false, code: <err.code or
  'engine_failed'>, message, missing }`.
- `hangup()`: `_memoryBusy(false)`; drop the session's `chat`; `_endScreen('stopped')`; when ready POST
  `/beta/hangup` (errors ignored); `{ ok: true }`.
- `leave()`: `_memoryBusy(false)`; end screen; session null; no child -> ok; ready -> POST
  `/beta/forget` (keys wiped from the engine's memory; errors ignored); schedule the idle stop; ok.
- `_scheduleIdleStop(ms = KEEP_WARM_MS)`: one unref'd timer; when it fires: nothing if the classic
  lane or a session is open; re-arm while work tasks, visuals, worlds or souls run; else `stop()`.
- `addonsChanged()`: no child -> `{ restarted: false }`; busy (classic lane, session, or any run) ->
  `{ restarted: false }`; else `stop()` and `{ restarted: true }`.
- `health()`: `{ state, running, error }`, plus `{ httpStatus, health }` from `GET /beta/health` when
  ready (a throw -> `health: { error }`). Never throws.
- `conversationLive()`: false when not running or not ready; non-200 health throws `engine health
  <status>`; else `Number(sessions) > 0`.
- `stop()`: `supervisor.stop()` (no restart), cancel idle, `_liveEnded('engine_stopped')`, end screen,
  `_failOpenWork('The engine was stopped before the work finished.')`, fail open visuals / worlds /
  souls, end tasks, close browser, `_memoryBusy(false)`, session and work-cloud null, forget child /
  port / token, kill the tree (async), state `stopped` when it was not; `{ ok: true }`.
- `shutdown()`: shutting down; `supervisor.dispose()`; cancel idle; kill the tree synchronously;
  state `stopped` (no broadcast).
- Legacy bytecode sweep (`_scheduleLegacyCacheSweep(runtime)`): once, when the engine runs on the
  installer's bytecode: `legacyBytecodeDir(userDataDir, dirname(runtime.root))` -> `{ prefix, target
  }`; 60 s later remove `target` recursively and then empty parent folders up to and including
  `prefix`; log `[VoiceBeta] old .pyc cache cleared (the engine now uses the installer .pyc):`;
  failure warns `[VoiceBeta] the old .pyc cache could not be cleared:`.

### Callers

- `electron/main.js`: constructs it with most options; `setWindow`, `setOverlay`, `setFileMemory`,
  `setMemoryScope`, `setSkills`, `setToolAvailability`, `setConnectors`, `setNotes`, `setSelf`,
  `setBoards`, `setWorkspaceBridge`, `setListenMode`, `setAddons`, `addonsChanged`, `getStatus`,
  `engineAuth` (header step), `getSupervisorStatus`, `health`, `conversationLive`, `brainHealth`,
  `modelResolved`, `lastCharacter`, `stop`, `shutdown`, hooks `onNotice`, `onEngineStart`,
  `onIdentityQuick`, `onSpeaker`, `meetingSpeakers`, and many part methods; IPC handlers in
  `electron/main/ipc/voice-beta-handlers.js` (see `docs/cleanroom/ipc-misc.md`).
- About 40 test files construct it (`grep -l VoiceBetaManager tests/node`). Members they set or call:
  `child`, `port`, `token`, `state`, `overlay`, `_session`, `_classicLive`, `_brainHealth`,
  `_supervisor`, `_screen`, `_idleTimer`, `_tasks`, `_approvals`, `_worldRuns`, `_soulRuns`, and
  methods `_read`, `_enginePayload`, `_ensureEngine` (replaced), `_request` (replaced),
  `_sendToWindow` (replaced), `_cancelIdleStop`, `_scheduleIdleStop`, `_broadcast`, `_memoryDir`,
  `_engineDied`, `_restartEngine`, `_onScreenShare`, `start`, `hangup`, `leave`, `stop`, `shutdown`.

### Tests

- `tests/node/supervisor.test.js` (engine supervision), `tests/node/live-mode.test.js`,
  `screen-control-default.test.js`, `brain-card.test.js`, `usage-routing.test.js` and the other files
  listed by the grep above.
- `tests/node/cleanroom-sb-voice-beta-manager.test.js` (new; fake runtime, fake child, fake gateway).

---

## Summary of test coverage

| Module | Existing tests before this group | Clean-room tests added | Count |
|---|---|---|---|
| push-to-talk-keys | `push-to-talk-linux` (3) | `tests/node/cleanroom-sb-push-to-talk-keys.test.js` | 6 |
| python-runtime | `python-standin` (4), `macos-desktop` (2) | `tests/node/cleanroom-sb-python-runtime.test.js` | 6 |
| voice-runtime | indirect (`command-rules`, `identity-bench`) | `tests/node/cleanroom-sb-voice-runtime.test.js` | 4 |
| computer-runtime | none of its code | `tests/node/cleanroom-sb-computer-runtime.test.js` | 4 |
| static-server | `static-server-pages` (4), `static-server-range` (3) | `tests/node/cleanroom-sb-static-server.test.js` | 7 |
| chat-store | `chat-store` (9) | `tests/node/cleanroom-sb-chat-store.test.js` | 9 |
| launch-at-login | `linux-desktop` (1), `macos-desktop` (3), `presence-prefs` (2) | `tests/node/cleanroom-sb-launch-at-login.test.js` | 8 |
| media-browser | `linux-desktop` (1) | `tests/node/cleanroom-sb-media-browser.test.js` | 8 |
| desktop-manager | `monitors-screen-source`, `screens-shots`, `screens-linux-portal`, `ask-area-select`, `platform-permissions` | `tests/node/cleanroom-sb-desktop-manager.test.js` | 5 |
| computer-overlay | 8 files (about 120 tests) | `tests/node/cleanroom-sb-computer-overlay.test.js` | 9 |
| desktop-presence-native | indirect only | `tests/node/cleanroom-sb-desktop-presence-native.test.js` | 7 |
| desktop-presence | 5 files (about 47 tests) | `tests/node/cleanroom-sb-desktop-presence.test.js` | 9 |
| voice-beta-manager | about 40 files (core mostly through `supervisor`) | `tests/node/cleanroom-sb-voice-beta-manager.test.js` | 8 |

Total added: 90 tests in 13 files.

All added tests use only the public API (plus the test-visible members named above, where existing
tests or main.js already rely on them), fake Electron objects, fake child processes, fake fetch and
temp folders. No camera or microphone is touched and no real helper process is started. They pass
against the current code and are acceptance tests for the stage-2 rewrite.

## Findings for the owner

Status (bug-fix pass, 24 Dec 2026): all seven are fixed or confirmed fixed, each pinned by a test.

- 1 fixed: main.js calls `services.presence.watchScreenAgent(services.overlay)` right after the
  floating window service is made (test: `cleanroom-sb-desktop-presence` "main.js hands the screen HUD
  ..."). The took-the-mouse halt is unchanged (it is the engine's input watch, not the window).
- 2 already fixed by the stage-2 rewrite (the timeout kills that helper); test added
  (`cleanroom-sb-desktop-presence-native` "a helper that never says ready within 20 s is killed ...").
- 3 fixed: the message names `npm run engines:setup` (test: `cleanroom-sb-voice-runtime` "the fix the
  voice-runtime error names is a real npm script").
- 4 already fixed by the rewrite (the fallbacks read the cleaned options); test added
  (`cleanroom-sb-desktop-manager` "a null argument is \"no options\" ...").
- 5 fixed: the dev log says `Start at sign-in ON|OFF — nothing was written to the system.` on every
  OS (test: `cleanroom-sb-launch-at-login` "development log names no OS ...").
- 6 fixed: `_request` uses the injected `fetchImpl` when given; the default still calls the global
  fetch at call time, so tests that replace `global.fetch` or `_request` keep working (test:
  `cleanroom-sb-voice-beta-manager` "engine HTTP uses the injected fetch ...").
- 7 fixed by trimming the blocked list to the entries that can be reached (`ctrl+F4`, `alt+F4`, now
  exported as `BLOCKED_SHORTCUTS`); every earlier answer is unchanged (`win+KeyL` stays `needs_two`,
  `alt+Tab` and `ctrl+alt+Delete` stay `bad_key`) (test: `cleanroom-sb-push-to-talk-keys` "every
  shortcut on the blocked list really answers blocked").

The original findings, as written in stage 1:

1. **The floating window never steps aside for a screen agent.** `DesktopPresence.watchScreenAgent()`
   is defined but no caller registers an agent (main.js never passes the ComputerOverlay), so the
   ghost watch (section 12) never runs: while Jarvis drives the mouse, the floating window keeps
   taking clicks under the pointer. One line in main.js would wire it; the owner should decide.
2. **A presence helper that never says "ready" is leaked.** When the 20 s start timeout fires,
   `PresenceNative` rejects but neither kills the child nor clears `child`; the next `acquire()`
   starts a second PowerShell helper and overwrites `child`, so the first keeps running until the app
   quits (its parent watch ends it then). Section 11.
3. **The voice-runtime error names a script that does not exist.** `describeRuntime()` tells the
   user to run ``npm run build:voice-runtime``; `package.json` has no such script (the runtimes are
   set up by `npm run engines:setup`, `tools/setup-runtimes.js`). Section 3.
4. **`desktop-screenshot` with a `null` argument breaks the fallback path.** The early steps read
   `opts` (safe), but the `screenshot-desktop` and `desktopCapturer` fallbacks read `args.displayId`
   directly, so `args === null` throws there and the answer becomes "All capture methods exhausted"
   even when a picture could be taken. Only reached when the every-screen capture failed (or Linux
   portal failure). Section 9.
5. **Dev log text says "Start with Windows" on every OS.** `LaunchAtLogin.setEnabled` in a
   development run logs `Start with Windows ON|OFF — the registry was not touched.` also on Linux and
   macOS. Cosmetic. Section 7.
6. **The engine HTTP calls ignore `fetchImpl`.** `_request` uses the global `fetch`, while the cloud
   gateway uses the injectable `_fetch`; tests have to replace `_request` itself. Not a bug in the
   product; noted so stage 2 does not "fix" it silently (tests replace `_request`). Section 13.
7. **Most of the push-to-talk "Windows uses this shortcut" list can never match.** The blocked set
   holds `alt+F4`, `ctrl+F4`, `alt+Tab`, `ctrl+alt+Delete`, `win+KeyL`, `win+KeyD`, `win+KeyE`,
   `win+KeyR`. `Tab` and `Delete` are not in the key table (refused earlier as `bad_key`), and letter
   keys need two modifiers (`win+KeyL` alone is refused as `needs_two`), so only `alt+F4` and
   `ctrl+F4` ever produce `blocked`. The outcome is still safe (every listed shortcut is refused), only
   the message differs. Stage 2 should keep the observable answers (tests pin `needs_two` for
   `win+KeyL`). Section 1.
