# Clean-room group "ipc-misc": behaviour specifications (stage 1)

Status: stage 1 (specification) for the group "ipc-misc" of PROV-01. See `docs/SOURCE_PROVENANCE.md`
and the format of `docs/cleanroom/pilot.md`.

This document describes what the files below do, so that an engineer who has never seen them can
write new ones. It states the public surface (IPC channels, exports, files on disk, the line
protocol), what callers rely on, the observable behaviour and the security gates. It does not
describe how the current files are built. Do not read the current files while implementing. Read
this document and the test files listed for each part.

Files in this group:

| # | File | Part of this document |
|---|---|---|
| 1 | `electron/main/ipc/index.js` | IPC registry |
| 2 | `electron/main/ipc/weather-handlers.js` | `weather:get` |
| 3 | `electron/main/ipc/world-feed-handlers.js` | `world-feed:*` |
| 4 | `electron/main/ipc/file-memory-handlers.js` | `file-memory:*` |
| 5 | `electron/main/ipc/memory-handlers.js` | `memory:*` |
| 6 | `electron/main/ipc/visual-memory-handlers.js` | `visual-memory:*` |
| 7 | `electron/main/ipc/awareness-handlers.js` | `awareness:*` |
| 8 | `electron/main/ipc/facelock-handlers.js` | `facelock:*` |
| 9 | `electron/main/ipc/voice-beta-handlers.js` | `voice-beta:*` |
| 10 | `electron/main/ipc/system-handlers.js` | system channels |
| 11 | `electron/main/ipc/skills-handlers.js` | `skills-*` |
| 12 | `electron/main/bootstrap/jarvis-bootstrap.js`, `electron/main/shared/paths.js` | data folders and paths |
| 13 | `jarvis-computer/esc_guard.py` | Esc guard (keyboard hook) |
| 14 | `jarvis-computer/overlay_hud.py` | overlay HUD process |

Acceptance: each part passes its listed tests unchanged, and the three suites stay green:
`node --test "tests/node/*.test.js"`, `node tools/check-ipc.js` and
`node tools/run-py-tests.js computer`.

---

## 0. Shared rules for the IPC handler files (parts 1 to 11)

### 0.1 Module shape

- CommonJS modules for the Electron main process. Each handler file exports a `register…` function
  (named below) that registers its channels with `ipcMain.handle(channel, listener)` from the
  `electron` module, read when the register function runs or when the file is loaded.
- Tests load these files under plain Node with a fake `electron` module
  (`tests/node/_ipc-electron-stub.js`): `ipcMain.handle` records the listener, and the test calls
  it as `listener({ sender }, args)`. So a file must not need any Electron piece at load time except
  what the stub offers (`ipcMain`, `BrowserWindow.getAllWindows`, `shell.openPath`,
  `shell.openExternal`, `net` (may be `null`), `app.getPath`, `app.getVersion`, `screen`,
  `nativeImage.createFromBuffer`). The tests add the pieces the stub lacks (`dialog`,
  `Notification`, `clipboard`, `ClipboardItem`, `nativeImage.createFromDataURL`,
  `nativeImage.createEmpty`, `shell.trashItem`, `BrowserWindow.fromWebContents`) to the stub before
  loading the file, and they replace single methods (`shell.openPath`, `shell.openExternal`,
  `nativeImage.createFromBuffer`, `net.fetch`, `app.getPath`) after loading it. So a file may keep
  the namespace objects (`shell`, `nativeImage`, `net`, `app`, `dialog`) from load time, but must
  look up each method on them at call time (never copy a single method into a constant).
- Every listener returns a value (or a Promise of one). No listener lets an error escape, except
  where this document says so. A thrown error would reach the page as a rejected `invoke`.
- No stack, file path of the app, or secret ever goes into a reply, except the messages named below.

### 0.2 Argument checks (shared modules, not part of this group)

The handlers use the shared check modules `electron/main/ipc/validate.js` and
`electron/main/ipc/channel-checks.js`. They are NOT part of this group and stay as they are; the new
files keep using them (or behave exactly the same). The rules this document relies on:

- "Plain object argument" (called `object(depth)` below): `undefined` / `null` count as `{}`.
  Anything else must be a plain object (prototype `Object.prototype` or `null`; arrays, strings,
  numbers, class instances are refused with code `not_object`, field `args`). The object, and
  objects nested in it down to `depth` levels (default 4), must not have an own key named
  `__proto__`, `constructor` or `prototype` (code `forbidden_key`). Typed arrays are not walked.
  More than 20 000 nested objects counts as `forbidden_key`.
- "Clip(n)": a string is cut to its first `n` characters; anything that is not a string becomes `''`.
  Never refuses.
- A refused argument raises a check error that carries `field` and `code`. Each handler turns it into
  its own reply shape (given below). The code words used here: `required`, `not_object`,
  `forbidden_key`, `not_string`, `too_long`, `too_short`, `bad_format`, `not_number`,
  `out_of_range`, `not_boolean`, `not_allowed`, `not_array`, `too_many`, `not_vector`, `bad_length`,
  `invalid_url`, `protocol_refused`, `credentials_refused`, `not_absolute`, `traversal`, plus the
  path syntax codes of `services/fs-policy`.
- "Log line(n)": `undefined` / `null` → `''`; anything else is converted to a string, every run of
  control characters (U+0000–U+001F, U+007F, U+2028, U+2029) becomes one space, and the result is cut
  to `n` characters.

### 0.3 Gates applied OUTSIDE these files (must keep working unchanged)

These gates are not in this group, but they act on every channel of it. A rewrite must keep every
channel name exactly as listed, so that these gates still find it.

1. Preload allowlist (`electron/preload.js`, between the `@generated-ipc-allowlist` markers). Every
   channel registered here is on the list, and the page can invoke nothing else.
   `node tools/check-ipc.js` fails when a listed channel has no handler ("owed") and reports a
   handler that is not listed ("unreachable"). It finds handlers by scanning the source of
   `electron/` for the literal text `ipcMain.handle('<channel>'` or `handle('<channel>'` (quotes or
   back-ticks). Therefore: register every channel with its name as a string literal directly in a
   `ipcMain.handle(` or `handle(` call. Do not build channel names at run time or loop over a table
   of names.
2. IPC sender gate (`electron/main.js`, wraps `ipcMain.handle` before any file registers). A request is
   served only from the top frame of one of the app's own pages; anything else throws
   "Not allowed from this page." and is written to the security log. Because it wraps
   `ipcMain.handle`, handlers must register through `require('electron').ipcMain.handle` (or a
   function that ends there), never through another path.
3. People channel rules (`electron/services/identity/channel-rules.js`, asked by the same sender gate
   for every request, before the handler runs). With People on and its rules enforced, these channels
   of this group ask for `personal_accounts` and are refused with
   `{ ok:false, success:false, code, message, error }` when the person may not:
   `voice-beta:save-config`, `memory:set-option`, `memory:set-paused`, `memory:set-review`,
   `memory:set-digest-cap`, `skills-toggle`, `skills-install-enable`, `skills-delete`, `skills-save`,
   `awareness:configure`. People off, or its rules in the "log" stage: nothing is refused. All other
   channels of this group ask nothing there (a guest may still talk and read).
4. Local-only mode (`electron/services/local-only.js`, installed by `main.js` before any service).
   It wraps the global `fetch`, Node `http(s)` and Electron `net.fetch` / `net.request`, so every
   outgoing request of this group (weather, world feed, skill install) is refused while Local-only is
   on and the host is not local. The handlers here must make network requests only through those
   wrapped functions (Electron `net.fetch`, falling back to the global `fetch`), never through an
   HTTP client of their own.

The gates that ARE inside this group (main window only, Face Lock / signed-out hold, app access,
People rules on a key save, user gesture on an approval, native confirm dialogs) are listed with
each channel and summarised in section 15.

---

## 1. IPC registry (`electron/main/ipc/index.js`)

### Purpose

One place that registers the domain handler files and holds the services they use. `main.js`
registers the handlers early (before windows and services exist) and hands in the services later.
Every handler reads its service through a getter at call time, so a service set later is used by a
handler registered earlier.

### Exports

| Export | Meaning |
|---|---|
| `registerDomainHandlers()` | Called once by `main.js` (a second call would register every channel again, which Electron refuses). Registers, in this order: system (part 10), skills (part 11), awareness (part 7), memory (part 5), Face Lock (part 8), voice beta (part 9), file memory (part 4), visual memory (part 6), People / identity (`identity-handlers.js`, not in this group: `registerIdentityHandlers({ getIdentityService, getMainWindow, getSpeakerEngine })`, where the speaker engine is the voice beta manager), world feed (part 3), weather (part 2). |
| `setMainWindow(win)` / `getMainWindow()` | The main window. |
| `setAwarenessManager(m)` / `getAwarenessManager()` | |
| `setMemoryService(s)` / `getMemoryService()` | The app's own memory service. |
| `setFaceLockManager(m)` / `getFaceLockManager()` | |
| `setVoiceBetaManager(m)` / `getVoiceBetaManager()` | |
| `setFileMemoryService(s)` / `getFileMemoryService()` | The app's own file memory service. |
| `setVisualMemoryService(s)` / `getVisualMemoryService()` | |
| `setIdentityService(s)` / `getIdentityService()` | People. Also read by part 9 for the key-save rule. |
| `setMemoryScope(scope)` | People's per-person memory. A falsy value clears it (stored as `null`). |

Every getter returns exactly what its setter last stored (`null` at start).

### Which service each domain gets

- Memory channels (part 5) get `scope.memory()` while a memory scope is set, otherwise the app's own
  memory service. File memory channels (part 4) get `scope.fileMemory()` while a scope is set,
  otherwise the app's own file memory service. The scope is asked on every request.
- `getMemoryService()` / `getFileMemoryService()` always return the app's own services (never the
  scope's), because `main.js` wires them.
- Awareness, Face Lock, voice beta, visual memory, People: always the service set for them (visual
  memory is not per person).
- Visual memory and People also get the main window getter.

### Callers

- `electron/main.js`: `registerDomainHandlers()` once at start-up after the data folder is made
  (part 12); then the setters as each service is created; `getIdentityService()` from its People gate.
- `electron/main/ipc/skills-handlers.js` reads `getMainWindow()` (dialog parent), and
  `voice-beta-handlers.js` reads `getIdentityService()`, lazily (the two files require each other).

### Tests

- `tests/node/cleanroom-ipc-index.test.js` (7 tests): the 98 channels of this group are registered
  and on the preload allowlist, the "not ready" reply of each domain before services exist, getters
  and setters, a late service, the memory scope, and the People channel-rule list.
- Indirect: `tests/node/identity-ipc-gate.test.js`.

---

## 2. `weather:get` (`electron/main/ipc/weather-handlers.js`)

Exports: `registerWeatherHandlers()`, `cleanCoordsArgs(raw)`.

One channel:

```
weather:get  { lat, lon }  →  the weather service's reply, unchanged
```

- Argument: `object(1)`. `lat` must be a number in [-90, 90], `lon` in [-180, 180], edges included.
  A numeric string of at most 32 characters is accepted (surrounding white space ignored). Missing,
  `null`, `''`, a non-finite number, a boolean, a longer string or an out-of-range value is refused.
  `cleanCoordsArgs(raw)` returns `{ lat, lon }` as numbers or raises the check error.
- Any refused argument answers exactly `{ ok:false, error:'bad_coords' }` (the same reply the weather
  service gives for bad coordinates) and makes no request.
- Otherwise it returns `get(lat, lon)` of ONE weather service instance (`electron/services/weather.js`,
  spec in `docs/cleanroom/pilot.md` section 1), created on first use with
  `createWeather({ fetchImpl, logger: console })`.
- `fetchImpl(url, init)`: Electron `net.fetch` when `net` exists and has a `fetch` function; if that
  call throws at once, or there is no `net.fetch`, the global `fetch`.
- Any other error becomes `{ ok:false, error:<message, at most 160 characters> }`.
- Gates: none of its own. Only coordinates are sent (rounded by the service). Local-only applies
  through `net.fetch` / `fetch` (0.3).

Tests: `tests/node/cleanroom-ipc-weather-handlers.test.js` (6). Service: `cleanroom-weather.test.js`.

---

## 3. `world-feed:*` (`electron/main/ipc/world-feed-handlers.js`)

Exports: `registerWorldFeedHandlers()`, `makeThumbnail(buffer)`.

```
world-feed:get   { force? }  →  snapshot  (see pilot.md section 3: { ok, items, fetchedAt, stale, refreshing, attribution, attributionUrl, error? })
world-feed:open  url         →  { ok:true } | { ok:false, error }
event to the page: world-feed:updated  (snapshot + changed)
```

### The feed instance

- One world feed (`electron/services/world-feed.js`, spec in pilot.md section 3), created on the first
  request with: `cacheFile = <userData>/world-feed.json` (data contract: an existing cache must still
  be found), `fetchImpl` as in part 2 (net.fetch, else global fetch), `makeThumbnail` below,
  `logger: console`.
- Its update listener sends `world-feed:updated` with the update payload to every subscribed window.
  A window whose `webContents` is destroyed, or whose `send` throws, is dropped from the list.

### `world-feed:get`

- Argument `object(1)`. `force` is read as a boolean (truthy / falsy).
- A refused argument → `{ ok:false, error:'Invalid request' }`.
- The asking window (`event.sender`) is subscribed to updates, once, unless it is already destroyed;
  it is removed when it emits `destroyed`.
- Returns the feed's `get({ force })`.
- Any other error: a warning is logged (`[WorldFeed] get failed: …`) and the reply is
  `{ ok:false, error:<message, at most 200 characters, 'unknown error' when empty> }`.

### `world-feed:open`

- The argument is the URL string itself. It must be an `https:` URL without user name or password,
  without white space or NUL, with a host, at most 2048 characters. Then the feed's `open(url)` must
  say it is a link of the current feed.
- A refused URL, or one not in the feed → `{ ok:false, error:'Link is not in the current feed' }`
  (the same words for both), and nothing is opened.
- Otherwise `shell.openExternal(url)` (the system browser) and `{ ok:true }`. If that throws: a
  warning is logged and `{ ok:false, error:<message, ≤ 200> }`.
- Gate: only links that are in the current feed may be opened (the page cannot open any other site).

### `makeThumbnail(buffer)`

- Reads the picture with `nativeImage.createFromBuffer`. An empty picture or a zero width / height →
  `null`.
- Crops the middle of the picture to the ratio 260:180: if the picture is wider than that, the crop
  width is `max(1, round(height × 260/180))` and the full height; otherwise the full width and a
  height of `max(1, round(width × 180/260))`. The crop's x / y are `floor((size − crop) / 2)`.
- Resizes to exactly 260 × 180 with quality `'good'`, encodes JPEG at quality 72, and returns
  `data:image/jpeg;base64,<bytes>`. An empty crop, empty resize or empty JPEG → `null`.

Tests: `tests/node/cleanroom-ipc-world-feed-handlers.test.js` (8). Service: `cleanroom-world-feed.test.js`.

---

## 4. `file-memory:*` (`electron/main/ipc/file-memory-handlers.js`)

Export: `registerFileMemoryHandlers({ getFileMemoryService })`.

| Channel | Argument | Service call |
|---|---|---|
| `file-memory:list` | – | `list()` |
| `file-memory:read` | `{ path }` | `read(clip512(path))` |
| `file-memory:save` | `{ path, text }` | `save(clip512(path), clip65536(text))` |
| `file-memory:delete` | `{ path }` | `remove(clip512(path))` |
| `file-memory:open-folder` | – | see below |

- The service comes from the getter on every request (a non-function getter means none). No service →
  `{ ok:false, enabled:false, reason:'not_initialised' }`.
- Argument: `object(2)`. A refused argument →
  `{ ok:false, reason:'bad_input', text:'Error: invalid input (<field>: <code>).' }` (for example
  `Error: invalid input (args: not_object).`), and the service is not called.
- The service's reply is returned unchanged. A service error →
  `{ ok:false, reason:'error', text:<message, ≤ 200> }`.
- `file-memory:open-folder`: `folder()` of the service; empty → `{ ok:false, reason:'signed_out' }`.
  Otherwise `shell.openPath(folder)`; a non-empty error string →
  `{ ok:false, reason:'open_failed', text:<that string> }`, else `{ ok:true }`.
- Gates: none of its own. With People's memory scope the service is the person's own (part 1).

Tests: `tests/node/cleanroom-ipc-file-memory-handlers.test.js` (7).

---

## 5. `memory:*` (`electron/main/ipc/memory-handlers.js`)

Exports: `registerMemoryHandlers({ getMemoryService })`, `showOverSender(event, method, options)`.

### Common

- The service comes from the getter on every request. No service →
  `{ ok:false, enabled:false, reason:'not_initialised' }` (and no dialog opens).
- The payload `p` is the argument when it is an object (any object, including arrays), else `{}`.
  There is no forbidden-key check on this family.
- The service reply is returned unchanged. Any error (thrown or rejected) →
  `{ ok:false, reason:'error', error:<message, ≤ 200> }`.
- Change events: the first time a service object is used, a listener is attached to its `changed`
  event (once per service object; a new object is wired on its first use). Each event is sent as
  `memory:event` with the same payload to every window that is not destroyed (a failing send is
  skipped).

### Channels (service method and how arguments are passed)

| Channel | Service call |
|---|---|
| `memory:status` | `status()` |
| `memory:remember` | `remember(p)` |
| `memory:forget-query` | `forgetByQuery(p)` |
| `memory:follow-up` | `followUp(p)` |
| `memory:recall` | `recallHybrid(p)` |
| `memory:conversations` | `conversations(p)` |
| `memory:embed-model` | `setEmbeddingModel(p.model)` |
| `memory:embed-reindex` | `indexEmbeddings({ force:true })` |
| `memory:list` | `listMemories(p)` |
| `memory:detail` | `memoryDetail(Number(p.id))` |
| `memory:update` | `updateMemory(Number(p.id), p.patch)` |
| `memory:pin` | `setPinned(Number(p.id), p.pinned === true)` |
| `memory:forget` | `forgetMemory(Number(p.id), { hard: p.hard === true })` |
| `memory:intentions` | `listIntentions(p)` |
| `memory:intention-resolve` | `resolveIntention(Number(p.id), p.status)` |
| `memory:set-paused` | `setPaused(p.paused === true)` |
| `memory:set-digest-cap` | `setDigestCap(p.usd)` |
| `memory:set-review` | `setReviewEnabled(p.enabled === true)` |
| `memory:set-option` | `name:'stateCard'` → `setStateCardEnabled(p.enabled === true)`; `name:'corrections'` → `setCorrectionsEnabled(p.enabled === true)`; any other → `{ ok:false, reason:'bad_option' }` |
| `memory:review-drafts` | `listDrafts()` |
| `memory:review-approve` | `approveDraft(String(p.id ‖ '') cut to 40, { text: p.text cut to 1200 when it is a string, else undefined })` |
| `memory:review-dismiss` | `dismissDraft(String(p.id ‖ '') cut to 40)` |
| `memory:backup` | `backup()` |
| `memory:export` | dialog, then `exportTo(filePath)` |
| `memory:import` | dialog, then `importFrom(filePaths[0])` |

### Export and import dialogs

- `showOverSender(event, method, options)`: the dialog belongs to the window of `event.sender`
  (`BrowserWindow.fromWebContents`) when there is one that is not destroyed; otherwise it opens
  without a parent. A failing window lookup means no parent.
- Export: save dialog with title `Export memory`, default name `jarvis-memory-<YYYY-MM-DD>.json`
  (today, UTC date of the ISO time), filter `JSON` / `json`. Cancelled or no path →
  `{ ok:false, reason:'cancelled' }`.
- Import: open dialog with title `Import memory`, properties `['openFile']`, filters
  `Memory files` with extensions `json, jsonl, ndjson, txt, md, markdown, csv, tsv` (in this order),
  then `All files` / `*`. Cancelled or no file → `{ ok:false, reason:'cancelled' }`. Only the first
  picked file is used.
- Gates: the file path always comes from the native dialog, never from the page. The settings
  channels (`set-option`, `set-paused`, `set-review`, `set-digest-cap`) are on People's channel rules
  (0.3). With People's memory scope the service is the person's own (part 1).

Tests: `tests/node/cleanroom-ipc-memory-handlers.test.js` (10).

---

## 6. `visual-memory:*` (`electron/main/ipc/visual-memory-handlers.js`)

Exports: `registerVisualMemoryHandlers({ getVisualMemoryService, getMainWindow })`,
`imageArg(raw)`, `MAX_IMAGE_CHARS` (= 56 × 1024 × 1024).

### Common

- No service (or a non-function getter) → `{ ok:false, reason:'not_initialised' }`.
- Main-window-only channels (`face-enroll`, `face-rename`, `face-forget`): the main window must exist,
  not be destroyed, and `event.sender` must be its `webContents`; otherwise
  `{ ok:false, reason:'forbidden' }` before anything else (except the no-service reply, which comes
  first).
- Argument `object(4)`.
- A check error → `{ ok:false, reason:'bad_input', text }` where `text` is:
  `That picture path is not usable. Use a picture file on this PC (not a network path).` for the
  field `image.path`; `That picture is too large to keep (over 40 MB).` for code `too_large`;
  otherwise `That request was not valid.`
- Any other error → `{ ok:false, reason:'error', text:<the error's code property, as a string, ≤ 60,
  or 'error'> }`. Never the message (it could carry face numbers).
- The service reply is returned unchanged.

### Shaping helpers

- `side(v)`: `Number(v) > 0` → `min(800, Number(v))`, else `undefined`.
- `imageArg(raw)`: a non-object is `{}`. `clipboard === true` → `{ clipboard:true }`. Else a non-empty
  string `path` → `{ path }` after the local path check (absolute local path, safe syntax: no UNC /
  device namespace, no alternate data stream, no `..`, no reserved name, ≤ 1024; field `image.path`).
  Else a string `data` → `{ data }`, refused with `too_large` (field `image.data`) above
  `MAX_IMAGE_CHARS` characters. Else `{}`.
- Face prints (`templates`): a non-array is `[]`; take the first 12 entries, keep those that are arrays
  of exactly 128 entries, each entry converted with `Number`.
- Frames (`frames`): a non-array is `[]`; take the first 4 frames; a frame that is not an array is
  `[]`; take its first 4 faces; keep faces that are objects with an `embedding` array of exactly 128
  entries; each becomes `{ embedding:<Number of each>, clear:<clear === true> }` (nothing else).

### Channels

| Channel | Service call |
|---|---|
| `visual-memory:photos` | `listPhotos()` |
| `visual-memory:thumb` | `thumbnail(clip512(p.path), side(p.side))` |
| `visual-memory:open` | `openPhoto(clip512(p.path))` |
| `visual-memory:save` | `savePhoto({ image: imageArg(p.image), title: clip200, story: clip8000, people: <array → first 20, each clip80; otherwise clip800 of the value>, feeling: clip200, source: clip20 })` |
| `visual-memory:forget` | `forgetPhoto(clip512(p.path))` |
| `visual-memory:face-status` | `faceStatus()` |
| `visual-memory:face-identify` | `identify(frames(p.frames))` |
| `visual-memory:face-photo` | `facePhoto(side(p.side))` |
| `visual-memory:face-enroll` (main only) | `enrollFace({ templates, name: clip80, photo: <string of ≤ MAX_IMAGE_CHARS, else null>, memory: <object → { title: clip120, story: clip1200, feeling: clip80 }, else null> })` |
| `visual-memory:face-rename` (main only) | `renameFace(clip80(p.name))` |
| `visual-memory:face-forget` (main only) | `forgetFace()` |

Gates: main window only for teaching, renaming and forgetting a face. A picture path is never a
network path. Face numbers only come in; replies carry names and scores only.

Tests: `tests/node/ipc-visual-memory.test.js` (existing, 7);
`tests/node/cleanroom-ipc-visual-memory-handlers.test.js` (9).

---

## 7. `awareness:*` (`electron/main/ipc/awareness-handlers.js`)

Exports: `registerAwarenessHandlers({ getAwarenessManager })`, `cleanLogArgs(raw)`.

| Channel | Manager call |
|---|---|
| `awareness:configure` | `configure({ enabled: args.enabled === true })` (only this key), argument `object(4)` |
| `awareness:snapshot` | `snapshot()` |
| `awareness:screenshot` | `captureScreen()` |
| `awareness:log` | `writeLog(cleanLogArgs(raw))` |

- No manager → `{ ok:false, error:'Awareness manager not initialised' }` (checked first, for every
  channel, before the argument).
- A check error → `{ ok:false, error:'invalid input (<field>: <code>)' }`.
- Any other error → `{ ok:false, error:'Awareness request failed' }` (no detail).
- The manager reply is returned unchanged.
- `cleanLogArgs(raw)`: argument `object(0)` (only the top-level keys are checked for forbidden names;
  `details` may be any nested object). Returns `{ type, message, details }`:
  - `type`: the given string when it matches 1–32 characters of letters, digits, `_ . : -`; else `'info'`.
  - `message`: log line(300).
  - `details`: a string → log line(4000); `undefined` / `null` stay as they are; anything else is
    JSON-encoded then log line(4000); if encoding fails → `'[unserialisable details]'`.
- Event to the page (sent by the manager, not by this file): `awareness:event`.
- Gates: `awareness:configure` is on People's channel rules (0.3). Log entries are always one line.

Tests: `tests/node/cleanroom-ipc-awareness-handlers.test.js` (8).

---

## 8. `facelock:*` (`electron/main/ipc/facelock-handlers.js`)

Exports: `registerFaceLockHandlers({ getFaceLockManager })` and the argument cleaners
`cleanVerifyFace`, `cleanVerifyPin`, `cleanEnroll`, `cleanChangePin`, `cleanDisable` (each takes the
raw argument and returns the cleaned object or raises the check error).

### Status (open to every window)

`facelock:status` → `mgr.status()`; with no manager `{ supported:false, enabled:false, locked:false }`.
No window check (voice in a sub-window must know whether the app is locked).

### Guarded channels

Order of checks for each:

1. No manager → `{ ok:false, reason:'unavailable' }`.
2. `mgr.getWindow()` must be a window that is not destroyed, and `event.sender` must be its
   `webContents`; otherwise `{ ok:false, reason:'forbidden' }`. This comes before the argument check,
   so a sub-window learns nothing about its argument.
3. The argument is cleaned. A check error → `{ ok:false, reason:'bad_input', status }`. It never
   reaches the manager, so it never counts as a failed unlock attempt.
4. The manager call; its reply is returned unchanged. Any error → `{ ok:false, reason:'error', status }`.

`status` in 3 and 4 is `mgr.status()`, or `undefined` when that throws.

| Channel | Argument (all `object(4)`) | Manager call |
|---|---|---|
| `facelock:verify-face` | `embeddings`: required array of at most 8 face prints; `purpose`: optional, `'unlock'` or `'manage'` | `verifyFace({ embeddings, purpose })` |
| `facelock:verify-pin` | `pin`: required string ≤ 32; `purpose` as above | `verifyPin({ pin, purpose })` |
| `facelock:enroll` | `templates`: required array of at most 12 face prints; `pin`: required string ≤ 32; `ticket`: optional string ≤ 128 | `enroll({ templates, pin, ticket })` |
| `facelock:change-pin` | `pin`, `ticket` as above | `changePin({ pin, ticket })` |
| `facelock:disable` | `ticket` as above | `disable({ ticket })` |
| `facelock:lock-now` | – | `{ ok: mgr.lock('manual'), status: mgr.status() }` |

A face print is an array, `Float32Array` or `Float64Array` of exactly 128 finite numbers (field names
`embeddings[i]` / `templates[i]`; codes `not_vector`, `bad_length`, `not_number`). The finer rules
(3–8 probes, 3–12 templates, a 6-digit PIN, tickets) are the manager's.

Gates: main window only for everything that changes or opens the lock. Stored prints and the PIN hash
never leave the main process.

Tests: `tests/node/ipc-facelock.test.js` (existing, 6);
`tests/node/cleanroom-ipc-facelock-handlers.test.js` (6).

---

## 9. `voice-beta:*` (`electron/main/ipc/voice-beta-handlers.js`)

Export: `registerVoiceBetaHandlers({ getVoiceBetaManager })`.

### Argument check (every channel except `voice-beta:reminders`)

Before the handler body, the argument goes through the shared voice beta check
(`channel-checks.js` `voiceBetaArgs(channel, raw)`): `object(4)` plus the per-channel table there
(not part of this group; for example `query` ≤ 4000 for web search, a boolean `on` (optional) for
live, at most 5 staged files, at most 8 images for soul-think). A check error →
`{ ok:false, code:'bad_request', message:'invalid input (<field>: <code>)' }`, before the manager
is asked. The checked object (or `{}`) is what the manager gets.

### Manager and access

- No manager → `{ ok:false, code:'not_ready', message:'Voice Beta manager not initialised' }`.
- "Needs access" channels first ask `mgr.isAllowed()` (the main process's own rule: not behind
  Face Lock and signed in; `main.js` supplies it). Not allowed → `{ ok:false, code:'no_access' }` and
  the manager method is not called.
- Every other channel is always open (stopping, reading and status must work even without access, so
  a conversation can always be ended).
- The manager's reply is returned unchanged.

| Channel | Manager method | Needs access |
|---|---|---|
| `voice-beta:get-config` | `getConfig()` | no |
| `voice-beta:status` | `getStatus()` | no |
| `voice-beta:save-config` | `saveConfig(args)` (see below) | yes |
| `voice-beta:check-provider` | `checkProvider(args)` | yes |
| `voice-beta:ollama-models` | `ollamaModels(args)` | yes |
| `voice-beta:start` | `start(args)` | yes |
| `voice-beta:web-search` | `webSearch(args)` | yes |
| `voice-beta:stage-files` | `stageFiles(args)` | yes |
| `voice-beta:hangup` | `hangup()` | no |
| `voice-beta:live` | `setLive(args)` (the manager itself refuses starting without access, a conversation, the consent, or with Local-only on) | no |
| `voice-beta:work-task` | `workTask(args)` | yes |
| `voice-beta:work-warm` | `workWarm()` | yes |
| `voice-beta:work-idle` | `workIdle()` | no |
| `voice-beta:work-stop` | `workStop(args)` | no |
| `voice-beta:work-status` | `workStatus(args)` | no |
| `voice-beta:tasks` | `tasksCommand(args)` | no |
| `voice-beta:usage` | `usage(args)` | no |
| `voice-beta:token-use` | `tokenUse()` | no |
| `voice-beta:visual-run` | `visualRun(args)` | yes |
| `voice-beta:visual-stop` | `visualStop(args)` | no |
| `voice-beta:world-run` | `worldRun(args)` | yes |
| `voice-beta:world-stop` | `worldStop(args)` | no |
| `voice-beta:soul-think` | `soulThink(args)` | yes |
| `voice-beta:soul-stop` | `soulStop(args)` | no |
| `voice-beta:approve-answer` | see below | no |
| `voice-beta:reminders` | `readReminders()` of `services/voice-reminders.js` → `{ ok:true, items }`; no manager needed, no argument check | – |

### `voice-beta:save-config`: People rule on keys, and a confirmed write

- "Touches keys": the argument has a `keys` object (not an array) with at least one string value
  (a new key, or `''` to remove one).
- When it touches keys, People's rules are asked first, through `services/identity/ipc-gate.js`
  `guardCall({ getService: <getIdentityService() of part 1>, action:'credentials',
  name:'voice-beta:save-config' }, save)`. A refusal is `{ ok:false, code, message }` with `code` one
  of `prove_first`, `not_allowed`, `confirm_needed`, `store_fault`. No service, People off or the
  "log" stage: the save runs. Other settings do not ask this rule (they are still on the
  channel-rule list, 0.3).
- The save: `mgr.saveConfig(args)`. When its reply is not `ok:false` and the manager has a
  `configPath`, the encrypted settings file must be on disk before "saved" is answered:
  `services/key-store.js` `flush(configPath)`; if that resolves to exactly `false` →
  `{ ok:false, code:'save_failed' }`. Otherwise the manager's reply.

### `voice-beta:approve-answer`: the page cannot approve by itself

- No manager → `not_ready` (as above). Argument check as above; a check error → `bad_request`.
- `id = String(args.id ‖ '')`.
- `approved !== true` (a Deny, or anything else): the gesture record for that id is forgotten
  (`services/approval-gesture.js` `shared.forget(id)`, errors ignored) and the reply is
  `mgr.answerApproval({ id, approved:false })`.
- `approved === true`: it counts only if `shared.takeApproval(id, event.sender)` says a real click or
  Enter / Space in the main window came after the question was shown (errors count as no). Then
  `mgr.answerApproval({ id, approved:true })`. Otherwise a warning is logged, a risk is recorded in
  the security log (`recordRisk('approval', { what:'approve_without_gesture' })`, errors ignored),
  the engine is told No (`answerApproval({ id, approved:false })`), and the reply is that answer's
  fields plus `ok:false, code:'no_gesture'`.
- A paired device's signed answer does not come through this channel.

Event to the page (sent by the manager): `voice-beta:state`.

Tests: `tests/node/cleanroom-ipc-voice-beta-handlers.test.js` (8). Existing:
`tests/node/ipc-checked-handlers.test.js`, `tests/node/ipc-channel-checks.test.js`,
`tests/node/approval-gesture.test.js` (IPC test), `tests/node/identity-ipc-gate.test.js`
("voice-beta:save-config asks only when it saves or removes a key"), `tests/node/live-mode.test.js`.

---

## 10. System channels (`electron/main/ipc/system-handlers.js`)

Exports: `registerSystemHandlers()`, `buildFsPolicy(app, paths)`.

### `buildFsPolicy(app, paths)` (also used by `doc-index-handlers.js`)

Returns `createFsPolicy(…)` of `services/fs-policy.js` (not in this group) with exactly these roots:

- Read roots for the user's folders: `documents`, `desktop`, `downloads`, `pictures`, `music`,
  `videos` (from `app.getPath`, a failing name gives `null`); plus the whole user profile (home folder).
- Local drives: on (Visual Hub may read the PC's own local and removable drives). Linux mounts: the
  platform layer's `localMountSource()` when it loads, else `null`.
- Deny roots: `userData`, `appData`, `<home>/AppData`, `<home>/Library`; on Linux also
  `<home>/.local/share/keyrings`, `.local/share/kwalletd`, `.mozilla`, `.var`, `snap`, `.gnupg`,
  `.pki`, `.cache`.
- Extra read roots: the folders listed in `imported_folders.json` (part 12), read on each check,
  filtered with `filterImportedFolders`; unreadable → none.

The file may contain at most ONE operating-system check line (the Linux deny list), see
`tests/node/platform-guard-allowlist.json`. It must not build a regular expression from page input
(`tests/node/system-handlers-policy.test.js` reads the source for that).

### Channels

`visual-hub-capture` `{ x, y, width, height }` (CSS px) →
`{ success:true, path }` | `{ success:false, error }`

- Argument (`channel-checks.js` `captureRect`): a required object; `x`, `y` numbers in
  [-100 000, 100 000]; `width`, `height` in [0, 100 000].
- The page zoom is `event.sender.getZoomFactor()`, `1` when that is 0 / missing. The capture area is
  `x = max(0, round(x × zoom))`, `y = max(0, round(y × zoom))`, `width = round(width × zoom)`,
  `height = round(height × zoom)`. A width or height that is not > 0 → `{ success:false,
  error:'invalid_area' }`.
- `event.sender.capturePage(area)`; an empty picture → `{ success:false, error:'empty_capture' }`.
- Writes the PNG to `<downloads>/jarvis_visual_<epoch ms>.png` and returns its path.
- Any error (including a check error) → `{ success:false, error:<message> }`.

`visual-hub-capture-page` `{ html, width?, height?, title? }` →
`{ success:true, path, width, height }` | `{ success:false, error }`

- Argument (`capturePageArgs`): required object; `html` a string of 1 to 1 500 000 characters;
  `width` / `height` optional numbers in [0, 100 000] (numeric strings allowed); `title` optional
  string ≤ 1000.
- Renders the HTML off screen with `services/visual-page-capture.js` `captureVisualPage({ html, width,
  height })` (its own safety rules apply there) and writes the PNG to
  `<downloads>/jarvis_visual_<slug>_<epoch ms>.png`, or without `<slug>_` when the slug is empty. The
  slug is the title with every character that is not a word character, white space or `-` removed,
  trimmed, white-space runs replaced by `-`, cut to 48, lower case.
- Any error → logged (`[VisualHub] full-page capture failed: …`) and `{ success:false, error }`.

`pick-and-read-files` `{ more? }` → list of `{ name, data, mimeType, path }`

- A native open dialog (parent: the asking window when it can be found) with multi-select and one
  filter `Multimodal Files`: `jpg, png, jpeg, webp, pdf, doc, docx, txt, mp3, wav, mpeg`; when
  `more === true` also `csv, tsv, xlsx, pptx, m4a, ogg`.
- Cancelled, or no list → `[]`. At most the first 5 picked files are used.
- A file is skipped when it is not a regular file, is larger than 50 MiB, or cannot be read (a warning
  with only the error code is logged).
- `mimeType` from the file name (`mime-types`, loaded on first use), else
  `application/octet-stream`. `data` is the file's base64 only for `image/*` types, else `''`.
  `path` is the full path (the brain opens other files itself).

`clipboard-read` → `{ text, html, image }` | `{ error }`

- Through `services/clipboard-compat.js` (Electron's async clipboard): `text`, `html` (`''` when
  none), `image` as a PNG data URL or `null` when there is none.

`clipboard-write` `{ text?, html?, image? }` → `{ success:true }` | `{ error }`

- Argument (`clipboardArgs`): required object; `text`, `html` optional strings ≤ 10 000 000;
  `image` optional string ≤ 40 000 000 that must start with `data:image/<type>;base64,`.
- With `html` or an image: one rich clipboard entry (text, html and PNG together). Otherwise, with
  `text`: plain text. With nothing: nothing is written, still `{ success:true }`.
- Any error → `{ error:<message> }`.

`send-notification` `{ title?, body?, icon? }` → `{ success:true }` | `{ error }`

- Argument (`notificationArgs`): `object(4)`; `title` optional string ≤ 10 000 (cut to 256 for
  display); `body` optional string ≤ 100 000 (cut to 4000); `icon` optional string ≤ 1024.
- The title is `title ‖ 'Jarvis'`, passed through the assistant's chosen name
  (`services/assistant-name.js` `named`). The body is `body ‖ ''`.
- The icon is used only when the read policy allows it, the file exists, is not a folder and ends in
  `.png`, `.jpg`, `.jpeg`, `.ico`, `.bmp` or `.gif`. Otherwise the notice shows without an icon (a UNC
  icon must never make Windows contact a host).

Not registered here on purpose: `get-screen-sources` (no list of screens and windows for the page).

Gates: every path and argument from the page is checked; picked files come only from the native
dialog; file writes go only to the Downloads folder with app-chosen names.

Tests: `tests/node/cleanroom-ipc-system-handlers.test.js` (8). Existing:
`tests/node/ipc-checked-handlers.test.js`, `tests/node/attached-files.test.js`,
`tests/node/system-handlers-policy.test.js`, `tests/node/ipc-channel-checks.test.js`.

---

## 11. `skills-*` (`electron/main/ipc/skills-handlers.js`)

### Exports

`registerSkillsHandlers({ confirm? })`, `getCustomSkillsDir()`, `getSkillsLibrary()`,
`setSkillsGate(fn)`, `saveSkill(lib, args, confirm?)`, `undoSkill(lib, args, confirm?)`,
`setSkillSaveConfirm(fn)`, `checkSaveArgs(args)`, `isUnchangedSave(lib, args)`,
`MAX_SAVE_BODY_BYTES` (= 200 × 1024), `buildSaveDialog(info)`, `permissionChange(lib, args)`,
`buildInstallDialog(info)`, `getSkillInstaller()`, `registerSkillInstallHandlers(handle, getInstaller?)`.

### Folders (data contract)

- Skills folder: `<documents>/Jarvis Data/skills/custom`. It must never move: skills written by earlier
  versions are there on real installs, and the Claude brain reads it through a plugin junction.
- History folder (earlier versions): `<documents>/Jarvis Data/skills/history`.
- Plugin folder (app-private; only the plugin manifest and the junction): `<userData>/skills-plugin`.
- One skills library (`services/skills/library.js` `SkillsLibrary`, not in this group) for the IPC
  handlers and the voice engine, made on first use with: the skills folder getter, the plugin folder,
  `trash = shell.trashItem(folder)`, a log function (`warn` → console.warn, else console.log),
  `appVersion = app.getVersion()`, the history folder getter.
- One installer (`services/skills/install.js` `createSkillInstaller`) made on first use with: the
  library, `userDataDir`, `fetchImpl` = `services/safe-fetch` `safeFetch`, `localOnly` =
  `services/local-only` `enabled()`, the install confirm dialog, `appVersion`.

### The hold (Face Lock or signed out)

- `setSkillsGate(fn)`: `fn()` true means the window may act. A non-function puts back "always may".
  `main.js` sets it to its rule (not locked, and signed in).
- "Held" = `fn()` is false, or `fn()` throws.
- Held reply for the editor channels: `{ error:'Jarvis is locked or signed out.', code:'locked' }`;
  for the install channels `{ ok:false, code:'locked' }`. Held requests ask no dialog and change
  nothing.
- Held: `skills-save`, `skills-undo`, `skills-delete`, `skills-toggle` with `enabled !== false`
  (turning on; no `enabled` means on), `skills-install`, `skills-install-enable` with
  `enabled === true`. Always open: turning off, reading, listing, opening the folder, install status
  and preview.

### Save confirmation (a native dialog the page cannot click)

- `setSkillSaveConfirm(fn)`: replaces the confirmation (tests); a non-function puts back the native
  dialog. `registerSkillsHandlers({ confirm })` sets it when given.
- `checkSaveArgs(args)` returns `''` or one error text (in this order):
  `Nothing to save.` (not an object); `Give the skill a name.` (name not a non-blank string);
  `Add a description, so the assistant knows when to use it.` (description not a string);
  `"When to use" must be text.` (whenToUse present and not a string);
  `Add instructions: the steps the assistant should follow.` (content not a string);
  `The instructions are too long (over 200 KB). Move reference material into separate files in the skill folder.`
  (content over 200 × 1024 UTF-8 bytes); `That skill could not be found.` (originalName present and
  not a string); then the library's manifest check of `version`, `permissions`, `requires`.
- `isUnchangedSave(lib, args)`: true only when the save writes back exactly what the stored skill
  holds: same folder (the slug of the name equals `originalName`), same permissions (when sent),
  same normalised version (when sent; empty → `0.0.0`), same requires (app and sorted platforms, when
  sent), same trimmed description and when-to-use, and the same body after normalising line ends
  (CRLF → LF), leading blank lines and trailing white space.
- `permissionChange(lib, args)` → `{ before, after, added }`: before = the stored skill's permissions
  (none for a new skill); after = the parsed known permissions sent, or `before` when none are sent;
  added = in after but not before.
- `saveSkill(lib, args, confirm)`: the check text → `{ error }`. Unless unchanged, `confirm(info)` with
  `{ name: <slug or trimmed name>, description: <trimmed>, body: <content>, addedPermissions? }`
  (only when permissions grow). Anything but an explicit `true` →
  `{ error:'Not saved: you cancelled.', cancelled:true }`. Then `lib.save({ name, description,
  whenToUse, body, originalName ‖ '', version, permissions, requires })`; failure → `{ error }`;
  success → `{ success:true, skill, folderName: skill.name }`. Any thrown error (including from the
  dialog) → `{ error:'Failed to save skill: <message>' }`, and nothing is written.
- `undoSkill(lib, args, confirm)`: no earlier version →
  `{ error:'There is no earlier version of this skill to go back to.' }`; `confirm({ name,
  description, body, undo:true })` showing the text that comes back; not `true` →
  `{ error:'Not changed: you cancelled.', cancelled:true }`; then `lib.undo(name)` →
  `{ success:true, skill }` or `{ error }`; thrown → `{ error:'Failed to undo: <message>' }`.
- `buildSaveDialog({ name, description, body, addedPermissions, undo })` → `{ message, detail }`:
  - The preview is the body cut to 400 characters plus `…` when longer.
  - Undo: message `Put back the earlier version of skill "<name>"?`; the detail says the assistant
    will use the earlier version from now on and the current text is kept, then the description and
    the preview.
  - Otherwise: message `Save skill "<name>"?`, or `Save skill "<name>" with new permissions?` when
    permissions are added. The detail lists each added permission (`• <describePermission(p)>`) under
    `This save gives the skill new permissions:`; when one of them is in the library's
    `CONFIRM_PERMISSIONS` it adds that the skill will be able to run commands or change files on this
    PC and to save only if you trust it; then that the assistant will be able to use this skill from
    now on; then the description and the preview.
- The native dialog: buttons `Save` / `Cancel` (`Put back` / `Cancel` for undo), Cancel is the
  default and the cancel id, no link style, title `Save skill` (`Undo skill change`), type `warning`
  when permissions are added, else `question`, parented to the main window when it exists. Only the
  first button counts as yes.

### Install (from a known name or a GitHub link)

- `buildInstallDialog({ name, description, whenToUse, body, source, permissions, dropped, flags })` →
  `{ message, detail }`, both passed through the assistant's chosen name:
  - message `Install skill "<name>" from the web?`
  - detail, in order: `From: <source>`; a paragraph that the skill comes from the web, its text is
    treated as untrusted, it can never approve an action by itself, and while it is on, commands, file
    changes, background tasks and schedules ask first in every chat; either `It says it may:` with a
    `• <describePermission(p)>` line each (plus `Only install it if you trust where it comes from.`
    when one is a confirm permission) or a line that it does not say which tools it needs, so it is
    not limited to any; `Not installed from its settings: <dropped, comma separated>` when some were
    dropped; `Warning: its text <…>.` naming each flagged rule once, with the words
    `tries to change the assistant's rules` (override), `asks to send data somewhere` (exfiltration),
    `has hidden characters` (invisible), else the rule name, joined by ` and `;
    `What it does: <description>`; `When to use it: <whenToUse>` only when it is not blank; the body
    preview cut to 600 characters plus `…`.
- Native dialog: buttons `Install` / `Cancel`, Cancel default, type `warning`, title `Install skill`.
- `registerSkillInstallHandlers(handle, getInstaller)` registers four channels through `handle`; every
  error → `{ ok:false, code:'failed', message:<≤ 200> }`; a bad argument →
  `{ ok:false, code:'bad_request' }`:

| Channel | Rule | Installer call |
|---|---|---|
| `skills-install-status` | – | `status()` |
| `skills-install-enable` | held and `enabled === true` → locked; `enabled` must be a boolean | `setEnabled(enabled)` |
| `skills-install-preview` | `source` a string ≤ 2000 | `preview(source)` |
| `skills-install` | held → locked; `token` a string ≤ 64; `name` absent or a string ≤ 80 | `install({ token, name })` |

  The page never sends the skill text: it installs only what a preview fetched (by token).
  Local-only refuses before any download (installer). The fetch goes through `safeFetch`.

### Editor channels

| Channel | Reply |
|---|---|
| `skills-get-all` | `{ success:true, skills: lib.list() }`; error → `{ error:'Failed to load skills: <message>' }` |
| `skills-load-content` `{ name }` | the skill of `String(name ‖ '')`; unknown → `{ error:'Skill "<name>" not found' }`; found → `{ success:true, content: body, metadata:{ name, description, whenToUse, version, permissions, requires }, files, enabled, hasPrevious:<=== true>, usable, problems, warnings, version, permissions, permissionsDeclared, needsConfirmation, requires }`; error → `{ error:'Failed to load skill: <message>' }`. A skill that is off or broken still opens. |
| `skills-save` | held → locked; else `saveSkill(library, args)` |
| `skills-undo` | held → locked; else `undoSkill(library, args)` |
| `skills-delete` `{ name }` | held → locked; `lib.remove(name)` (to the bin) → `{ success:true }` or `{ error }`; thrown → `{ error:'Failed to delete skill: <message>' }` |
| `skills-toggle` `{ name, enabled }` | turning on while held → locked; `lib.setEnabled(name, enabled !== false)` → `{ success:true }` or `{ error }`; thrown → `{ error:'Failed to toggle skill: <message>' }` |
| `skills-open-folder` `{ name? }` | no name: the skills folder; a name that is not found → `{ error:'That skill could not be found.' }`; else that skill's folder. `shell.openPath`; an error string → `{ error }`, else `{ success:true }`; thrown → `{ error:'Failed to open the folder: <message>' }` |

Gates: the Face Lock / signed-out hold above; the native save / undo / install confirmation; People's
channel rules on `skills-save`, `skills-delete`, `skills-toggle`, `skills-install-enable` (0.3);
Local-only and safe fetch for installs.

Tests: `tests/node/cleanroom-ipc-skills-handlers.test.js` (10). Existing:
`tests/node/skills-save-confirm.test.js`, `tests/node/skill-history.test.js`,
`tests/node/skill-install.test.js`, `tests/node/skill-manifest.test.js`.

---

## 12. Data folders and paths (`jarvis-bootstrap.js`, `paths.js`)

These names are a data contract. Files written by earlier versions must still be found; a rename
loses the user's data.

### `electron/main/shared/paths.js`

Export `createPaths(app)` → an object of getters. Each returns `path.join(app.getPath('userData'), <name>)`,
asking `app.getPath('userData')` on every call:

| Getter | File name |
|---|---|
| `getUserProfilePath` | `user_profile.json` |
| `getFolderConfigPath` | `imported_folders.json` |
| `getSecretKeyPath` | `secret_key.json` |
| `getGroqKeyPath` | `groq_key.json` |
| `getOpenAIKeyPath` | `openai_key.json` |
| `getOpenRouterKeyPath` | `openrouter_key.json` |
| `getChatsPath` | `chats.json` |
| `getWhatsAppSettingsPath` | `whatsapp_settings.json` |
| `getGoogleAuthPath` | `google_oauth.json` |

(Context, not in this file: `main.js` pins `userData` to `<appData>/jarvis` before anything runs, or
to the test profile name in development.)

### `electron/main/bootstrap/jarvis-bootstrap.js`

Export `ensureJarvisDirectories(app)` → the data folder path, or `null` on failure. Never throws.

- The data folder is `<documents>/Jarvis Data` (flat layout: no hidden subfolder, no `memory/`
  subfolder; skills keep their own `skills/` subfolder, part 11).
- Creates the folder (with parents) when missing.
- Writes `SOUL.md` (the persona) only when it does not exist: a short default persona paragraph in
  UTF-8 (a composed, formal, loyal butler-style assistant). The exact wording is free; it must not be
  empty.
- Writes `MEMORY.md` only when it does not exist, with exactly the text
  `- [System] Jarvis Memory System Initialized.` (no line break at the end).
- Never overwrites, changes or removes an existing file.
- Logs one line per created item and a final ready line; on any error logs it and returns `null`.
- Called once by `main.js` at start-up, before `registerDomainHandlers()`.

Other file names in this group (data contracts listed in their parts): `<userData>/world-feed.json`
(part 3), `<userData>/skills-plugin` and `<documents>/Jarvis Data/skills/custom` and `/history`
(part 11), `<downloads>/jarvis_visual_*.png` (part 10).

Tests: `tests/node/cleanroom-bootstrap-paths.test.js` (5).

---

## 13. Esc guard (`jarvis-computer/esc_guard.py`)

### Purpose

While the agent controls the screen, the user's natural way to stop it is the Esc key. The agent also
presses Esc itself (to close menus). Windows marks every key that software sends ("injected"), so:
the user's own Esc stops the task and does not reach the app; the agent's Esc is left alone. Only a
lone Esc counts: Esc with Shift, Ctrl, Alt or Win (Task Manager, Alt+Esc, Ctrl+Alt+Esc, the app's
own backup shortcut) passes through untouched.

Imported by the HUD process (part 14) with `from esc_guard import EscGuard`. The HUD must keep
working without it (an import failure means no hook).

### Public API

`EscFilter(is_down=None, take=None)` (pure, no Windows):

- `is_down(vk) -> bool`: is the key down right now (default: always true). `take() -> bool`: whether
  the user's Esc is taken from the app (default: always true).
- `feed(vk, down, injected) -> (swallow, fire)`, one call per key event:
  1. Injected keys: `(False, False)`.
  2. Modifier keys (virtual-key codes `0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0–0xA5`): remembered as seen
     down on key-down, forgotten on key-up; `(False, False)`.
  3. Any key other than Esc (`0x1B`): `(False, False)`.
  4. Esc down while an Esc of ours is held (auto-repeat): `(taken, False)` with the `taken` decided at
     its first key-down.
  5. Esc down otherwise: if any modifier seen down is still down now (both must be true; a modifier
     whose key-up was missed but is not down any more no longer counts, and one held only by the agent
     was never seen) → `(False, False)`. Else this Esc becomes ours, `taken = bool(take())` is decided
     now, and the result is `(taken, True)`.
  6. Esc up after an Esc of ours: `(taken, False)`, and the Esc is no longer ours (the key-up follows
     its key-down: an app never gets half a key press). Esc up otherwise: `(False, False)`.

`EscGuard(on_escape)`:

- `take` attribute (default `True`), read on every Esc key-down: `True` = the user's Esc is taken
  from the app (a task runs); `False` = it still fires but also reaches the app (only a walkthrough
  ring or a drawing shows).
- `armed` (property): a hook session is installed and its thread is alive.
- `arm(timeout=1.0) -> bool`: not on Windows → `False`. Already armed → `True`. Otherwise starts a new
  session (a daemon thread named `esc-guard`) that installs a low-level keyboard hook
  (`WH_KEYBOARD_LL`, first with the module handle of the process, then with none), waits up to
  `timeout` for it, and returns whether it was installed. A failure logs a warning (the other stop
  ways keep working).
- `disarm()`: ends the current session (if any): marks it cancelled, waits up to 1 s for its thread
  to be ready, posts a quit message to that thread, joins it for up to 1 s, and the hook is removed.
  Each `arm()` after that is a fresh session.
- `on_escape()` is called on the hook thread, inside the hook, once per user Esc press; it must return
  at once (the HUD only puts a message on its queue). The hook callback does no I/O.
- In the hook: for key-down messages (`WM_KEYDOWN`, `WM_SYSKEYDOWN`) and key-up messages it feeds
  the filter with the key code, down / up and the injected flag (`LLKHF_INJECTED`); `fire` calls
  `on_escape`; `swallow` returns 1 (the key is eaten); anything else, and any message that is not a
  key action, goes on to the next hook. Any exception inside the hook is swallowed and the key goes on
  (an exception escaping the hook would jam the keyboard).
- The key state reader uses the high bit (0x8000) of the asynchronous key state.

Known limits (by design): no keys from an elevated window in front, and Remote Desktop or the
on-screen keyboard send injected keys (the title-bar Stop and Ctrl+Alt+Esc still work).

The file may contain at most ONE operating-system check line (see
`tests/node/platform-guard-allowlist.json`).

Tests: `jarvis-computer/tests/test_esc_guard.py` (existing, 26: the filter rules, arm / disarm, the
hook with a fake Windows). No new tests were needed.

---

## 14. Overlay HUD process (`jarvis-computer/overlay_hud.py`)

### Purpose

A separate Python process (Windows) that `electron/services/computer-overlay.js` starts on the
computer runtime while the agent controls the screen. It draws, on top of everything and left out of
every screenshot: a glow round the edges of every screen, a soft light following the cursor (a ripple
on a click), and a status card at the top centre of the main screen. It also shows the "show me how"
pointer, the engine's action marks, a walkthrough's ring, free drawings and the recording sign, and
it owns the Esc hook (part 13). Python is used because a Windows layered window can be excluded from
capture correctly, which an Electron transparent window cannot (it turns black in screenshots).

Start: `python overlay_hud.py` (stdin / stdout protocol below). `python overlay_hud.py --demo` plays a
built-in sequence. Logging goes to stderr; level from the `JARVIS_OVERLAY_LOG` environment variable
(default `INFO`). The process makes itself per-monitor DPI aware before anything else.

### Line protocol (NDJSON: one JSON object per line, UTF-8)

stdin (Electron → HUD). Blank lines are skipped. A line that is not JSON answers
`{"event":"error","message":"invalid json"}`. End of input ends the process (like `shutdown`).
Commands are applied on the HUD's own thread, in order.

```
{"cmd":"state","state":{"phase":"running","id":"t1","task":"…","source":"voice","step":3,"maxSteps":50,"thought":"…","startedAt":1712345678901,"history":[…],"summary":"…","status":"done","steps":3,"finishedAt":…,"leaving":true,"loadingFor":4}}
{"cmd":"hide"}
{"cmd":"expand","value":true}
{"cmd":"pointer","pointer":{"steps":[{"x":10,"y":20,"label":"Click File"}],"index":0}}      (or "pointer":null)
{"cmd":"marks","marks":{"active":true,"target":{…}|null,"ripple":{…}|null,"refused":{…}|null,"ring":{…}|null,"draw":{…}|null}}
{"cmd":"recording","recording":{"elapsed_ms":12000,"steps":4}|null,"seq":7}
{"cmd":"snapshot","path":"…"}      (debug)
{"cmd":"ping"}
{"cmd":"shutdown"}
```

stdout (HUD → Electron). Each event is one line: `{"event":"<name>", …fields}` with `event` first,
written with non-ASCII characters kept as they are (not `\u` escapes), flushed at once.

```
{"event":"ready","screen":{"width":1920,"height":1080},"scale":1.0,"screens":2,"pid":1234}   first line, main screen size and scale
{"event":"layout","pill":[x,y,w,h],"panel":[x,y,w,h]|null}                                    the card's screen rectangles after each redraw
{"event":"stop","id":"t1","via":"esc"}                                                       the user's Esc during a starting / running task
{"event":"guide_stop","via":"esc"}                                                           Esc while a walkthrough ring shows and no task runs
{"event":"draw_stop","via":"esc"}                                                            Esc while a drawing shows and no task runs
{"event":"pointer","action":"next"|"done"|"gone"}                                            pointer card buttons, or its place is on no screen
{"event":"recording","seq":7,"shown":true|false}                                             answer to a recording command with a whole-number seq
{"event":"pong"}                                                                             answer to ping
{"event":"snapshot","path":"…"}  /  {"event":"error","message":"…"}                          debug snapshot result / error
```

### Command behaviour

- `state`: the new task state (a missing or empty state counts as `{"phase":"idle"}`). Live phases are
  `starting`, `running`, `stopping`. The Esc hook is set first (so the card's hint tells the truth in
  the same frame): live → armed and taken; not live but a walkthrough ring or a drawing shows → armed
  and watched (not taken); else disarmed. Then the card and the glow follow the state: live → glow on
  (blue, fading in); `done` → glow tone by `status` (`done` green; `failed` / `error` red; `stopped`,
  `interrupted`, `max_steps` and unknown amber) and fading out; `idle` → fading out.
- `esc_key` (internal, from the hook): during `starting` / `running` → event `stop` with the task id
  and `via:"esc"`. Otherwise: a walkthrough ring showing → `guide_stop`; a drawing showing → the
  drawing is taken down at once and `draw_stop`, then the Esc hook is set again for what remains.
  During `stopping` nothing is sent again.
- `hide`: the state becomes idle, the hook is disarmed, the card, the glows (alpha 0) and the cursor
  light are hidden, and all action marks and the walkthrough ring go. The pointer, a free drawing and
  the recording sign are NOT taken down by `hide` (a drawing keeps Esc watched).
- `expand`: opens (`value` true, or no value) or closes the card's details panel.
- `pointer`: the "show me how" ring and card (see below). `null` (or nothing usable) takes it down.
- `marks`: the action marks, walkthrough ring and free drawing (rules in `jarvis-computer/overlay_marks.py`,
  not in this group); then the Esc hook is set again (a task running keeps Esc taken; only a ring or
  a drawing → watched).
- `recording`: the recording sign on (`recording` object) or off (`null` or unusable). A failure to
  draw it is logged and the sign is destroyed (never assumed shown). When `seq` is an integer (not a
  boolean) the HUD answers `recording` with that `seq` and whether the sign is on screen now (the app
  starts the recording only after `shown:true`).
- `snapshot`: writes a debug picture of the card and the main glow over a grey background to `path`
  (default `overlay-snapshot.png`); answers `snapshot` or `error`.
- `ping` → `pong`. `shutdown` → the main loop ends. Unknown commands are ignored.
- On exit: the hook is disarmed and every window is destroyed.

### Esc hook timing

- Windows silently removes a low-level hook that once answered late. While the hook should stay on,
  it is re-installed when it has been armed for more than 30 s (taken off and put back on the next
  command that sets it).
- No Esc module → no hook; the HUD runs and the card's hint shows the backup keys.

### Windows (all layered, per-pixel alpha)

Every window: a popup, topmost, tool window (no taskbar button), never activated, excluded from screen
capture (`WDA_EXCLUDEFROMCAPTURE`, 0x11; errors ignored). All are click-through (mouse goes to what is
below) EXCEPT the pointer card, which takes clicks on its two buttons without taking focus from the
user's app (mouse activation answered "no activate", hand cursor over it). The agent never sees these
windows, so a click-catching window would make the agent click into something it cannot see.

- Glow: one window per screen, covering that screen, edges only (rounded rectangle falloff), slowly
  rotating colours of one family, breathing; tone colours `live` blue, `ok` green, `warn` amber, `bad`
  red; tone changes blend over 0.6 s; fade in about 0.9 s, out about 1.4 s; hidden when fully faded.
- Cursor light: one small window that follows the real cursor while a task is live (or flies to a
  pointer-preview target), with a ripple when the cursor jumps more than 70 px during `running` and the
  engine sends no real marks.
- Card: on the main screen, centred at its top, never taking the mouse. It shows the app name
  `Jarvis Agent`, a status chip (`Starting`, `Working`, `Stopping`, or the end label: `Done`,
  `Couldn't finish`, `Error`, `Stopped`, `Paused`, `Step limit`, else the raw status or `Finished`), the
  source (`via Voice`, `via Hermes`), the current thought (or `Waking up the agent…` with seconds after
  5 s, `Releasing the mouse…`, `Looking at the screen…`), steps (`Up to N steps`, `Step N of M`,
  `Step N`), elapsed time `m:ss` (from `startedAt` to `finishedAt` or now), a progress bar, and a hint
  line `Move your mouse to pause · Esc to stop` (`Ctrl Alt Esc to stop` when the Esc hook is not on).
  The details panel (the whole task and the last 8 steps with thought, action and time; `Waiting for
  the first step…` when none) opens while the real cursor is over the card and closes 0.6 s after it
  leaves (checked from the cursor position each frame, since the window gets no mouse messages). After
  each redraw of its static part it sends `layout`. It slides in when a task appears and out when the
  state carries `leaving`.
- Pointer: a breathing ring (with an arrow) at the step's point, click-through, and a card beside it
  (first choice below-right, then below-left, above-right, above-left; pushed inside the screen if
  none fits) with the step text, `Step i of n` and Next / Done (only Done on the last or single step).
  At most 8 steps; labels are one line of at most 160 characters; points beyond ±100 000 are dropped;
  the index is kept inside the steps. A point on no screen → `pointer` `gone` and nothing is shown.
- Action marks, ring, drawing, recording sign: as `overlay_marks.py` rules say; all click-through.

### Screens

The screen layout is read at start and every second (`jarvis-computer/desktop_layout.py`). When it
changes (a screen added, removed, moved, rescaled, or a new main screen), the glows, the cursor light
and the card are rebuilt for the new layout, and the current state, expanded flag, Esc hint, pointer,
marks, ring, drawing (its clock goes on) and recording sign (its time kept) are shown again in their
new places. Without a readable layout, the main screen's size is used.

### Frame loop

About 60 frames per second: apply queued commands, pump window messages, check the layout every
second, draw (glows every 4th frame, card every 2nd, pointer every 2nd, recording sign every 6th),
never letting a drawing error end the loop (logged). While idle the glows and cursor light are hidden.

The file may contain at most ONE operating-system check line (see
`tests/node/platform-guard-allowlist.json`).

Tests: `jarvis-computer/tests/test_cleanroom_overlay_hud.py` (17, the protocol and the hook rules).
Existing: `test_overlay_render.py`, `test_pointer_hud.py`, `test_overlay_recording.py`,
`test_walkthrough_ring.py`, `test_overlay_draw.py`, `test_overlay_marks.py`, `test_pointer_preview.py`
(all in `jarvis-computer/tests/`). Electron side of the same protocol: `tests/node/eyes-pointer.test.js`,
`overlay-draw.test.js`, `walkthrough-ring.test.js`, `teach-recorder.test.js`,
`screens-look-sign.test.js`, `linux-computer-control.test.js`.

---

## 15. Gates in this group (must not get weaker)

| Gate | Channels | Refusal |
|---|---|---|
| Main window only | `facelock:verify-face`, `verify-pin`, `enroll`, `change-pin`, `disable`, `lock-now` | `{ ok:false, reason:'forbidden' }` |
| Main window only | `visual-memory:face-enroll`, `face-rename`, `face-forget` | `{ ok:false, reason:'forbidden' }` |
| Face Lock or signed out (window may not act) | `skills-save`, `skills-undo`, `skills-delete`, `skills-toggle` (turning on), `skills-install`, `skills-install-enable` (turning on) | `{ error:'Jarvis is locked or signed out.', code:'locked' }` / `{ ok:false, code:'locked' }` |
| App access (`isAllowed`: not locked, signed in) | `voice-beta:save-config`, `check-provider`, `ollama-models`, `start`, `web-search`, `stage-files`, `work-task`, `work-warm`, `visual-run`, `world-run`, `soul-think` | `{ ok:false, code:'no_access' }` |
| People rules, `credentials` (in the handler) | `voice-beta:save-config` when it sets or removes a key | `{ ok:false, code, message }` |
| People rules, `personal_accounts` (main's IPC gate) | `voice-beta:save-config`, `memory:set-option`, `memory:set-paused`, `memory:set-review`, `memory:set-digest-cap`, `skills-toggle`, `skills-install-enable`, `skills-delete`, `skills-save`, `awareness:configure` | `{ ok:false, success:false, code, message, error }` |
| A real user gesture | `voice-beta:approve-answer` with approved | answered No, `code:'no_gesture'` |
| Native confirm dialog | `skills-save` (changed), `skills-undo`, `skills-install` | cancelled reply |
| Native file dialog chooses the path | `memory:export`, `memory:import`, `pick-and-read-files` | – |
| Only links of the current feed | `world-feed:open` | `Link is not in the current feed` |
| Local paths only, read policy | `visual-memory:save` image path, `send-notification` icon | `bad_input` / no icon |
| Local-only | network of `weather:get`, `world-feed:*`, skill install; `voice-beta:live` (manager) | the guard's refusal |
| Sender frame and preload allowlist | every channel | thrown / blocked in preload |

---

## 16. Summary of test coverage

| Part | Existing tests before stage 1 | Clean-room tests added | Count |
|---|---|---|---|
| 1 IPC registry | indirect (`identity-ipc-gate.test.js`) | `tests/node/cleanroom-ipc-index.test.js` | 7 |
| 2 weather:get | none (service: `cleanroom-weather.test.js`) | `tests/node/cleanroom-ipc-weather-handlers.test.js` | 6 |
| 3 world-feed | none (service: `cleanroom-world-feed.test.js`) | `tests/node/cleanroom-ipc-world-feed-handlers.test.js` | 8 |
| 4 file-memory | none | `tests/node/cleanroom-ipc-file-memory-handlers.test.js` | 7 |
| 5 memory | none | `tests/node/cleanroom-ipc-memory-handlers.test.js` | 10 |
| 6 visual-memory | `ipc-visual-memory.test.js` | `tests/node/cleanroom-ipc-visual-memory-handlers.test.js` | 9 |
| 7 awareness | none | `tests/node/cleanroom-ipc-awareness-handlers.test.js` | 8 |
| 8 facelock | `ipc-facelock.test.js` | `tests/node/cleanroom-ipc-facelock-handlers.test.js` | 6 |
| 9 voice-beta | `ipc-checked-handlers`, `ipc-channel-checks`, `approval-gesture`, `identity-ipc-gate`, `live-mode` | `tests/node/cleanroom-ipc-voice-beta-handlers.test.js` | 8 |
| 10 system | `ipc-checked-handlers`, `attached-files`, `system-handlers-policy`, `ipc-channel-checks` | `tests/node/cleanroom-ipc-system-handlers.test.js` | 8 |
| 11 skills | `skills-save-confirm`, `skill-history`, `skill-install`, `skill-manifest` | `tests/node/cleanroom-ipc-skills-handlers.test.js` | 10 |
| 12 bootstrap / paths | none | `tests/node/cleanroom-bootstrap-paths.test.js` | 5 |
| 13 esc_guard | `jarvis-computer/tests/test_esc_guard.py` (26) | none needed | 0 |
| 14 overlay_hud | seven HUD test files (see part 14) | `jarvis-computer/tests/test_cleanroom_overlay_hud.py` | 17 |

All added tests use only the public surface (channels through a fake `ipcMain`, exports, files on
disk, the stdin / stdout protocol) with fake services, windows, dialogs and network. They pass
against the current code and are the acceptance tests for the stage-2 rewrite. Source-reading checks
that also apply to a rewrite: `tools/check-ipc.js` (literal channel names), `tests/node/platform-guard.test.js`
(OS check line counts), `tests/node/system-handlers-policy.test.js` (no RegExp from the query).
