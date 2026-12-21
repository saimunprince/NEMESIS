# Decisions

Newest first.

The entries 0006 to 0014 come from the Phase A audit of the Jarvis Operating Environment plan.
That audit is in [JARVIS_WORKSPACE_AUDIT.md](JARVIS_WORKSPACE_AUDIT.md), and its finding ids
(W1, T4, ...) are used below. All of them were written on 21 December 2026, and the Linux session
owns every phase of that plan.

## 0014 — A task a restart cut off: read-only work re-queues, acting work waits for Resume (2026-12-21)

**Decision.** When the engine starts, a task still marked `running` was cut off by a crash or an
app close. `store.requeue_interrupted` sorts it by what is left of its plan:

- A workflow with a step not yet finished that writes, sends or clicks (`plan.acting_step`, via
  `acts_on_resume`) becomes **`interrupted`**. It never goes on by itself. It is offered for Resume
  in the tasks panel (with the step it stopped at, from the workspace's checkpoints), said once in a
  conversation, and waits for the user's Resume or Cancel. An irreversible step left `started`
  becomes `needs_verify`, so the brain checks its outcome before anything is done again.
- Everything else is read-only (background task agents are read-only by their guard, and a
  workflow whose remaining steps only read) and is **queued again**, as before, until
  `MAX_ATTEMPTS`; then it fails with its last progress.

`interrupted` may move to `queued` (Resume), `paused`, `needs_input`, `failed`, `cancelled` or
`stopped`; it is an open status, and it holds no lock (locks are released whenever a task stops
running).

**Why.** Repeating a read costs a little time. Repeating a send, a payment, a form submit or a
click that commits the user could do it twice, and after a restart the user may not remember that
the task was running. Asking once is cheaper than undoing a duplicate. The owner chose this in
Phase H.

**Consequence.** Recovery is automatic only for work that cannot change anything. The engine's
store, the task summary (`status: 'interrupted'`) and the tasks panel all carry the state; tests in
`jarvis-voice/tests/test_task_coordination.py` cover both paths, the single announcement and Cancel.

## 0013 — Jarvis Browser profile: in memory by default (2026-12-21)

**Decision.** The Jarvis Browser's session is a partition without the `persist:` prefix, so it
lives in memory only and is cleared when the browser closes. This is the same as the web agent's
`jarvis-web-agent` partition (W6), but it is a separate partition.

A persistent profile is a second, separate `persist:` partition. It is used only after the user
turns on an explicit setting, and "Clear browsing data" sits beside that setting. The app never
stores passwords. The rule that refuses to type into sensitive fields (`classifyField`) does not
change.

**Why.** The user chose it. A visible browser with a persistent profile would hold real logins.

**Consequence.** Phase D builds the in-memory profile first. The persistent profile is optional
work inside Phase D, behind the setting.

## 0012 — AI tools: registered in `agent.py`, each with explicit gate rules; roles run as workflows (2026-12-21)

**Decision.** The new `workspace_*`, `browser_*` and `map_*` tools are SDK servers added in
`agent.py` `_options()`. That is where tools are really registered; `agent_sdk.py` is only a shim
(E1).

Each new tool gets entries in:
- `safety` (a rule, because unknown tools are allowed by default, E2)
- `taint._MCP_SERVERS`
- `local_only` (network servers)
- `plan.py` `TOOL_STEP_KINDS` / `RETRY_SAFE_TOOLS`
- `honesty`

The tools reach main the way `browser.py` does: a stdout event, then an HTTP result (E4).

Phase G's roles (browser, map, file, monitoring) run as **workflows** that the main brain drives
through the full gate. They are not configurations of the background-task runner, whose guard
forbids those tools on purpose (T4). Widening `guard.py` would need its own ADR.

**Why.** It keeps one gate and one approval path, which was the plan's intent. It also closes the
gap that new tools would otherwise run unasked.

## 0011 — Panels are a renderer registry; main checks only the shape (2026-12-21)

**Decision.** Each panel type registers `{ type, title, component, serialize, restore }` in the
renderer. The main process stores a panel as `{ id, workspaceId, type, title, position, state }`.
It checks only the type's shape (`^[a-z][a-z0-9-]{0,31}$`) and the size of the state (at most
200,000 characters of JSON).

The existing streamed HTML page becomes the `visual` panel, in the same sandboxed frame. The
brain's `show_visual` goes to the active workspace's `visual` panel (V2).

**Why.** A new panel type does not need a main-process change. The renderer remains the only code
that understands a panel's state.

## 0010 — Map: MapLibre GL JS behind a provider interface; MapTiler first (2026-12-21)

**Decision.**
- **Renderer:** MapLibre GL JS (BSD-3-Clause).
- **Providers:** a provider interface for tiles, geocoding, reverse geocoding, routing and search.
- **Without a key:** the panel shows a "not configured" state. It does the same in local-only
  mode (M4).
- **With a key:** MapTiler is the first adapter, used when the user enters a MapTiler key.
- **Never a silent default:** the OpenStreetMap public tile servers and Nominatim are not used.
- **Keys and requests:** the key stays in the main process. Geocode, route and search calls go
  through main. Tiles also go through a main-process route: a privileged custom scheme registered
  before `app.ready`. The reason is that MapLibre's workers fetch tiles from the page.

**Why.**
- The user chose MapTiler first.
- The public OSM services' usage policies forbid use at app scale.
- Without a main-process tile route, a key would sit in the page's tile URLs.

## 0009 — Workspaces storage: its own SQLite file with numbered, additive, transactional migrations (2026-12-21)

**Decision.** The file is `<userData>/workspaces/workspaces.db`, a sibling of the `memory/`
folder. It uses the memory database's migration pattern (S1):
- the steps are numbered and only add;
- each step runs in one transaction together with its `user_version` bump;
- a copy is made with `VACUUM INTO` before an upgrade;
- a file from a newer build is refused before anything is written.

`update-guard.js` copies the `workspaces` folder before a new version opens it. There is one
database for the device. It is not one per account like the memory database. Whether it should
follow People profiles is left open for Phase C or Phase H.

**Why.**
- A separate file leaves the memory database's version sequence untouched, so a branch adding
  memory steps and a branch adding workspace steps cannot skip each other's steps.
- Real migrations, unlike the `self/tables.js` "create if missing" pattern, allow a later change
  of shape.

## 0008 — Workspace tasks link to the engine's task store; they do not copy it (2026-12-21)

**Decision.** A `workspace_tasks` row holds `engine_task_id`, a unique link to a task in
`jarvis_voice/tasks/` (`t-xxxxxxxx`), together with the workspace, a title, a role and a status for
the panel. `task_checkpoints` holds what the `tasks` panel shows.

The engine's JSON task store remains the one record of a task: its state machine, transcript,
resume and retries.

On the engine side the new field is called `workspace_id`, because `workspace` already means a
read-only folder there (T5, T6).

**Why.** Running two task systems was ruled out by the engine's own design (`workflow.py:7-9`).

## 0007 — Workspace Controller in the main process, the only writer (2026-12-21)

**Decision.** `electron/services/workspaces/controller.js` is the only code that writes workspace
state. The window (IPC, `workspaces-handlers.js`) and later the engine's tools send commands to it
and hear events back. Neither keeps its own copy as the truth.

How it works:
- Ids are stable and made by the controller: `w_`, `p_`, `t_` followed by 16 hex characters.
- Every change is one transaction, including a change counter (`revision`). After the commit, one
  `workspaces:event` goes out.
- A refused or failed change writes nothing and sends nothing.
- A run that ended without a clean close is reported by `restore()` as `recovered`.

**Why.** One writer means there can be no race between the window, the engine and several agents.
The revision lets a listener notice that it missed an event and read the whole state again.

## 0006 — Jarvis Browser: `WebContentsView` with guards shared with the web agent; the "no websites in app windows" rule is replaced (2026-12-21)

**Decision.**
- One `WebContentsView` per browser tab, owned by the main process and placed over a rectangle
  the renderer reports. Not `BrowserView`, which is deprecated, and not `<webview>`, which stays
  blocked.
- The web agent's pure guards move to `electron/services/browser/guards.js`, and both the hidden
  agent and the visible browser use them (W3):
  - the public-address and DNS checks
  - the URL prechecks
  - `classifyField`
  - the isolated-world page functions
  - the permission denials
  - the decision logic of ask-before-important
- `web-agent.js` re-exports `classifyField`, so Chrome control keeps working (W4).
- `safe-fetch.js` exports `isBlockedHostname`.
- The visible browser has its own partition, because one session takes one `onBeforeRequest`
  listener. A DNS-rebinding hit closes that tab only.
- Main keeps the set of webContents that belong to the browser and the agent. The app-wide
  navigation guard (`main.js` `web-contents-created`) skips its app-page rule for those, and their
  own guards decide (W1).

**This replaces a written rule.** Until now the app did not load websites inside its own windows
(`BrowserWindowPage.tsx:22-25`, `SYSTEM_BOUNDARIES.md:29-32`, `SECURITY_REVIEW_ELECTRON.md:95`).
From Phase D, the Jarvis Browser does, under these limits:
- no preload in the view, so it has no way into IPC (M1);
- public http(s) only;
- permissions denied by default;
- downloads only after a prompt;
- pop-ups become a tab after the same checks, or are refused.

Phase D updates those three documents.

**Why.**
- `WebContentsView` is the supported API in Electron 45.
- Sharing the guards means one set of tested rules instead of two that drift apart.
- Finding W1 shows the app-wide guard would otherwise stop the browser, and it probably stops the
  agent's link clicks today (to be checked in the first Phase D smoke run).

## 0004 — Pivot from clean-room to direct port (2026-12-01)

After M0 (a clean-room Electron/Vite/Pipecat foundation, commit `279dbc7`), the owner chose to **port the reference app's readable code directly** for speed and fidelity. The clean-room policy in 0001 is therefore **withdrawn** for this repository.

Recorded risk, raised before the decision and acknowledged by the owner: the ported JavaScript, Python, prompts, personas and media are the reference vendor's copyrighted work. Using them for study is one thing; shipping them in a product is a legal exposure that belongs to the project owner. P4 ("De-the reference app") reduces the *visible* overlap but does not change the provenance of the code.

Consequences:
- `electron/services`, `electron/main/ipc`, `electron/preload.js`, `resources/reference-voice`, `resources/reference-computer`, `resources/wake_word_bg.py`, `dist/` come from `../the reference tree` unchanged (the renderer JS is the de-obfuscated, line-identical copy so it stays editable).
- `electron/main.js` is written new: the reference shipped it only as V8 bytecode. Its contract is the preload allowlist plus docs/01.
- The reference's backend (login, licence, gateway, Supabase, payments, telemetry) is replaced by local BYOK stubs.
- Python venvs are rebuilt from the reference's pinned `requirements.txt`, not copied.

## 0003 — Single voice path *(superseded by 0004)*

The reference runs two voice stacks (renderer-side Gemini Live "Classic" and the Python Pipecat engine). The port keeps both, because the renderer bundle depends on both.

## 0002 — Stack *(partly superseded)*

Electron 34.x (the reference's major; the bundle was built against Chromium 132 APIs and `better-sqlite3 12.11.1` prebuilds exist for it). Plain CommonJS main process — no bytenode, no obfuscator. Python 3.11 venvs via `uv` (the reference pins 3.11 wheels). BYOK keys through the reference's own `key-store.js` (safeStorage envelope).

## 0001 — Clean-room policy *(withdrawn, see 0004)*

Kept for the record: the first scaffold copied nothing from the reference and implemented the same feature set from the docs. That code is in git history (`279dbc7`) if the policy is ever reinstated.

## 0005 — Two different "references", reconciled (2026-12-03)

The documents were read as contradicting each other; they describe two separate things.

- **0004 (above)** is about the commercial reference app whose code, compiled UI, prompts, personas and media were ported directly. `docs/SOURCE_PROVENANCE.md` measures it: at commit `e64eab8`, 387 of 604 tracked files are that vendor's work or derived from it. This is the release blocker.
- **`docs/EXTERNAL_REPOSITORY_AUDIT.md`** is about four GitHub repositories studied for ideas only; no code was taken from them.

Consequence, unchanged from 0004: no commercial or open-source release until the ported material is replaced or permission is obtained. The project licence is the owner's open decision (`docs/LICENSING_AND_ATTRIBUTION.md`).
