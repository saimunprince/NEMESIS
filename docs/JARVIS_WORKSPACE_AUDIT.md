# Jarvis Operating Environment: Phase A audit

> Written 21 December 2026 on the Linux machine, against commit `570ca52` plus the Phase B work on
> the same branch. It covers Phase A of [JARVIS_WORKSPACE_PLAN.md](JARVIS_WORKSPACE_PLAN.md):
> the files that section lists were read in full, every *(to confirm)* item is settled, and each of
> the eight proposed decisions is checked against the code. The decisions are recorded in
> [DECISIONS.md](DECISIONS.md), entries 0006 to 0013.
>
> Line numbers were correct on the date above. Expect them to drift.

## Summary

- **Most of the plan stands.** Electron 45.6.0 has `WebContentsView`, and nothing in the app uses
  it yet. The web agent's guards can mostly be lifted out as they are. The storage pattern copies
  cleanly into a separate `workspaces.db`. Phase B is built on that pattern.
- **Five findings change the plan for the later phases:**
  1. The app-wide navigation guard in `main.js` would stop a visible browser. It probably also
     stops the hidden web agent today (finding W1).
  2. The project has a written rule that the app does not load websites inside its own windows.
     A visible Jarvis Browser reverses that rule (W2).
  3. Engine tools are registered in `agent.py`, not in `agent_sdk.py`. The safety review lets
     through any tool it does not recognise, so new tools need explicit rules (E1, E2).
  4. `jarvis_voice/tasks/` already does much of what Phase G and Phase H ask for. The roles the
     plan wants are forbidden there on purpose (T1 to T6).
  5. The Visual Hub is one object per window, drawn over the orb. It keeps nothing across a
     restart (V1 to V4).

## 1. The *(to confirm)* items

| Item in the plan | Answer | Evidence |
|---|---|---|
| What `jarvis_voice/tasks/` already covers | Background tasks are stored as JSON on disk. They have a state machine, plans and steps with evidence, budgets, a retry limit, pause, resume, cancel and steer, checkpoints and resume after a restart, plus workflows that ask before risky steps. There are **no** dependencies between tasks, no coordinator, no delegation, no locks on shared resources, and no browser, map or file-writing roles. | Section 5 (T1 to T6) |
| Saved Visual Hub pages across restarts | **None.** The history holds the last 6 pages, in memory only, in a module-level `WeakMap` keyed by the IPC client. "Save" writes a PNG to Downloads. Nothing else is written. | `src/renderer/services/visual/hub.ts:43`, `:71`, `:246-256`; `electron/main/ipc/system-handlers.js:60`, `:89` |
| `WebContentsView` / `<webview>` use | **None.** `webviewTag: false` is set at `main.js:431` and `web-agent.js:633`. `will-attach-webview` is blocked app-wide (`main.js:829`) and in the agent (`web-agent.js:661`). There is no `BrowserView` anywhere. | grep over `electron/` and `src/` |
| Map library | **None.** The only graphics dependency is `three` 0.170.0, which is not a map. | `package.json` |
| Workspace concept | **None** before Phase B. The engine's task record has a field named `workspace`, but it means a read-only folder path, not this feature (T6). | `jarvis_voice/tasks/store.py:179` |
| Stack versions | As the plan says: Electron 45.6.0, React 18.3.1, TypeScript 7.0.2, Vite 8.4.1, Vitest 5.1.2, better-sqlite3 13.2.0. | `package.json` |
| `App.tsx` | The file is `src/renderer/app/App.tsx`. It holds the `visualOpen` state (`:123`). The hub itself is drawn in `features/stage/Stage.tsx:218-222`, as `.nx-home-hub`. | — |
| Size of the IPC surface | The allowlist has 377 channels once Phase B is in (`node tools/check-ipc.js`: "allowlist 377 · handled 377 · owed 0 · unreachable 0"). There are 235 test files in `tests/node/`. | — |

## 2. Main process (`main.js`, `preload.js`, `main/ipc/index.js`)

- **M1. IPC sender gate.** `ipcMain.handle` and `ipcMain.on` are wrapped once, before anything
  registers (`main.js:44-72`). A message is served only from the top frame of an app page
  (`url-guard.js` `isAppUrl`).
  - This is the boundary the plan's Phase D test ("a page cannot reach app IPC") relies on.
  - A `WebContentsView` with no preload has no way into IPC.
- **M2. Preload.** The allowlist (`preload.js:25-...`) is one shared set for `invoke` and `send`.
  `on()` is not filtered (`:401-406`).
  - Workspace events therefore go out as one channel, `workspaces:event`. A page can listen to it
    but cannot send on it.
- **M3. Where handlers are registered.** The handlers in `main/ipc/index.js` are built from
  getters, because they are registered before the services exist (`index.js:26-73`).
  - Newer features are registered from `buildServices()` in `main.js` instead (commitments,
    routines, boards and others, `main.js:1788-2068`). Each one is a single
    `register*({ ... })` call inside a try/catch.
  - Phase B follows that newer pattern: one try/catch at the end of `buildServices()` and one
    shutdown step.
- **M4. Session hardening.** The page's CSP allows `connect-src *`, `img-src *` and
  `worker-src 'self' blob:` (`main.js:713-726`). MapLibre can therefore run in the renderer
  without a CSP change.
  - Local-only mode cancels any remote request from the default session (`main.js:758-760`). A
    remote tile source will show nothing in local-only mode. The map's "not configured" state
    must also cover "local-only is on".
- **M5. Quit order.** `shutdownServices()` closes each step with a 2.5 s cap (`main.js:2236-2282`).
  The workspaces store closes right after the memory store. Its clean-shutdown mark is the last
  thing it writes.
- **M6. Update guard.** `update-guard.js` copies the folders listed in `FOLDERS` before a new
  version runs (`update-guard.js:27`, `:56-74`). Phase B adds `workspaces` to that list.

## 3. Web agent, web safety, Chrome control

- **W1. The app-wide navigation guard will stop a visible browser, and probably stops the web
  agent today.**
  - `app.on('web-contents-created')` (`main.js:811-835`) runs on **every** webContents, the
    agent's hidden window included. Its `will-navigate` handler cancels any navigation to a URL
    that is not the app's, and passes https links to `openOutside()`.
  - The agent adds its own guards on top (`web-agent.js:644-660`). It cannot remove this one.
  - The likely effect today: clicking a normal link inside the agent's page cancels the
    navigation and opens the link in the user's own browser. `will-redirect` on the main frame
    is cancelled as well. The agent's own `loadURL` calls are not affected, because `loadURL`
    does not fire `will-navigate`.
  - **This has not been tried in the running app.** Phase D should start with one smoke run that
    clicks a link in the web agent.
  - The fix belongs in Phase D: main keeps a set of webContents ids that belong to the
    browser/agent and skips its app-page rule for them. The agent's and the browser's own
    guards then decide.
- **W2. Written product rule against in-app websites.**
  - `features/windows/BrowserWindowPage.tsx:22-25` says the app "does not load websites inside its
    own windows (no remote pages, no webview)". `open-neural-browser` (`main.js:633-644`, `:1042`)
    only shows the address and opens it outside.
  - `docs/SYSTEM_BOUNDARIES.md:29-32` and `docs/SECURITY_REVIEW_ELECTRON.md:95` state the same rule.
  - Decision 0006 records that the Jarvis Browser reverses this rule, and under which limits.
    Phase D must update those documents.
- **W3. Which guards can be shared.**
  - **Pure functions, easy to move into `browser/guards.js`:**
    - `isBlockedHostname` (`web-agent.js:70`), which is a hand-kept copy of the list in
      `safe-fetch.js`; `safe-fetch.js` should export it instead
    - `precheckUrl` (`:80`)
    - `checkUrl` (`:115`, DNS resolved with `all: true`; definite answers cached for 60 s)
    - `isInlineScheme` (`:131`)
    - `classifyField` (`:142`)
    - `validateAction`
    - the isolated-world page functions (`pageSnapshot :211`, `pageTarget :274`,
      `pageInspect :328`, `pageScript :400`, world id 1977)
    - the permission-deny body of `_prepareSession` (`:576-607`)
    - the decision logic of `_gate` (`:531-573`)
  - **Tied to the one hidden window:**
    - `_prepareSession` closes the whole session on a DNS-rebinding hit (`:601-606`). A browser
      with several tabs needs to close one tab instead.
    - `webRequest.onBeforeRequest` allows one listener per session. The visible browser therefore
      needs **its own partition**. It cannot share `jarvis-web-agent`.
    - `MAX_ACTIONS = 60` (`:47`) and the 5-minute idle close (`:44`) suit a hidden helper. They do
      not suit a browser the user is looking at.
    - The action queue and counter live on the instance (`:466-478`).
- **W4. Chrome control imports from the web agent.** `chrome-control.js:46` imports `classifyField`
  from `./web-agent` (it is used at `:690`).
  - Moving that function into `guards.js` needs a re-export in `web-agent.js`, or a change to this
    import.
  - Otherwise Chrome control stays a separate capability: the user's own Chrome, driven through
    an extension, with a 127.0.0.1 server, a bearer secret and a pinned origin.
- **W5. `web-safety.js` is already shared.** It is pure, with no Electron. Its exports
  (`:313-328`) are used by the web agent, Chrome control and `web-safety-handlers.js`. The visible
  browser uses it as it is.
- **W6. The partition is already in memory.** `PARTITION = 'jarvis-web-agent'` (`:42`) has no
  `persist:` prefix, and `close()` clears storage and cache (`:803-807`). Decision 8 follows this
  pattern.

## 4. Visual Hub (`features/visual/*`, `services/visual/hub.ts`, `App.tsx`)

- **V1. How a page arrives.**
  - `show_visual` is a **renderer** app tool (`services/tools/visual.ts:9-34`, registered in
    `tools/registry.ts:23`). The brain reaches it as `mcp__jarvis__show_visual` through the
    tool bridge (`agent_gate.py:560-594`, `bridge.py`).
  - The hub sends `voice-beta:visual-run` (`hub.ts:173`, handler `voice-beta-handlers.js:82`) to
    the engine's tool-less drawer (`visual.py`, started by `POST /visual/run`).
  - The page streams back on `voice-beta:visual` with started, delta and done.
  - One run at a time: a new request stops the old one (`hub.ts:168-169`). There is an app-side
    timeout of 180 s.
- **V2. One hub per window.** The hub is one object per IPC client (`hub.ts:246-256`) showing one
  page.
  - Phase C needs either one hub per `visual` panel, or `show_visual` routed to the active
    workspace's visual panel. The second keeps today's single-run model and keeps
    `visual.py` unchanged.
- **V3. An overlay, not a page.** `App.tsx` opens the hub on every new request (`:211-214`), on
  `openPage('visual')` (`:229-232`) and on a `screen: 'visual'` command (`:254-256`). It is drawn
  over the orb in `Stage.tsx`.
  - The panel layout of Phase C either replaces `.nx-home-hub` or sits inside it. Opening itself
    on a new request must keep working.
- **V4. The frame.** `<iframe sandbox="allow-scripts" srcDoc referrerPolicy="no-referrer">`
  (`VisualFrame.tsx:55`), with a policy from `guardHtml` (`html.ts`). `frame-guard.js` stops the
  frame from navigating away.
  - The `visual` panel keeps this frame unchanged. Saving a page in the panel's state
    (`workspaces.save`) stores model-written HTML. That HTML is only ever shown again through the
    same sandboxed frame.
- **V5. Tests that must stay green:** `VisualHub.test.tsx`, `tools.test.tsx`, `guide.test.tsx`,
  `gesture.test.tsx`, `services/visual/visual.test.ts`, `features/accessibility.test.tsx`.
- **V6. Channels missing from the typed IPC table.** `types/ipc.ts` has no entry for
  `visual-hub-capture`, `visual-hub-capture-page` (used in `tools.ts:79`) or `gesture:telemetry`
  (`HandPanel.tsx:33`). Phase C should add them when it touches those files.

## 5. Tasks and agents (`jarvis_voice/tasks/*`)

- **T1. What already exists.**
  - **Storage:** one folder per task, `Documents/Jarvis Data/tasks/t-xxxxxxxx/`, holding
    `task.json` (written atomically), `transcript.jsonl` (appended and fsync'd), `files/` and
    `result.md` (`store.py:1-10`, `:110-126`, `:248-256`).
  - **States:** queued, running, paused, needs_input, done, failed, cancelled and stopped, with a
    strict transition table (`store.py:24-36`, `:76-82`).
  - **Events:** every save emits one `task` event (`runner.py:483-500`). The app forwards it as
    `voice-beta:task` (`voice-beta/work.js:269-281`).
  - **Plans:** up to 30 steps, each with a status and evidence (`store.py:38-44`, `:319-375`).
  - **Runner:** each task gets its own Agent SDK session (`runner.py:932-1092`).
    - At most 2 tasks run at once and at most 20 are open (`:71`, `:80`).
    - The queue is ordered by priority, then age.
    - Budgets: minutes, rounds, tool calls and a deadline.
    - If a brain fails, the runner falls over to the next one.
    - Up to 3 attempts (`store.py:44`).
  - **Agents:** six Markdown definitions in `jarvis-voice/agents/` (`agents.py`).
  - **Brain tools:** start_task, task_status, stop_task, steer_task, pause_task and resume_task.
    With workflows on, also start_workflow, workflow_next and workflow_report (`tools.py:114-174`,
    `workflow.py:759-795`).
  - **The Task panel's channel:** `POST /tasks/command` (`tools.py:275-310`).
- **T2. Already there for Phase G and Phase H:**
  - cancel, stop and wrap-up
  - emergency stop of screen tasks (`runner.py:667-696`)
  - approval pass-through for workflows
  - retries with limits (3 per task, 2 per workflow step)
  - checkpoints: the session id plus the transcript, so a resume reopens the session or restarts
    from a summary (`runner.py:868-890`)
  - restart recovery: `requeue_interrupted` (`store.py:276-295`). An irreversible step left
    "started" becomes `needs_verify`, and workflows come back paused (`runner.py:504-526`).
  - history, which stays on disk
- **T3. Missing:**
  - dependencies between tasks
  - a coordinator, and locks on shared resources such as a workspace or a browser tab
  - delegation
  - roles beyond read-only research and reading code
  - an "interrupted" status
- **T4. The roles the plan wants are forbidden on purpose.**
  - Task agents are hard-capped to Read, Glob, Grep, WebSearch, WebFetch and write_file
    (`agents.py:44-48`).
  - `guard.py` blocks Bash, Write, Edit, Task, Agent and Cron (`:55-58`).
  - A task can never start another task (`guard.py:230`, `runner.py:612`).
  - So "browser, map, coding, file, monitoring roles as configurations of the existing runner"
    (Phase G) is **not** possible as configuration. Two ways forward:
    - (a) run those roles as **workflows**, which the main brain drives through the full gate,
      step by step;
    - (b) widen `guard.py`, which is a security decision that needs its own ADR.
  - Decision 0012 picks (a) as the starting point.
- **T5. One task system, not two** (decision 0008). Phase B's `workspace_tasks` and `task_checkpoints` tables do
  **not** copy the engine's task records.
  - A `workspace_tasks` row links a task to a workspace through `engine_task_id` (unique). Its
    checkpoints are what the `tasks` panel shows.
  - The engine's JSON store stays the source of truth for the task itself. `workflow.py:7-9`
    states the same rule.
- **T6. Name clash.** `task["workspace"]` already means "an extra folder the agent may read"
  (`store.py:179`, `guard.py:183-214`, the `start_task` schema). The engine side of Phase F/G must
  call the new field `workspace_id`.
- **T7. Interrupted tasks.** Phase H's "mark running tasks interrupted and offer resume" changes
  how things work today: today they are re-queued automatically.
  - The change needs a new state in `TRANSITIONS`, plus a product decision on whether
    re-queueing stays the default for non-workflow tasks.
  - Phase H records that decision. It is not settled here.

## 6. Engine tools, gate and transport (`agent_sdk.py`, `agent_gate.py`, `browser.py`, `visual.py`)

- **E1. Registration.** `agent_sdk.py` is a 44-line shim. It removes `ANTHROPIC_`/`CLAUDE_`
  variables from the environment and re-exports `tool` and `create_sdk_mcp_server`
  (`agent_sdk.py:16-44`).
  - Tools are registered in `agent.py` `_options()` (`:511`), with one
    `create_sdk_mcp_server(name=..., tools=module.sdk_tools())` per feature (browser at `:643`,
    tasks at `:662`). Feature flags, `local_only.local_servers` and lite mode then trim the list.
  - A new `workspaces.py` therefore needs four things: a server name constant in
    `agent_words.py`, a branch in `_options()`, an entry in `capabilities.py`, and its own
    `sdk_tools()`.
- **E2. The gate is one path, but it lets unknown tools through.**
  - Every SDK tool goes through `_pre_tool_use` → `_decide` → `agent._review` (`agent_gate.py:302-319`,
    `:471-499`; `agent.py:1201-1301`), and `can_use_tool` repeats the check. There is no second
    approval path, and none is needed.
  - However, `safety.review_tool` **allows any tool it does not recognise** ("Jo tool yahan
    pehchana na jaye ... wo chalta hai", `safety.py:2091`).
  - So `workspace_*`, `browser_*` and `map_*` tools would run without a question unless they get
    explicit rules. They also need entries in:
    - `taint.py` `_MCP_SERVERS` (`:105-114`), so that page and map text taints the turn;
    - `local_only` `NETWORK_SERVERS` (for the map);
    - `plan.py` `TOOL_STEP_KINDS` and `RETRY_SAFE_TOOLS` (`:303-341`);
    - `honesty` `kinds_for_tool`.
  - Ordinary allowed calls are not audited. Only approvals and denials are.
- **E3. Result shape.** Results use the MCP shape `{"content": [...], "is_error": bool}`. It has
  no structured status field. Phase F's "structured result with a status" has to put that status
  inside the text, as JSON, the way the browser tools do.
- **E4. How the engine reaches main.**
  - Engine → main: JSON lines on stdout (`host.emit`, `host.py:38-46`), read by
    `voice-beta-manager.js:702-820` and `voice-beta/bridges.js`.
  - Main → engine: HTTP to the engine's local server, with a token (`/browser/result`,
    `/board/result`, `/tasks/command`, ...).
  - A Phase F `workspace_*` tool should copy `browser.py`:
    - emit `{"event": "workspace", id, action, args}`;
    - add a handler in `bridges.js` that calls the Workspace Controller directly (the controller
      already checks its own input, because the engine is a second caller);
    - send the answer back with `POST /workspace/result` into a pending future with a timeout.
- **E5. One page per browser.** `browser.py` keeps a single global `PAGE` (`:397-398`), and the
  `browse_*` tools take no tab argument.
  - Phase D's "same action set on the visible tab" needs a tab id on the new `browser_*` tools.
  - `confirm_needed` / `take_approval` (`:332-373`, `:460-467`) also need to work per tab.
- **E6. Nothing in the engine stores visuals.** `visual.py` runs with `--no-session-persistence`
  (`:147`). Saving Visual Hub pages is therefore a renderer and main concern. It is done through
  `workspaces.save`.

## 7. Storage (`memory/schema.js`, `self/tables.js`, `update-guard.js`)

- **S1. Memory database migrations.** Numbered, additive steps, each run in one transaction
  together with its `user_version` bump (`memory/schema.js:370-418`). A file from a newer build is
  refused before anything is written (`SchemaTooNewError`).
  - `db.js` copies the file with `VACUUM INTO` before an upgrade. It uses WAL, `synchronous=NORMAL`
    and foreign keys.
  - The file is `<userData>/memory/<account>/memory.db`, one per account (`db.js:11-20`).
- **S2. The self-awareness tables.** They are made by name (`create ... if not exists`) and are
  deliberately not migration steps. The reason given is that two branches each adding "step N"
  would skip each other's step (`self/tables.js:7-19`).
  - A separate `workspaces.db` with its own sequence avoids that problem for this feature, and it
    still gets the safety of real migrations (decision 0009).
- **S3. Driver and tests.** `better-sqlite3` is built for Electron's ABI and does not load under
  plain `node --test`. Tests use the `node:sqlite` stand-in in `tests/node/_memory-sqlite-shim.js`.
  The workspaces tests do the same.
- **S4. What the update guard copies.** It copies `memory/`, `voice-beta-agent/` and `awareness/`,
  plus the top-level JSON files. `workspaces/` is added in Phase B.

## 8. Emergency stop (`emergency-stop.js`)

- **X1.** `stopAll(reason)` reaches four fixed targets: engine, sidecar, asks and boards
  (`emergency-stop.js:25`, wired at `main.js:1430-1446`). Each target is called once, with an
  8-second cap.
- Phase H adds two targets: browser automation and workspace tasks. `TARGETS` is a fixed list, so
  each addition is a code change, with a test, in `emergency-stop.js` and in `main.js`.
- The engine already stops tasks and workflows that hold the screen (`stop_screen_work`,
  `runner.py:667-693`). The new workspace-tasks target should go through that same path.

## 9. The eight decisions, checked

| # | Proposal | Result | ADR |
|---|---|---|---|
| 1 | Browser view: `WebContentsView` | **Confirmed, with conditions.** It is available in Electron 45 and unused today. It needs: an exemption from the app-wide navigation guard (W1); its own partition (W3); the written "no websites in app windows" rule replaced (W2); and the view hidden while app overlays show (a plan risk). | 0006 |
| 2 | One browser core, two faces | **Confirmed, with changes.** The guards move to a shared module. The visible browser gets its own session, and a rebinding hit closes one tab, not the session. `classifyField` keeps working for Chrome control (W4). `isBlockedHostname` is exported from `safe-fetch.js`. | 0006 |
| 3 | Workspace Controller in the main process, the only writer | **Confirmed and built** (Phase B). | 0007 |
| 4 | `workspaces.db` next to the memory database | **Confirmed.** The file is `<userData>/workspaces/workspaces.db` (its own folder, which holds the WAL files and pre-upgrade copies). It is per device, not per account (open question in the ADR). The update guard copies it. | 0009 |
| 5 | Map: MapLibre behind a provider interface | **Confirmed. The user decided: MapTiler first when a key is given, and a "not configured" state otherwise.** New finding: MapLibre's workers fetch tiles from the page, so keeping the key out of the page needs a main-process tile route, not only geocode and route calls through main (M4). Local-only mode must show "not configured", not a blank map. | 0010 |
| 6 | Panels are a registry | **Confirmed.** Main only checks a panel type's shape (`^[a-z][a-z0-9-]{0,31}$`). The registry itself lives in the renderer. `show_visual` must be routed to the active workspace's `visual` panel (V2, V3). | 0011 |
| 7 | Tools go through the existing registry and gate | **Confirmed, with corrections.** Registration happens in `agent.py` `_options()`, not in `agent_sdk.py` (E1). Each new tool needs explicit safety, taint, local-only, plan and honesty entries, or it runs without a question (E2). | 0012 |
| 8 | Browser profile in memory by default | **Confirmed. The user decided: in memory by default; a persistent profile only by an explicit setting**, as a separate `persist:` partition with "clear browsing data" beside it. | 0013 |

## 10. What changes in the plan for Phases C to I

- **C:**
  - Route `show_visual` to the active workspace's `visual` panel (V2).
  - Keep the hub opening itself on a new request (V3).
  - Add the missing IPC types (V6).
  - The layout tree must tolerate panel ids that no longer exist: `closePanel` does not rewrite
    the saved layout, because the layout belongs to the renderer.
- **D:**
  - First, exempt browser and agent webContents from the app-wide navigation guard, and check W1
    with a smoke run.
  - Give the browser its own partition.
  - Handle DNS rebinding per tab.
  - Keep a re-export of `classifyField` for Chrome control.
  - Update `SYSTEM_BOUNDARIES.md` and `SECURITY_REVIEW_ELECTRON.md` (W2).
- **E:**
  - Add a tile route through main (a privileged custom scheme, registered before `app.ready`,
    `main.js:119`).
  - Show the "not configured" state in local-only mode too.
- **F:**
  - Register tools in `agent.py` `_options()`.
  - Add rules to `safety`, `taint`, `local_only`, `plan.py` and `honesty`.
  - Transport as in `browser.py` (E4).
  - Add a tab id to the browser tools (E5).
  - The engine field is named `workspace_id`, not `workspace` (T6).
- **G:**
  - Roles are workflows driven by the main brain, not new runner configurations (T4).
  - The coordinator lives in the main brain or in the runner, never inside a task.
  - Extend the existing `task` event and `/tasks/command` instead of adding channels.
  - Link tasks to workspaces through `workspace_tasks.engine_task_id` (T5).
- **H:**
  - "Interrupted, offer resume" needs a new task state and a product decision (T7).
  - Workspace crash restore is already in Phase B: `restore()` reports `recovered` and
    `problems`, and a `restore-failed` event when the store cannot be opened.
- **I:** No change.

## 11. Phase B as built

| Part | Where |
|---|---|
| Migrations (V1: `meta`, `workspaces`, `panels`, `browser_tabs`, `bookmarks`, `browser_history`, `map_state`, `saved_locations`, `saved_routes`, `workspace_tasks`, `task_checkpoints`) | `electron/services/workspaces/schema.js` |
| File: open, WAL, quick check, copy before an upgrade, refusal of a newer file; plain row access | `electron/services/workspaces/store.js` |
| The only writer: list, get, create, rename, close, reopen, duplicate, reorder, pin, switch, open, close and move a panel, save, restore. Stable ids, one transaction and one event per change, a clean-shutdown mark, crash recovery | `electron/services/workspaces/controller.js` |
| Event types and the listener bus | `electron/services/workspaces/events.js` |
| 15 IPC channels, validated (`validate.js` + `channel-checks.js` `jsonValue`), refused while locked | `electron/main/ipc/workspaces-handlers.js` |
| Preload allowlist, the typed IPC table, `workspaces:event` | `electron/preload.js`, `src/renderer/types/ipc.ts` |
| Copied before a new version opens it | `electron/services/update-guard.js` (`FOLDERS`) |
| Wiring only (one try/catch, one shutdown step) | `electron/main.js` |
| Tests: migrations from empty and from v1, a failed step, a newer file, lifecycle, ordering and pins, duplicate, a failure half-way (rollback, no event), panels, limits, restore after a simulated crash, repair of a dangling active id, invalid input (controller and IPC), locked, the wiring | `tests/node/workspaces.test.js` (23 tests) |

**Limits:**
- 50 open workspaces.
- 24 panels in one workspace.
- The 20 most recently closed workspaces are kept for reopening.
- A title is at most 120 characters.
- A panel's state is at most 200,000 characters of JSON; a layout at most 100,000.

**Security notes:**
- Every channel is refused while Face Lock is on or the user is signed out.
- Prototype keys are refused at the IPC layer and again in the controller.
- Panel state is stored as JSON text and is never run. Saved HTML is shown only through the
  sandboxed `visual` frame (V4).
- Diagnostics (`status()`) report counts only, never titles or contents.

## 12. Phase C as built

| Part | Where |
|---|---|
| The window's view of the workspaces: restore once, then `workspaces:event` → list + get(active) again; a refused command kept as a short note. No truth of its own | `src/renderer/services/workspaces/store.ts` |
| The Visual Hub with a workspace tab strip over the active workspace's panels; the plain hub (with a note and Try again) when the workspaces cannot be read | `src/renderer/features/workspaces/WorkspaceHub.tsx` (drawn by `features/stage/Stage.tsx`) |
| Tab strip: switch, create from a template, rename (double-click, F2, menu), duplicate, pin, close, reopen the last closed, drag to reorder, Alt+Shift+←/→ | `features/workspaces/TabStrip.tsx` |
| Split-tree layout, pure reducer (add, remove, move to a side or swap, resize, maximise, restore, reconcile with the panels that exist) | `features/workspaces/layout.ts` |
| Resizable dividers (pointer and arrow keys), drag a panel header onto another panel's edge or middle, maximise/restore | `features/workspaces/PanelLayout.tsx` |
| Panel registry `{ type, title, icon, component, serialize, restore, placeholder? }`; registering a type again replaces it | `features/workspaces/registry.ts` |
| Panels: `visual`, `tasks`, `files`, `research`, `monitoring`; `browser` and `map` slots (placeholders until Phases D and E register theirs) | `features/workspaces/panels/*` |
| Templates General, Research, Coding, Map, Monitoring (opened and laid out once, right after the workspace is made) | `features/workspaces/templates.ts` |
| Keyboard shortcuts (Ctrl+Alt+T/W/P/M/X, Ctrl+Alt+1…9, Ctrl+Tab, Ctrl+Shift+Tab), listed in the hub's key menu | `features/workspaces/shortcuts.ts` |
| `show_visual`, the prompt box and gestures: each new hub run is bound to a `visual` panel of the active workspace (the one last used, the focused one, the first one, or a new one); a finished page is saved in that panel's state and shown again after a restart through the same sandboxed frame | `features/workspaces/visualRouter.ts`, `panels/VisualPanel.tsx` |
| Typed IPC for `visual-hub-capture`, `visual-hub-capture-page`, `gesture:telemetry` (V6) | `src/renderer/types/ipc.ts` |
| Tests: layout reducer, templates, shortcuts and routing (17); tab strip, panels, the old entry points, panel states (14) | `features/workspaces/layout.test.ts`, `features/workspaces/workspaces.test.tsx` |

**For the panels of Phases D and E:** call `registerPanel({ type: 'browser' | 'map', title, icon,
component, serialize, restore })` once the module loads (after `features/workspaces/panels` has
registered the built-ins, or before: the slot does not replace a real panel). The component gets
`{ panel, state, save, active, ctx }`; `ctx` has `ipc`, `workspaceId`, `hub`, `hubState`, `router`,
`cue`, `metrics` and `madeFiles`. `save(next)` is debounced (400 ms) and goes through
`workspaces:save`. `restore` must never throw and must accept old or damaged JSON. A placeholder
keeps the saved state unchanged, so a panel made before its real component arrived keeps its data.

**Not done in Phase C:** moving a panel to another workspace (the controller has `move-panel`; the
UI does not offer it yet), one hub run per visual panel (one run at a time, as before), and a
pointer-free way to move a panel inside a workspace (dividers and maximise work from the keyboard).
*(Moving a panel and the keyboard move were added later: section 16.)*

## 13. Phase F as built (and the panel wiring)

| Part | Where |
|---|---|
| Real `browser` and `map` panels in the hub (`map` is the type); app overlays move the browser page aside (`browser:overlay`) | `features/workspaces/panels/BrowserWorkspacePanel.tsx`, `MapWorkspacePanel.tsx`, `services/browser/overlay.ts` |
| Engine tools: `workspace_*` (11), `browser_*` on the visible Jarvis Browser (17), `map_*` (12). Each: JSON-schema input check, output-shape check (an ok answer without the promised data is `bad_result`), a JSON status line, page / provider text in the untrusted envelope, timeout, `is_error` + `honesty.failure_note` on failure, one `workspace_tool` audit line | `jarvis_voice/workspaces.py` (shared round trip and handler), `browser_ui.py`, `geomap.py` |
| Round trip: stdout `{"event":"workspace","id","action":"<area>.<verb>","args"}` → `bridges.js _onWorkspace` → `engine-bridge.js` → `POST /workspace/result` | `electron/services/workspaces/engine-bridge.js`, `voice-beta/bridges.js`, `server.py` |
| Offered only when the app's side runs: `JARVIS_VOICE_WORKSPACES` / `JARVIS_VOICE_JBROWSER` / `JARVIS_VOICE_GEOMAP` at engine start; never in lean mode | `voice-beta-manager.js`, `agent.py _options()`, `main.js` |
| Gates: explicit rules per tool in `safety.workspace_tool_verdict` (an unknown name on these servers is refused; non-public addresses and secret-looking typed text denied); taint (`jarvis_browser` = web page, map provider text = `MAP_TEXT`; `browser_click` / `browser_type` / `browser_press` asked after untrusted content, full trust too); Local-only drops `jarvis_browser` and `geomap`; plan kinds and retry-safe reads; People kinds; skill permissions; honesty kinds; capability list with reasons | `safety.py`, `taint.py`, `local_only.py`, `tasks/plan.py`, `identity_gate.py`, `skill_perms.py`, `honesty.py`, `capabilities.py` |
| A map change made by Jarvis carries `origin: 'jarvis'` on `map-saved`; an open map panel loads it again | `workspaces/controller.js mapSave`, `GeoMapPanel.tsx` |
| Tests: schema / output / envelope / gates (26), an end-to-end research run across engine and app with a local test site (1), the app-side bridge and wiring (4), the map panel reload (1) | `jarvis-voice/tests/test_workspace_tools.py`, `test_workspace_e2e.py`, `tests/node/workspace-engine-bridge.test.js` (+ `_workspace-fake-app.js`), `features/geomap/geomap.test.tsx` |

**Limits and open points:**
- `map_find_route` asks the provider; MapTiler has no routing, so it answers `not_supported`.
- After untrusted content every click on a page asks, even on an ordinary link. That is the taint rule as written; a narrower rule (ask only for commit-looking targets) is a product decision.
- The emergency stop ends the engine's waiting calls; the app's own `browser` stop target ends the running page action.
- ~~A map change by Jarvis while the user has an unsaved map edit pending can be overwritten by the panel's debounced save (last writer wins).~~ Fixed in Phase H (section 14).

## 14. Phase H as built (recovery, emergency stop, limits, security)

Task checkpoints and the interrupted-task offer (Phase G/H, `jarvis_voice/tasks/*`) are a separate change.

| Part | Where |
|---|---|
| Crash restore shown (hub notice) and kept in Problems as a warning; a restore failure answered, sent as `restore-failed`, shown with Try again and kept in Problems as `failed`; the `restored` event carries the restore problems (quick check) | `electron/services/workspaces/recovery.js`, `controller.js: restore`, `main.js`, `WorkspaceHub.tsx` |
| Overlay ids and the panel rectangle dropped when the main window's page reloads (`did-navigate`) or its renderer dies (`render-process-gone`) | `services/browser/controller.js: resetWindow`, `main.js` |
| Browser tabs restored per workspace (`browser_tabs`, `browser:restore`), unchanged from Phase D | `services/browser/controller.js: restore` |
| Emergency stop: `browser` (automation), new `workspaces` (engine calls in flight answer `stopped`), new `tasks` (hooks: `services.emergencyStop.addStopHook(name, fn)`; task coordination registers its stop there) | `emergency-stop.js`, `workspaces/engine-bridge.js: stopAll`, `main.js` |
| Limits: 6 live pages (was 8), background tabs suspended after 10 min unseen (not while automated or audible), tile cache 64 MB / 5000 entries in memory | `browser/tabs.js`, `browser/controller.js: sweepIdle`, `geo/cache.js` |
| One browser panel per workspace (a second open answers the first; a move into a workspace with one is refused; an older workspace with two shows the browser in the first only) | `workspaces/controller.js: SINGLE_PANEL_TYPES`, `panels/BrowserWorkspacePanel.tsx`, `WorkspaceHub.tsx: addPanel` |
| Engine-made tabs through the automation queue (`new_tab` with the workspace) | `workspaces/engine-bridge.js`, `browser/automation.js` |
| Map saves: `baseUpdatedAt` → `conflict` with the current map; `updatedAt` only goes up; the panel merges (three-way, by item id) a conflict or a Jarvis change that arrives during an unsaved edit, says so, and saves the merge | `workspaces/controller.js: mapSave`, `geo-handlers.js`, `features/geomap/state.ts: mergeGeoMap`, `GeoMapPanel.tsx` |
| Security review (H-01…H-20) and the `workspaces/` folder made owner-only | `docs/SECURITY_REVIEW_ELECTRON.md`, `docs/SYSTEM_BOUNDARIES.md` section 5, `workspaces/store.js` |
| Tests | `tests/node/workspace-phase-h.test.js` (11), `tests/node/jarvis-browser.test.js` (4 new), `features/geomap/geomap.test.tsx` (3 new), `features/workspaces/workspaces.test.tsx` (3 new), `panels/wiring.test.tsx` (2 new) |

## 15. Phase G as built (task coordination, roles, dependencies, the interrupted state)

The engine keeps the truth about tasks (decision 0008); the app links a task to a workspace and
keeps its checkpoints. Interrupted tasks follow decision 0014.

| Part | Where |
|---|---|
| Locks: one holder per `workspace:<id\|active>` (workspace and map writes, `WORKSPACE_WRITERS`) and per `tab:<id\|active>` (page actions, `TAB_ACTORS`). Reads take no lock; a new tab is nobody's. A workflow takes the lock right before it hands out a step that writes or acts, renews it with every step, and lets go when the task stops running for any reason. A lock not renewed for `LOCK_TTL_SECS` (600 s) is free again; an engine crash frees all of them | `jarvis_voice/tasks/coordinator.py` (`Coordinator`, `resources_for`), `workflow.py`, `runner.py: _changed` |
| Waiting: a blocked workflow waits up to `WAIT_SECS` (20 s), then gets a plain reason (`tab t_… is in use by workflow t-… (browser role)`) and no step; it stays running and shows `waiting` | `coordinator.py: acquire`, `holder_text` |
| Direct calls: a write by the brain to a held resource is refused as `busy`, unless it is the tool the holder's current step was handed out for | `coordinator.py: gate_call` (used by `workspaces.make_handler`) |
| Roles `research`, `browser`, `map`, `coding`, `file`, `monitoring`: a name, a line for the user and the tools its steps may use. A role only narrows a workflow (a step outside the set refuses the plan); there is no delegation, shell tools are in no role, background agents keep their read-only guard (decision 0012) | `jarvis_voice/tasks/roles.py` (`ROLES`, `check_steps`, `menu`) |
| Dependencies: `depends_on` (at most 8, checked to exist, no self-reference); a task starts only when every one is `done`, waits while any is open, and fails when one failed, was cancelled, stopped or is gone | `coordinator.py: clean_dependencies`, `dependency_state`, `tasks/tools.py start_task` |
| The emergency stop's `tasks` target stops running workflows and frees every lock | `main.js` (`addStopHook('workspace-tasks', …)`), `voice-beta stopWorkspaceTasks` |
| Interrupted: at engine start a task left `running` whose plan still has an unfinished step that writes, sends or clicks becomes `interrupted` (an irreversible step left `started` becomes `needs_verify`); read-only work is queued again (failed after `MAX_ATTEMPTS`). Interrupted tasks are said once in a conversation and wait for Resume or Cancel; they never go on by themselves | `tasks/store.py: requeue_interrupted`, `acts_on_resume`, `flag_unfinished_irreversible`, `runner.py: announce_interrupted` |
| Task summary fields for the window: `role`, `workspaceId`, `dependsOn`, `waiting`, `locks`, status history (only shapes the page may receive) | `voice-beta/shared.js: taskSummary`, `plainTask` |
| App side: one `workspace_tasks` row per engine task linked to a workspace (`engine_task_id` unique) and a `task_checkpoints` row each time its steps move (newest 50 kept); not layout, so no workspace event and no change-counter bump; `workspaces:tasks` reads them; old rows cleaned (section 16) | `workspaces/controller.js: taskSync`, `tasks`, `taskPrune`; `main.js onTask` |
| Tasks panel: open / all filter; per task its role, "this workspace", status, where an interrupted task stopped (`stoppedAt` from the last checkpoint), why it waits, what it waits for, which workspace / tab it holds, its history; Pause, Resume, Stop. An interrupted task is offered for Resume with a note at the top | `features/workspaces/panels/TasksPanel.tsx`, `features/tasks/logic.ts` |
| Tests: locks, expiry, waiting with a reason, release on stop and on the emergency stop, two workflows never on one tab, reads not blocked, roles, dependencies, the state machine, interrupted vs re-queued, never resumed silently, told once, summary fields (25); task links, checkpoints, the IPC channel, clean-up | `jarvis-voice/tests/test_task_coordination.py`, `tests/node/workspace-tasks.test.js` |

**Limits:** locks live in the engine's memory and are per engine; "active" and an explicit id of the
same workspace or tab are two different lock names (the engine keeps no workspace state). Roles and
the TTL / wait values are first values.

## 16. Follow-ups closed after Phase H

| What | Where |
|---|---|
| Move a panel to another workspace from its header menu (other open workspaces; one that already has a browser is shown but cannot be chosen); a moved browser panel takes its tabs, in memory and in `browser_tabs`. Ctrl+Alt+←/→/↑/↓ puts the focused panel on that side of the area | `WorkspaceHub.tsx: MoveMenu`, `PanelLayout.tsx`, `layout.ts` (`edge`), `shortcuts.ts`, `browser/controller.js: moveWorkspace`, `main.js` (`panel-moved` → `moveWorkspace`) |
| The hub says "signed out" or "Face Lock" (`signed_out` / `locked` refusal) | `workspaces-handlers.js` (`isSignedOut`), `services/workspaces/store.ts`, `WorkspaceHub.tsx` |
| Per-site permissions in the Jarvis Browser: camera, microphone, geolocation, notifications, clipboard-read are asked in a banner in the panel (the page steps aside, `browser:overlay`), remembered per origin in `browser_settings.json`, listed and removed in Settings > Safety; everything else denied; nothing asked while automation drives the tab (denied, not remembered; automation taking a tab drops its open question; a question unanswered for 60 s is a "no") | `browser/guards.js` (`askablePermissions`), `browser/controller.js` (`askPermission`, `answerPermission`), `browser/settings.js`, `browser-handlers.js` (4 channels), `BrowserPanel.tsx`, `SitePermissionsGroup.tsx` |
| Suspension keeps in-page state: the page is asked first (isolated world); a focused editable field or typed but unsent input keeps the tab live (logged); otherwise the scroll position is restored after the reload | `browser/guards.js: pageSuspendState`, `pageScrollRestore`; `browser/controller.js: suspendSafely` |
| `workspace_tasks` clean-up at start (after 2 min) and daily: finished links older than 30 days, and links whose engine task is gone (only when the engine's own list was read) | `workspaces/task-prune.js`, `controller.js: taskPrune` |
| A `workspaces/` folder made before Phase H is tightened to 0700 at every start (POSIX) | `platform/paths.js: ownerOnlyDir`, `workspaces/store.js` |
| Status > Logs uses the shared mask (`<user>`, `<email>`, `<openai-key>` …; long key-like runs `<redacted>`) | `services/logs.ts`, `services/mask.ts: maskStrict`, `mask-rules.json` (`opaque`) |
| The platform app catalog on Windows (Start menu shortcuts) and macOS (.app bundles) | `platform/apps.js: findOtherApp` |

## 17. Phase I on Linux (30 December 2026)

Run on the Linux machine (Ubuntu, GNOME on Wayland, Node 22, Electron 45.6.0) against `cfe4e20b`
plus the fixes listed below. The app was driven in the test profile (`AXE_PROFILE=jarvis-smoke`)
through the Chrome DevTools protocol, with real mouse and key events.

### Checks

| Check | Result |
|---|---|
| `node --test "tests/node/*.test.js"` | 4,618 pass, 0 fail, 33 skipped (after the fixes) |
| `vitest run` (renderer) | 227 files, 2,414 tests pass. The command exits 1 on this machine only because an empty `/home/laralink/package.json` outside the repository cannot be parsed |
| `tools/run-py-tests.js voice` | 6,069 pass, 209 skipped |
| `tools/run-py-tests.js computer` | 315 pass, 131 skipped |
| `tsc` renderer and cockpit | no errors |
| `tools/check-ipc.js` | allowlist 454, handled 454, owed 0 |
| `tools/sbom.js --check` | SBOMs match the lock files |
| `tools/dev-tools.js audit` | `pnpm audit --prod` clean. `pnpm audit` (development packages): 1 low, 1 moderate. `pip-audit`: Pillow 13.0.0 has CVE-2026-137940 with no fixed version yet (voice and computer runtimes) |
| `dist:linux` steps run one by one | `Jarvis-1.0.0-linux-amd64.deb` and `Jarvis-1.0.0-linux-x64.tar.gz` built. This build was made before the fixes below |
| `tools/check-package.js` | no development tools and no licence problems; notes LIC-06 (PyAV's GPL x264/x265 libraries, no Linux stand-in yet) |

The local `computer-runtime` venv was older than its lock (it still held pyautogui, mouseinfo and
pymsgbox), which failed `licence-packaging.test.js`. `node tools/setup-runtimes.js computer` synced
it. Nothing in the repository changed for that.

### Hand test

| Area | What was done | Result |
|---|---|---|
| Workspaces | templates, 25 workspaces made quickly, rename with HTML, emoji and 175 characters | works; the name is escaped and cut at 120 characters; workspaces came back after a restart and after a killed run |
| Jarvis Browser | `file:`, `javascript:`, `data:`, `chrome:`, `view-source:`, 127.0.0.1, `localhost`, `[::1]`, `0x7f000001`, `127.1`, `2130706433`, 192.168.10.1, 169.254.169.254 and a public name resolving to 127.0.0.1 | every one refused with the right message; example.com and wikipedia.org open |
| Jarvis Browser | 40 tabs across workspaces | the 41st is refused ("Too many tabs are open.") |
| Map | panel without a provider key | "Map not set up" with the way to Settings |
| Cockpit | first run on Linux: GNOME on Wayland, the app as an X11 client | draws and answers; pages open inside it after fix 5 |

Redirects to private addresses could not be tried by hand: the public redirect services refuse them
themselves. The unit tests of `browser/guards.js` cover them.

### Fixed

1. **Top bar jumped at the default window size.** At 1280 px fit level 2 overflowed by about 5 px, so
   the bar moved between levels 2 and 3 whenever a flag or label changed width. The brand appeared
   and went, and the page buttons moved about 240 px under the pointer. Level 2 now closes its gaps
   to 10 px, which leaves about 9 px spare (`styles/app.css`).
2. **The active workspace tab was out of view.** A new workspace opens at the end of the strip, and
   the strip did not scroll to it (`workspaces/TabStrip.tsx`).
3. **Jarvis Browser: the new-tab button scrolled away.** With many tabs, "+" was the last item in the
   scrolling list. It now sits outside the list, and the active tab is scrolled into view
   (`browser/BrowserPanel.tsx`).
4. **Jarvis Browser: a page without a title kept the last page's name** (JSON, plain text). A new
   document now clears the title, and Chromium's own title is used when the page sets none
   (`services/browser/tabs.js`). The panel's text is also 13 px like the other panels: at 14 px its
   toolbar took three rows in a narrow panel and left the page almost no height (`browser.css`).
5. **Cockpit on Linux: pages stayed hidden.** On GNOME under XWayland the window levels are not kept.
   A window shown without the focus is stacked under the focused cockpit. A window the cockpit
   minimised at start also stayed iconic through `hide()` and `restore()`. The page now gets
   restored while it is still mapped, and takes the focus the first time it shows
   (`services/cockpit-pages.js`, test in `cockpit-linux.test.js`).
6. **Smoke runs could not reach the workspaces, browser or map.** `heldOrLocked` refused them while
   signed out even when a smoke run skips the sign-in screen, though `windowMayAct` let the same run
   chat. Both now follow `smokeSkipsSignIn`, which is never true in a packaged app (`main.js`).
7. **Five Node test files ended as "cancelled" on Node 22** (`cfe4e20b`). The code's unref'd timers
   left the event loop empty while a test still waited.

### Found, not fixed

- **Cockpit disk space on Linux counts the space reserved for root.** It shows 83.4 GB free and 64 %
  where `df` shows 72 GiB available and 68 %. `src/cockpit/shell/readings.ts` uses `size - used`
  from `fsSize()`; `size - available` is what can be written. `src/cockpit` is imported and not
  edited here, so this belongs to the cockpit's own source.
- **A killed app leaves its `gdbus monitor` children** (`linux-session-lock.js`), and they keep any
  socket the app had open. A normal quit, SIGTERM included, ends them. A crash or SIGKILL does not.
- **Jarvis Browser: a refused address stays in the address bar**, except for `file:`, which goes
  back to the page's address. This is harmless but inconsistent.
- **The template menu gives every workspace its template's name**, so many workspaces read
  "General", "General", ….

### Not run

Windows and macOS builds; a build of the packages after the fixes; speech; any chat turn (no model
was called); the cockpit on X11 proper and on other Wayland desktops.
