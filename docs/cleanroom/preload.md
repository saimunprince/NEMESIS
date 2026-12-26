# Clean-room group "preload": behaviour specification (stage 1)

Status: stage 1 (specification) for the PROV-01 file `electron/preload.js` (33.0 % of its words in
8-word runs shared with the port commit `6e16a03`, remeasure of 24 Dec 2026). Format as
`docs/cleanroom/pilot.md` and `engine-b.md`. It says what the file must do, not how the current
file does it. Do not read the current file, its history or `6e16a03` while implementing; work from
this document, the tests named below and the callers.

## 1. Purpose

`electron/preload.js` is the only bridge between the app's web page (renderer, no Node, context
isolation on) and the Electron main process. It:

1. holds the **allowlist** of IPC channels the page may call (`invoke` or `send`);
2. exposes two globals to the page through `contextBridge.exposeInMainWorld`: `jarvisConfig` and
   `electronAPI`;
3. refuses every channel that is not on the list, in a way the page's IPC client recognises.

The main process loads it for the main window and every side window that uses the app page
(`electron/main.js` `webPreferences.preload`, `electron/services/*` windows through the shared
web-preferences helper). It runs in Electron's sandboxed preload context: the only module it may
`require` is `electron` (test: "the preload needs only the electron module").

## 2. Public API (what the page sees)

### 2.1 `window.jarvisConfig`

- Exposed **first**, before `electronAPI`, so it exists before any page script runs.
- Value: a **frozen shallow copy** of the answer to `ipcRenderer.sendSync('app-config:sync')`
  (main: `ipcMain.on('app-config:sync', ...)` in `electron/main.js`, which sets
  `event.returnValue` to the owner config plus `language`, `languageRule`, `assistantName`, `os`,
  `windowControls`).
- If `sendSync` throws, or answers `null`/`undefined`/a falsy value, the value is a frozen empty
  object `{}`. The preload never throws because of this call.
- The call is made exactly once, at load time, with no extra arguments.
- Readers: `src/renderer/services/ownerConfig.ts` (fallback when the async `app-config:get` does not
  answer), `src/renderer/i18n/*.ts` (language, system words, assistant name at start-up),
  `src/renderer/features/presence/protocol.ts`, the renderer test fakes.

### 2.2 `window.electronAPI`

An object with exactly three function members (no more): `invoke`, `send`, `on`. Typed in
`src/renderer/types/ipc.ts` as `ElectronBridge`; wrapped by `src/renderer/services/ipc.ts`
(`createIpcClient`).

| Member | Signature | Behaviour |
|---|---|---|
| `invoke` | `(channel, ...args) => Promise` | Channel on the list (a string, exact, case-sensitive, no trimming): returns `ipcRenderer.invoke(channel, ...args)` unchanged (same arguments, same promise result or rejection). Otherwise: returns a **rejected** promise (it must not throw synchronously) with an `Error` (section 4); `ipcRenderer.invoke` is not called. |
| `send` | `(channel, ...args) => undefined` | Channel on the list: `ipcRenderer.send(channel, ...args)`. Otherwise: nothing is sent, nothing is thrown, the refusal is logged (section 4). Returns `undefined` either way. |
| `on` | `(channel, callback) => unsubscribe` | Main-to-page events. Checked against a separate **event list** (added at stage 2, closing owner finding O-1): only the event channels the renderer subscribes to (every `EventMap` key in `src/renderer/types/ipc.ts` plus the locally typed listeners `awareness:event`, `presence:wallpaper-*`, `ptt:state`, `voice-beta:soul`, `voice-beta:work`). An unlisted channel registers nothing, is logged, and returns a no-op function. The event list must not use the single-quoted one-per-line form of section 3.2. If `channel` is not a string or `callback` is not a function: registers nothing and returns a no-op function. Otherwise registers a listener on `ipcRenderer` that calls `callback(...args)` **without** the Electron event object, and returns a function that removes exactly that listener (`ipcRenderer.removeListener` with the same function). Two subscriptions on one channel are independent. |

Allowed check: `typeof channel === 'string'` and membership in the list. A non-string (number,
`null`, an object with a `toString`) is refused even if its string form is on the list.

## 3. The allowlist

### 3.1 Content

The list is the set of channels the main process registers with `ipcMain.handle`, `ipcMain.on`,
main.js `handle()` or `jsonPair()`; at 24 Dec 2026 that is **437** channels and the two sets are
equal. The list itself is the contract: keep **exactly the same set of channel names** (order is
free; the current order is not alphabetical and carries no meaning). A rewrite must not add,
drop or rename a channel. The full set can be taken from the handler side at any time
(`node tools/check-ipc.js` prints the counts; `docs/IPC_CHANNELS.md` lists every channel with its
handler). Channel names are facts of the IPC interface, not expression.

Channels that must **never** be on the list (security audit SA-01, 9 Dec 2026; test
`tests/node/preload-high-risk.test.js`): `system-exec-command`, `system-cancel-command`,
`system-fs-op`, `kill-process`, `http-fetch`, `keyboard-press`, `keyboard-type`,
`desktop-mouse-move`, `desktop-mouse-click`, `desktop-mouse-drag`, `desktop-mouse-toggle`,
`desktop-scroll`, `desktop-open-application`.

### 3.2 Source format (read by tools and tests; a true contract)

Many tests and `tools/check-ipc.js` read the list **as text** from `electron/preload.js`, not by
running it. The file must therefore keep:

- the two marker comment lines `// @generated-ipc-allowlist:start` and
  `// @generated-ipc-allowlist:end`, with every channel between them (named in
  `docs/IPC_CHANNELS.md` and `docs/cleanroom/ipc-misc.md`);
- **one channel per line**, written as indentation (one or more whitespace characters) + the name
  in **single quotes** + a comma, and nothing after the comma (no trailing comment). The parsers use
  `/^\s+'([a-zA-Z0-9:_-]+)',$/gm` (with or without `\r?` before `$`); CRLF or LF line endings both
  parse;
- channel names only from `[a-zA-Z0-9:_-]`;
- no other line in the file that matches that pattern (a quoted string alone on an indented line
  ending in a comma would be counted as a channel);
- no duplicates.

Text-level readers: `tools/check-ipc.js`, `tests/node/preload-high-risk.test.js`,
`answer-cards`, `boards-handlers`, `cleanroom-ipc-index`, `diagnostics`, `geo`, `geo-routing`,
`identity-os-proof`, `jarvis-browser`, `live-mode`, `privacy-gaps`, `self-handlers` (all in
`tests/node/`). Several search for the literal `'<channel>',`.

## 4. Refusal (exact parts are contracts)

When a channel is refused, an `Error` is built whose message contains, in this order:

- `No handler registered for '<String(channel)>'` (the same opening Electron itself uses when no
  handler exists, so old call sites that catch that error keep working), and
- `blocked by preload allowlist`, and
- the kind, `invoke` or `send`.

Current full form, for reference only: `No handler registered for '<ch>' (blocked by preload
allowlist, <kind>)`. Only the three parts above are contracts. Readers:
`src/renderer/services/ipc.ts` maps `/blocked by preload allowlist|No handler registered/i` to
the failure code `not_allowed`; `src/renderer/features/visual/HubTools.tsx` matches
`/blocked by preload|No handler registered/i`; renderer tests use both phrases.

The refusal is written once to the console as a warning. The log prefix and wording are free.

## 5. Platform

None. Same file on Windows, macOS and Linux; no OS checks (the platform guard does not scan it).

## 6. Safety rules

- The page gets no Node, no `ipcRenderer` object, no `require`; only the three functions and the
  frozen config. Do not expose `ipcRenderer` methods directly or pass the Electron event object to
  page callbacks (it carries `sender`).
- `invoke`/`send` refuse unknown channels before anything reaches the main process.
- `jarvisConfig` is frozen so page code cannot change values other page code reads later.
- The allowlist is not a substitute for the main-side gates (sender gate, People rules, Local-only,
  `windowMayAct`); it only narrows what the page can reach.
- Changing the list needs the matching handler, `src/renderer/types/ipc.ts` and
  `docs/IPC_CHANNELS.md` changed together; `pnpm ipc:check` must stay at owed 0, unreachable 0.

## 7. Existing tests

- `tests/node/preload-high-risk.test.js` (SA-01 list above).
- `tools/check-ipc.js` (run by `pnpm ipc:check`; also called by the clean-room test below).
- The text-level channel checks listed in 3.2.
- Renderer: `src/renderer/services/ipc.test.ts` (refusal message mapping).
- New black-box tests: `tests/node/cleanroom-preload-bridge.test.js` (15 tests since stage 2: the event list adds a refusal test and an `EventMap` coverage test): list format and
  markers, list equals the handler set, never-list, the two globals and their order, `jarvisConfig`
  copy/freeze/fallback, `invoke` pass-through for every listed channel, refusal shape for unlisted
  and non-string channels, `send` pass/drop, `on` semantics (no event object, unsubscribe,
  independence, bad arguments), only `electron` required. They run the preload in a `vm` with a
  fake `electron` module.

## 8. Not contracts (reword freely)

- Every comment in the file (the current header comment is in Hinglish; write a new one in
  English).
- The console warning's prefix and text.
- The parenthesised tail of the refusal message beyond the three required parts.
- Variable and helper names inside the file (stage 2 uses `CALLABLE` and `EVENTS`; nobody reaches
  them; `docs/IPC_CHANNELS.md` names `CALLABLE` in prose only).
- The order of channels in the list.

## 9. Owner findings

- O-1: `on()` is open to every channel. A compromised page could listen to any main-to-page event
  (for example voice transcripts). Low risk today (no secrets are pushed that way), but a separate
  event allowlist would close it. **Closed at stage 2 (24 Dec 2026):** `on()` now checks an event list (section 2.2).
- O-2: one list serves both `invoke` and `send`. `app-config:sync` is handled with `ipcMain.on`
  (sync) yet is on the invoke list, so `invoke('app-config:sync')` passes the preload and then
  fails in Electron with its own "No handler registered" error. Harmless, but the check could know
  which channels are invoke-only and which are send/sync-only.
- O-3: the refusal message deliberately imitates Electron's own error text; the renderer depends
  on that. If Electron ever changes its wording the renderer still matches our phrase, so keep
  `blocked by preload allowlist` as the stable part.
