# Jarvis Operating Environment — plan

> Status (30 December 2026): **Phases A to H are built; Phase I was run on Linux on 30 December**
> (tests, build, package and a hand test of the app; see section 17 of the audit). Written 21 December
> 2026 as a plan. What was actually built, and where it differs from this plan, is in
> [JARVIS_WORKSPACE_AUDIT.md](JARVIS_WORKSPACE_AUDIT.md): sections 11 to 16 per phase, section 17 for
> Phase I. The phase descriptions below are the original plan and are kept as written.
>
> | Phase | State | Where it is described as built |
> |---|---|---|
> | A — Audit | done | audit sections 1 to 10; DECISIONS.md 0006 to 0013 |
> | B — Workspace Controller | built | audit section 11 |
> | C — Visual Hub | built | audit section 12 |
> | D — Jarvis Browser | built | audit sections 10 and 16 (no section of its own) |
> | E — Map | built | audit sections 10 and 16 (no section of its own); a provider key is needed |
> | F — AI tools | built | audit section 13 |
> | G — Task coordination | built | audit section 15; DECISIONS.md 0014 |
> | H — Recovery, security, limits | built | audit section 14 |
> | I — Regression and build | run on Linux; Windows and macOS builds not run | audit section 17 |
> Scope: workspaces, a multi-panel Visual Hub, Jarvis's own browser, a geographic map, AI tools
> for all three, multi-agent coordination, persistence and recovery.
> This is an upgrade of the existing app. Nothing here replaces the brain, the Visual Hub, the
> web agent, Chrome control or the Memory Map.

## 1. What exists today (first look)

Checked in the repository on 21 December 2026. Items marked *(to confirm)* were seen by name only
and are settled in Phase A.

| Area | What is there |
|---|---|
| Stack | Electron 45.6.0, React 18.3.1, TypeScript 7.0.2, Vite 8.4.1, Vitest 5.1.2, better-sqlite3 13.2.0, pnpm 10 |
| Main process | `electron/main.js` (2,581 lines), `electron/preload.js` (430), 35 handler files in `electron/main/ipc/` with `validate.js` and `channel-checks.js`; `pnpm ipc:check` verifies the preload allowlist |
| Visual Hub | `src/renderer/features/visual/` and `src/renderer/services/visual/hub.ts`: one model-written HTML page at a time, streamed, last 6 kept for the session only. Shown in `<iframe sandbox="allow-scripts" srcDoc>` (`VisualFrame.tsx`). Opened over the orb from `App.tsx`; it is not a routed page |
| Web agent | `electron/services/web-agent.js`: one hidden `BrowserWindow`, in-memory partition `jarvis-web-agent`, no preload, sandboxed, public http(s) only (DNS checked on every request), downloads and pop-ups denied, no typing into password/payment/OTP fields, one session, max 60 actions, 5-minute idle close |
| Web safety | `electron/services/web-safety.js`: ask-before-important clicks, page-text redaction; plus `url-guard.js`, `safe-fetch.js`, `injection-scan.js`, `frame-guard.js`, `fs-policy.js`, `path-guard.js`, `security-log.js`, `approval-requests.js` |
| Engine side of the browser | `jarvis-voice/jarvis_voice/browser.py`: the brain's browser tools, `wrap_untrusted` for page text, `confirm_needed` for buy/pay/send |
| Chrome control | `electron/services/chrome-control.js`, `jarvis_voice/chrome.py`, `extensions/` — the user's own Chrome. Separate capability, stays as it is |
| Brain and tools | Python engine in `jarvis-voice/jarvis_voice/` (`agent.py`, `agent_sdk.py`, `capabilities.py`, `agent_gate.py`, `approval.py`, `audit.py`, `taint.py`) |
| Tasks and agents | `jarvis_voice/tasks/` (`agents.py`, `plan.py`, `runner.py`, `store.py`, `workflow.py`, `guard.py`, `tools.py`) *(to confirm what it already covers)* |
| Storage | SQLite memory database with numbered, additive, transactional migrations (`electron/services/memory/schema.js`); a second pattern of idempotent "create what is missing" tables (`electron/services/self/tables.js`); `local-data.js` JSON store; `durable-save.js`; `update-guard.js` copies user data before a new version migrates it |
| Emergency stop | `electron/services/emergency-stop.js`: one `stopAll(reason)` for shortcut, overlay, floating window and voice |
| Memory Map | `src/renderer/features/memory/MemoryMap.tsx` — a map of memories, not geography. Not touched |
| Tests | 234 files in `tests/node/`, Vitest for the renderer, Python tests through `tools/run-py-tests.js`; `pnpm test:all` runs everything plus `tsc` and the IPC check |

Not in the repository today: `WebContentsView`/`<webview>` use for a visible browser, any map
library (MapLibre, Leaflet), a workspace concept, saved Visual Hub pages across restarts
*(to confirm)*.

Uncommitted work on `main` at the time of writing (`jarvis-voice`: `agent.py`,
`capabilities.py`, `command_rules.json`, `config.py`, `hostos.py`, `machine.py` and tests) belongs
to another task and must not be overwritten.

## 2. Decisions proposed

Each is a proposal until Phase A confirms it against the code.

1. **Browser view: `WebContentsView`.** Electron 45 has it; `BrowserView` is deprecated and
   `<webview>` is discouraged. One `WebContentsView` per browser tab, owned by the main process,
   positioned over a placeholder rectangle the renderer reports.
2. **One browser core, two faces.** The guards in `web-agent.js` (public-address check, permission
   denial, isolated-world DOM reading, sensitive-field refusal, ask-before-important) move into a
   shared module. The hidden web agent and the visible Jarvis Browser both use it. The brain's
   existing browser tools keep working unchanged.
3. **Workspace Controller lives in the main process** (`electron/services/workspaces/`). It is the
   only writer of workspace state. The renderer and the engine send commands and receive events;
   neither holds its own copy as truth.
4. **Storage: a new SQLite file `workspaces.db`** next to the memory database, using the memory
   database's migration pattern (numbered, additive, one transaction per step). Keeping it out of
   the memory database keeps its `user_version` sequence untouched. `update-guard.js` gets the new
   file added to its copy list.
5. **Map: MapLibre GL JS** behind a provider interface (tiles, geocoding, routing, search). The
   default has no bundled key: the user picks a provider and enters a key in Settings; without one
   the panel shows a setup state, not a broken map. OpenStreetMap's public tile and Nominatim
   servers are not used as a silent default (their usage policies forbid app-scale use).
6. **Panels are a registry.** Each panel type registers `{ type, title, component, serialize,
   restore }`. The existing HTML visual becomes the `visual` panel, same sandboxed iframe.
7. **Tools go through the existing registry and gate** (`agent_sdk.py`, `agent_gate.py`,
   `approval.py`, `audit.py`). No second brain, no second approval path.
8. **Browser profile is in-memory by default.** A persistent profile is a separate partition,
   turned on only by an explicit setting, with "clear browsing data" beside it. Passwords are never
   stored by the app.

## 3. Phases

Every phase ends with: tests added and run, `pnpm test:all` green, security notes, docs updated,
one or more small commits.

### Phase A — Audit and architecture
- Read in full: `main.js`, `preload.js`, `ipc/index.js`, `web-agent.js`, `web-safety.js`,
  `chrome-control.js`, `visual/*`, `hub.ts`, `App.tsx`, `browser.py`, `visual.py`,
  `agent_sdk.py`, `agent_gate.py`, `tasks/*`, `memory/schema.js`, `self/tables.js`,
  `emergency-stop.js`, `update-guard.js`.
- Settle the *(to confirm)* items and the eight decisions above.
- Output: `docs/JARVIS_WORKSPACE_AUDIT.md` (findings) and ADR entries in `docs/DECISIONS.md`.

### Phase B — Workspace Controller and persistence
- `electron/services/workspaces/`: `schema.js` (migrations), `store.js`, `controller.js`, `events.js`.
- Tables: `workspaces`, `panels`, `browser_tabs`, `bookmarks`, `browser_history`, `map_state`,
  `saved_locations`, `saved_routes`, `workspace_tasks`, `task_checkpoints`.
- Operations: create, rename, close, reopen, duplicate, reorder, pin, switch, open/close/move
  panel, save, restore. Stable IDs. Every change is one transaction and one event.
- IPC: `workspaces-handlers.js` with validated inputs; preload allowlist entries; `ipc:check` passes.
- Tests: lifecycle, ordering, duplicate, migration from empty and from v1, restore after a
  simulated crash, invalid input rejected.

### Phase C — Visual Hub upgrade
- Workspace tab strip (create, close, rename, duplicate, pin, drag to reorder).
- Panel layout: split tree with resizable dividers, drag to rearrange, maximise/restore.
- Panel registry; first panels: `visual` (existing streamed page, zoom, save, history), `tasks`,
  `files`, `research`, `monitoring`. Browser and map arrive in D and E.
- Templates (General, Research, Coding, Map, Monitoring), keyboard shortcuts, empty/loading/error states.
- The hub's current behaviour (brain's `show_visual`, prompt box, gestures) keeps working: an old
  call opens a `visual` panel in the active workspace.
- Tests: reducer tests for layout, component tests for tabs and panels, existing
  `VisualHub.test.tsx`, `tools.test.tsx`, `guide.test.tsx`, `gesture.test.tsx` stay green.

### Phase D — Jarvis Browser
- `electron/services/browser/`: `guards.js` (shared with the web agent), `tabs.js`
  (`WebContentsView` per tab), `controller.js`, `downloads.js`, `history.js`, `bookmarks.js`.
- UI panel: tab strip, address/search bar, back, forward, reload, stop, loading state, title and
  favicon, find in page, zoom, screenshot, bookmarks, history, downloads, clear data.
- Pop-ups open as a new tab after the same URL checks, or are refused. Permissions denied by
  default, asked per site for the few that make sense. Downloads go to a chosen folder after a
  prompt; no silent writes.
- Automation: the same action set as the web agent (open, read, click, type, press, scroll, back,
  forward, screenshot, tabs), acting on the visible tab, with the same ask-before-important rule.
- User takeover: any user input in a tab pauses the brain's actions on that tab until released.
- Tests: guards (malicious URL, private address, redirect, pop-up), tab lifecycle, sensitive-field
  refusal, IPC authorisation (a page cannot reach app IPC), an Electron smoke run opening two tabs.

### Phase E — Geographic map
- New dependency: `maplibre-gl` (BSD-3-Clause). Justification: no map renderer in the app today.
- `src/renderer/features/geomap/` (named apart from `memory/MemoryMap.tsx`) and
  `electron/services/geo/` with provider adapters: tiles, geocode, reverse geocode, route, search.
  Network calls go through the main process (key stays out of the page, rate limit and cache there).
- Features: pan/zoom, styles, search, markers with labels and pop-ups, draw areas, routes,
  distance (computed locally), saved locations and routes, history, per-workspace state.
- Current location only after the user allows it, per request.
- Attribution always shown as the provider requires.
- Tests: adapter contract tests with recorded responses, distance maths, state save/restore,
  missing-key state.

### Phase F — AI tools
- Engine modules `workspaces.py`, `browser_ui.py`, `geomap.py` registered through `agent_sdk.py`,
  listed truthfully in `capabilities.py`.
- Tools: `workspace_*` (list, create, close, switch, rename, duplicate, reorder, restore,
  get_state, open_panel, close_panel), `browser_*` (open, search, new_tab, close_tab, switch_tab,
  get_tabs, read_page, click, type, press, scroll, screenshot, back, forward, reload, bookmark,
  get_history), `map_*` (open, search_location, geocode, reverse_geocode, add_marker,
  remove_marker, set_view, draw_area, calculate_distance, find_route, save_location, get_state).
- Each tool: schema-checked input and output, permission check, timeout, structured result with a
  status, audit entry. Page text and map provider text come back wrapped as untrusted.
- A failed action returns a failure; `verify_done.py` / `honesty.py` rules apply so Jarvis does not
  report success.
- Tests: schema tests per tool, gate tests, an end-to-end "research workspace about electric
  vehicles" run against a local test site.

### Phase G — Multi-agent coordination
- Build on `jarvis_voice/tasks/` after Phase A shows what it already does.
- Roles as configurations of the existing runner (research, browser, map, coding, file,
  monitoring), not new engines.
- A coordinator that owns shared resources: one writer per workspace, one actor per browser tab.
- Delegation, dependencies, status, retries with a limit, cancellation, approval pass-through,
  history; all shown in the `tasks` panel.

### Phase H — Recovery, security, performance
- Task checkpoints; on start, tasks left "running" are marked interrupted and offered for resume.
- Workspace restore after a crash; a restore failure is reported, never hidden.
- `emergency-stop.js` gains two targets: browser automation and workspace tasks.
- Security review against section 12 of the directive; additions to `docs/SECURITY_REVIEW_ELECTRON.md`.
- Limits: live `WebContentsView` count, background tabs suspended, map tile cache size.

### Phase I — Regression and build
- `pnpm test:all`, `pnpm ipc:check`, `pnpm audit:deps`, `pnpm sbom:check`, `pnpm package:check`,
  `pnpm dist:linux`; Windows and macOS builds on their own machines.
- Final report with the twelve items the directive asks for, each marked implemented, tested,
  partial or planned, with the real command output.

## 4. Order and size

| Phase | Depends on | Rough size |
|---|---|---|
| A | — | small |
| B | A | medium |
| C | B | large |
| D | B, C | large |
| E | B, C | medium |
| F | B, D, E | medium |
| G | F | medium |
| H | D, F, G | medium |
| I | all | small |

D and E are independent of each other once C is in.

## 5. Risks

| Risk | Handling |
|---|---|
| `WebContentsView` sits above the page, so app menus and dialogs can end up under it | Hide or shrink the view while an app overlay is open; test with the approval banner |
| Wayland: view bounds and drag-and-drop behave differently | Test on the Linux box early in D; see `docs/LINUX_SUPPORT.md` |
| A visible browser with a persistent profile holds real logins | Off by default, separate partition, clear-data control, sensitive-field rule unchanged |
| Map providers cost money or limit requests | Provider interface, key in Settings, cache and rate limit in main, clear "not configured" state |
| `main.js` is already 2,581 lines | New services in their own folders; `main.js` only wires them |
| Two branches adding migrations | Separate database file with its own version sequence |
| Hub rewrite breaks gestures or `show_visual` | Old entry points kept and covered by the existing tests before any layout change |

## 6. Needed from the user

- Which map provider to use first (MapTiler, Stadia, Mapbox-compatible, or a self-hosted server), and a key.
- Whether a persistent browser profile is wanted at all in the first release.
- Whether the Windows session or this Linux session owns each phase, so cross-platform docs stay in one place.

## 7. Done means

The sixteen acceptance points of the directive, each with a test or a recorded run as evidence.
Until then every item in this file is planned, not implemented.
