# Evidence: UI and UX audit, 22 Dec 2026

Worktree `NEMESIS-qa`, branch `final-qa`, from `main` `123d69d`. Renderer build in `dist/next` dated
22 Dec 13:06 (newer than the last renderer commit, 10:56). No code was changed.

Privacy: these extracts were cleaned before saving. E-mail addresses, the PC's user name, the Wi-Fi address,
chat titles, notes and memory facts from the smoke profile were removed. No key, token or key-store file
was opened, printed or copied. The smoke run's own `key-file-fields` and `keys` probe lines were dropped.

## Runs (all in the smoke profile `%APPDATA%/jarvis-smoke`; never the real profile)

| Run | Command (from `C:/ai-agent/NEMESIS-qa`) | Window | Language / name |
|---|---|---|---|
| 1 | `AXE_SMOKE=1 AXE_PROFILE=jarvis-smoke AXE_SMOKE_SKIP_ONBOARDING=1 AXE_SMOKE_MS=40000 npx electron .` | 1280x820 | English, Jarvis |
| 2 | run 1 plus `AXE_SMOKE_MS=80000 AXE_SMOKE_STEPS=<steps-en.json>` | 1280x820 | English, Jarvis |
| 3 | run 2 with `language.json` set to `{"mode":"bn"}` and `assistant-name.json` `{"name":"Nova"}` | 1280x820 | Bangla, Nova |
| 4 | run 2 plus `AXE_SMOKE_SIZE=1000x680`, Bangla | 1000x680 | Bangla, Jarvis |
| 5 | focused repeat: World page, then Settings, then Settings > Phone, state read every 3 s for 33 s | 1280x820 | English |

After runs 3 and 4 the smoke profile was put back: `language.json` = `{"mode":"en"}` (its value before),
`assistant-name.json` removed (it did not exist before). All five runs exited with code 0.

Screenshots are in `%APPDATA%/jarvis-smoke/logs/` (`smoke.png`, `step-qa-*.png`, `step-qabn-*.png`,
`step-qasm-*.png`, `step-qa-phone-end.png`). They were not copied here: they show the profile's notes,
memory and account. **Note:** some step screenshots lag one or two views behind their name (for example
`step-qa-page-character.png` and `step-qa-page-skills.png` show the Status page), because the capture is
slow on this loaded PC. The audit lines below were taken inside the page 1.1 s after each click and are
the record; the screenshots were only used to look at layout.

## The walk (runs 2 to 4)

78 steps: home, the ten top-bar pages (`visual`, `world`, `notes`, `todos`, `routines`, `memory`,
`skills`, `character`, `status`, `self`), Settings with all 22 sections, Escape, the four drawer tabs,
and the Ctrl+K launcher. Each view: one click by page script, then this audit in the page:

- `ctrls`: visible buttons, links, inputs, switches, tabs, sliders.
- `unnamed`: visible controls with no name (no aria-label, aria-labelledby, text, label, placeholder or title).
- `titleOnly`: controls whose only name is the `title` attribute.
- `selects`: number of native `<select>` elements in the page.
- `off`: visible elements with their own text that end past the right edge of the window.
- `ellip`: text cut with "..." (by design, with a tooltip).
- `jarvis`: on-screen text that still contains "Jarvis", "JARVIS" or "জার্ভিস".
- `latin` (Bangla runs only): visible text runs of two or more words with no Bangla letter.

The self button is shown only while self-awareness is on; it is off in this profile, so `no button self`
is expected, and the `page:self` line repeats the Status page.

Known false positive: the 16 `button.nx-rail-item` rows in the Work drawer show as `unnamed`. They have
text (`HistoryRail.tsx:62-104`) but use `content-visibility: auto` (`styles/app.css:6787-6793`), so
`innerText` is empty until they are scrolled into view. Their accessible name comes from the text.

## Run 1: baseline smoke (the exact command from the brief)

```

[LocalOnly] Local-only mode off
[Main] network service: in the main process; audio service: in the main process; GPU: separate
[Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
[Main] key store: async, 4 file(s), encryption on
[Bootstrap] Jarvis data directories ready.
[DesktopManager] Registering desktop control handlers...
[DesktopManager] ✅ Desktop screenshot handler registered
[Safety] rule table mode: log (safety-rules.json: missing)
[KeyStore] a key file changed outside the app; read with the old sync call
(electron) 'safeStorage.decryptString' is deprecated and will be removed. Please use 'safeStorage.decryptStringAsync' instead.
[Main] Static server on http://127.0.0.1:48346
[Main] page files changed since last launch: browser cache cleared
[Main] Renderer dom-ready: http://127.0.0.1:48346/next/index.html
[Main] Renderer loaded: http://127.0.0.1:48346/next/index.html
[Smoke] localStorage seed: already
[Awareness] Held (smoke run; AXE_SMOKE_AWARENESS=1 starts it): not started in this run.
[Main] First paint — background work may start.
[Smoke] voice-beta: {"ok":true,"state":"stopped","error":null,"running":false,"identityGate":{"enabled":false,"mode":"log","confirmed":false,"failing":false,"attempts":1}}
[Smoke] memory: {"ok":true,"enabled":true,"ready":true,"paused":false,"stats":{"turns":112,"sessions":42,"memories":8,"candidates":0,"pinned":0,"episodes":1,"openIntentions":1,"characterEvents":0,"firstTurnAt":1797241722895,"lastTurnAt":1797666150376,"paused":false},"pinned":{"count":0,"chars":0,"ma
[Smoke] file-memory: {"ok":true,"enabled":true,"dir":"C:\\Users\\[user]\\AppData\\Roaming\\jarvis-smoke\\Memory\\[user]@local","migrated":true,"notes":0,"bytes":0}
[Smoke] visual-memory: {"ok":true,"photos":0,"face":{"known":false}}
[Smoke] awareness: {"ok":true,"running":false,"focusWatcher":false}
[Smoke] facelock: {"supported":true,"enabled":false,"locked":false,"templateCount":0,"enrolledAt":0,"attemptsLeft":5,"maxAttempts":5,"lockoutMs":0,"threshold":0.5,"pinLength":6}
[Smoke] ptt: {"mode":"ptt","status":{"state":"ready","error":null}}
[Smoke] gesture: {"phase":"off","prefs":{"reach":"medium","naturalScroll":true},"error":"","delegate":""}
[Computer Runtime] pyvenv.cfg home → C:\ai-agent\NEMESIS-qa\python-runtime\python
[Smoke] computer: {"available":true,"configured":false,"state":"idle","agentState":"idle","agentReady":false,"loadingFor":0,"error":null,"busy":false,"task":null,"screen":null,"python":"C:\\ai-agent\\NEMESIS-qa\\computer-runtime\\venv\\Scripts\\python.exe","tesseract":null}
[Smoke] renderer url: http://127.0.0.1:48346/next/index.html | voice-beta: {"ok":true,"state":"stopped","error":null,"running":false,"identityGate":{"enabled":false,"mode":"log","confirmed":false,"failing":false,"attempts":1}}
[Smoke] screenshot C:\Users\[user]\AppData\Roaming\jarvis-smoke\logs\smoke.png { width: 1280, height: 820 }
[Shutdown] Started
```

## Run 2: English walk, audit lines


```
[Smoke] step qa-home js → {"tag":"home","lang":"en","ctrls":33,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["JARVIS APP","message or start voice — Jarvis connects when you need i","Message to Jarvis"],"latin":[]}
[Smoke] step qa-page-visual js → {"tag":"page:visual","lang":"en","ctrls":46,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis"],"latin":[]}
[Smoke] step qa-page-world js → {"tag":"page:world","lang":"en","ctrls":63,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis"],"latin":[]}
[Smoke] step qa-page-notes js → {"tag":"page:notes","lang":"en","ctrls":49,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis"],"latin":[]}
[Smoke] step qa-page-todos js → {"tag":"page:todos","lang":"en","ctrls":55,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","n. Add one above, or ask Jarvis."],"latin":[]}
[Smoke] step qa-page-routines js → {"tag":"page:routines","lang":"en","ctrls":47,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jobs Jarvis does on a schedule while","s while the PC is off or Jarvis is closed. A run that wa"," runs once the next time Jarvis starts. While Jarvis is ","et. Add one here, or ask Jarvis: \"every morning at 8, te"],"latin":[]}
[Smoke] step qa-page-memory js → {"tag":"page:memory","lang":"en","ctrls":73,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","While paused, Jarvis neither saves nor recall","ent this month: $0.0020. Jarvis tidies memory with your ","f unless you turn it on. Jarvis lists what you said you ","our chats. Kept quietly; Jarvis reminds you once when on"],"latin":[]}
[Smoke] step qa-page-skills js → {"tag":"page:skills","lang":"en","ctrls":172,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","asurable improvements to Jarvis workflows and behavior.","me from the list below). Jarvis downloads only its SKILL","aid you will want again, Jarvis may suggest saving it as"],"latin":[]}
[Smoke] step qa-page-character js → {"tag":"page:character","lang":"en","ctrls":44,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis"],"latin":[]}
[Smoke] step qa-page-status js → {"tag":"page:status","lang":"en","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","rs measured yet. Talk to Jarvis and look again."],"latin":[]}
[Smoke] step  js → "no button self"
[Smoke] step qa-page-self js → {"tag":"page:self","lang":"en","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","rs measured yet. Talk to Jarvis and look again."],"latin":[]}
[Smoke] step  js → {"tag":"settings:keys","lang":"en","ctrls":92,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Gemini, Claude, OpenRouter"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","pt encrypted on this PC. Jarvis never shows a saved key "],"latin":[]}
[Smoke] step qa-set-brain js → {"tag":"settings:brain","lang":"en","ctrls":85,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","How long Jarvis thinks before it answers","he chosen model is gone, Jarvis switches to the nearest ","ff: nothing is read. On: Jarvis indexes the folders belo"],"latin":[]}
[Smoke] step qa-set-memory js → {"tag":"settings:memory","lang":"en","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","Jarvis can use a folder of note","its own. An AGENTS.md or JARVIS.md at the top of the fol","Off by default. On: Jarvis reads the folder below a"],"latin":[]}
[Smoke] step qa-set-voice js → {"tag":"settings:voice","lang":"en","ctrls":84,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Speech, listening, voice"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","How Jarvis hears you and how it sou","Jarvis Voice — talks with you a","You talk or type, and Jarvis answers and does the wor"],"latin":[]}
[Smoke] step qa-set-gesture js → {"tag":"settings:gesture","lang":"en","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","tself, and it stops when Jarvis locks or the PC sleeps.","Talk to Jarvis"],"latin":[]}
[Smoke] step qa-set-safety js → {"tag":"settings:safety","lang":"en","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","How much Jarvis asks before it acts, and","Jarvis does what you ask withou","lways refused. And after Jarvis has read a web page, an "],"latin":[]}
[Smoke] step qa-set-facelock js → {"tag":"settings:facelock","lang":"en","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","Locks Jarvis when Windows locks or sl"],"latin":[]}
[Smoke] step qa-set-people js → {"tag":"settings:people","lang":"en","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Who uses Jarvis","Jarvis Remote","veral people can use one Jarvis. It keeps them apart and","When this is on, Jarvis knows who it is dealing "],"latin":[]}
[Smoke] step qa-set-notify js → {"tag":"settings:notify","lang":"en","ctrls":73,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","When Jarvis may interrupt you, and w"," as saying \"be quiet\" to Jarvis: no suggestions, follow-","n three times in a week, Jarvis stops bringing it up for"],"latin":[]}
[Smoke] step qa-set-startup js → {"tag":"settings:startup","lang":"en","ctrls":66,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","Whether Jarvis is ready when you sign i","Start Jarvis with Windows","Jarvis starts quietly in the ba"],"latin":[]}
[Smoke] step qa-set-interface js → {"tag":"settings:interface","lang":"en","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Language, motion, sounds"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","How Jarvis looks on this PC.","Language of Jarvis and this interface","Jarvis always answers in Englis"],"latin":[]}
[Smoke] step qa-set-devices js → {"tag":"settings:devices","lang":"en","ctrls":66,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","Jarvis can read the sensors of ","d below are ever opened; Jarvis never tries other ports "],"latin":[]}
[Smoke] step qa-set-teach js → {"tag":"settings:teach","lang":"en","ctrls":66,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Show a task once, keep it as a skill"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","Do a task once while Jarvis watches. It becomes a sk",", check and approve, and Jarvis can do it again when you","Let Jarvis learn tasks by watching"],"latin":[]}
[Smoke] step qa-set-profile js → {"tag":"settings:profile","lang":"en","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote","What Jarvis knows you as. Kept on th"],"latin":[]}
[Smoke] step qa-set-account js → {"tag":"settings:account","lang":"en","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote"],"latin":[]}
[Smoke] step qa-set-billing js → {"tag":"settings:billing","lang":"en","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","Message to Jarvis","Jarvis Remote"," to pay for this copy of Jarvis.","t set up on this copy of Jarvis."],"latin":[]}
[Smoke] step qa-set-mail js → {"tag":"settings:mail","lang":"en","ctrls":77,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Gmail, Outlook, your calendar"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Jarvis Remote","r Microsoft account, and Jarvis can read your calendar a","pprove, every time. What Jarvis reads is passed to the A"],"latin":[]}
[Smoke] step qa-set-home js → {"tag":"settings:home","lang":"en","ctrls":81,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Home Assistant on your network"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Jarvis Remote"," own Home Assistant, and Jarvis can see and switch the d","pprove, every time. What Jarvis sees of your devices is "],"latin":[]}
[Smoke] step qa-set-map js → {"tag":"settings:map","lang":"en","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":2,"off":[],"ellip":["span.nx-settings-tab-note:Map tiles and place search"],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Jarvis Remote","s are straight lines and Jarvis says it cannot route."],"latin":[]}
[Smoke] step qa-set-connectors js → {"tag":"settings:connectors","lang":"en","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Jarvis Remote"," server on the internet. Jarvis can then use its tools w","Connectors are used by Jarvis’s agent brain (Jarvis Vo"],"latin":[]}
[Smoke] step qa-set-phone js → {"tag":"settings:phone","lang":"en","ctrls":66,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Jarvis Remote","Use Jarvis from your phone. Jarvis ","st be linked again: open Jarvis on the phone and tap \"Li"],"latin":[]}
[Smoke] step  js → "no section about"
[Smoke] step qa-set-about js → {"tag":"settings:about","lang":"en","ctrls":46,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis"],"latin":[]}
[Smoke] step qa-drawer-chat js → {"tag":"drawer:chat","lang":"en","ctrls":46,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis"],"latin":[]}
[Smoke] step qa-drawer-system js → {"tag":"drawer:system","lang":"en","ctrls":45,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","JARVIS APP"],"latin":[]}
[Smoke] step qa-drawer-work js → {"tag":"drawer:work","lang":"en","ctrls":96,"unnamedN":16,"unnamed":["button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item"],"titleOnly":[],"selects":0,"off":[],"ellip":"6 chat titles (user content, removed)","jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","Nothing open. Ask Jarvis to add something."],"latin":[]}
[Smoke] step qa-drawer-console js → {"tag":"drawer:console","lang":"en","ctrls":50,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","are hidden. What you and Jarvis say is not shown; tool r"],"latin":[]}
[Smoke] step qa-launcher js → {"tag":"launcher","lang":"en","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["ate, add a panel, or ask Jarvis to draw something.","message or start voice — Jarvis connects when you need i","Message to Jarvis","are hidden. What you and Jarvis say is not shown; tool r"],"latin":[]}
```

## Run 2: main-process lines (step lines removed)


```

[LocalOnly] Local-only mode off
[Main] network service: in the main process; audio service: in the main process; GPU: separate
[Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)
[Main] key store: async, 4 file(s), encryption on
[Bootstrap] Jarvis data directories ready.
[DesktopManager] Registering desktop control handlers...
[DesktopManager] ✅ Desktop screenshot handler registered
[Safety] rule table mode: log (safety-rules.json: missing)
[EmergencyStop] Ctrl+Alt+Esc could not be registered: another app may be using it, or this desktop does not allow global shortcuts. The emergency stop shortcut is off; the Stop buttons and Esc on the screen HUD still stop everything.
[KeyStore] a key file changed outside the app; read with the old sync call
(electron) 'safeStorage.decryptString' is deprecated and will be removed. Please use 'safeStorage.decryptStringAsync' instead.
[Main] Static server on http://127.0.0.1:48346
[Main] Renderer dom-ready: http://127.0.0.1:48346/next/index.html
[Main] Renderer loaded: http://127.0.0.1:48346/next/index.html
[Smoke] localStorage seed: already
[Awareness] Held (smoke run; AXE_SMOKE_AWARENESS=1 starts it): not started in this run.
[Renderer] (index.html:0) ResizeObserver loop completed with undelivered notifications.
[Main] First paint — background work may start.
[Workspaces] database at version 1 (from 0)
[Voice Runtime] pyvenv.cfg home → C:\ai-agent\NEMESIS-qa\python-runtime\python
[VoiceBeta] engine starting (.pyc in the data folder): C:\ai-agent\NEMESIS-qa\voice-runtime\venv\Scripts\python.exe
[VoiceBeta] engine ready — port 63591, pipecat 1.18.0
[VoiceBeta] world brief started — route gemini, memory folder found
[Phone] page for phones on this Wi-Fi: https://[LAN address]:47899
[VoiceBeta] world brief stopped — 0 memories, 0 searches, 10 s
[WorldFeed] world query failed: GDELT rate limit (429)
[Smoke] voice-beta: {"ok":true,"state":"ready","error":null,"running":true,"identityGate":{"enabled":false,"mode":"log","confirmed":true,"failing":false,"attempts":1}}
[Smoke] memory: {"ok":true,"enabled":true,"ready":true,"paused":false,"stats":{"turns":112,"sessions":42,"memories":8,"candidates":0,"pinned":0,"episodes":1,"openIntentions":1,"characterEvents":0,"firstTurnAt":1797241722895,"lastTurnAt":1797666150376
[Smoke] file-memory: {"ok":true,"enabled":true,"dir":"C:\\Users\\[user]\\AppData\\Roaming\\jarvis-smoke\\Memory\\[user]@local","migrated":true,"notes":0,"bytes":0}
[Smoke] visual-memory: {"ok":true,"photos":0,"face":{"known":false}}
[Smoke] awareness: {"ok":true,"running":false,"focusWatcher":false}
[Smoke] facelock: {"supported":true,"enabled":false,"locked":false,"templateCount":0,"enrolledAt":0,"attemptsLeft":5,"maxAttempts":5,"lockoutMs":0,"threshold":0.5,"pinLength":6}
[Smoke] ptt: {"mode":"ptt","status":{"state":"ready","error":null}}
[Smoke] gesture: {"phase":"off","prefs":{"reach":"medium","naturalScroll":true},"error":"","delegate":""}
[Smoke] computer: {"available":true,"configured":false,"state":"idle","agentState":"idle","agentReady":false,"loadingFor":0,"error":null,"busy":false,"task":null,"screen":null,"python":"C:\\ai-agent\\NEMESIS-qa\\computer-runtime\\venv\\Scripts\\pytho
[Smoke] renderer url: http://127.0.0.1:48346/next/index.html | voice-beta: {"ok":true,"state":"ready","error":null,"running":true,"identityGate":{"enabled":false,"mode":"log","confirmed":true,"failing":false,"attempts":1}}
[Smoke] screenshot C:\Users\[user]\AppData\Roaming\jarvis-smoke\logs\smoke.png { width: 1280, height: 820 }
[Shutdown] Started
```

## Run 3: Bangla walk with the name set to Nova, audit lines

User content (news headlines, notes, memory facts, chat titles, the account e-mail) was removed from the `latin` lists; `latinUserContentRemoved` counts what was removed.


```
[Smoke] step qabn-home js → {"tag":"home","lang":"bn","ctrls":34,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":[]}
[Smoke] step qabn-page-visual js → {"tag":"page:visual","lang":"bn","ctrls":50,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-page-world js → {"tag":"page:world","lang":"bn","ctrls":67,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"],"latinUserContentRemoved":8}
[Smoke] step qabn-page-notes js → {"tag":"page:notes","lang":"bn","ctrls":53,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"],"latinUserContentRemoved":3}
[Smoke] step qabn-page-todos js → {"tag":"page:todos","lang":"bn","ctrls":59,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-page-routines js → {"tag":"page:routines","lang":"bn","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-page-memory js → {"tag":"page:memory","lang":"bn","ctrls":77,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"],"latinUserContentRemoved":7}
[Smoke] step qabn-page-skills js → {"tag":"page:skills","lang":"bn","ctrls":176,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["asurable improvements to Jarvis workflows and behavior."],"latin":["Visual Hub","** Review accounts, roles, and access grants for least privilege.","** Organize useful long-term knowledge, preferences, projects, and decisions.","A skill for advanced-self-awareness assistance.","** Coordinate specialized agents or skills for multi-part tasks.","** Plan and implement integrations with external APIs.","** Operate supported desktop applications through their UI.","** Surface and test assumptions embedded in plans and analysis.","** Review automations for reliability, safety, and maintainability.","** Design server-side logic, APIs, and data handling.","** Plan and verify backups and recovery procedures.","** Create coherent brand identity systems and usage guidance."]}
[Smoke] step qabn-page-character js → {"tag":"page:character","lang":"bn","ctrls":61,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-page-status js → {"tag":"page:status","lang":"bn","ctrls":55,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step  js → "no button self"
[Smoke] step qabn-page-self js → {"tag":"page:self","lang":"bn","ctrls":55,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step  js → {"tag":"settings:keys","lang":"bn","ctrls":96,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Gemini, Claude, OpenRouter"],"jarvis":[],"latin":["Visual Hub","Gemini, Claude, OpenRouter","Face Lock","Nova Remote","Anthropic (Claude)"]}
[Smoke] step qabn-set-brain js → {"tag":"settings:brain","lang":"bn","ctrls":89,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["চ করে। ছবিগুলো Documents\\Jarvis\\Images ফোল্ডারে এআই-তৈরি"],"latin":["Visual Hub","Face Lock","Nova Remote","Gemini model","Gemini 3.5 Flash Lite · Recommended for free keys","Lite mode"]}
[Smoke] step qabn-set-memory js → {"tag":"settings:memory","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["র একদম ওপরে AGENTS.md বা JARVIS.md থাকলে প্রতিটি চ্যাটের"],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-voice js → {"tag":"settings:voice","lang":"bn","ctrls":88,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote","Gemini · gemini-3.5-flash-lite","Ctrl + Space"],"latinUserContentRemoved":1}
[Smoke] step qabn-set-gesture js → {"tag":"settings:gesture","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-safety js → {"tag":"settings:safety","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-facelock js → {"tag":"settings:facelock","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-people js → {"tag":"settings:people","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-notify js → {"tag":"settings:notify","lang":"bn","ctrls":77,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-startup js → {"tag":"settings:startup","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-interface js → {"tag":"settings:interface","lang":"bn","ctrls":74,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":["Jarvis-এ ফেরত"," নাম বলবে। কারখানার নাম: Jarvis। ওয়েক ওয়ার্ড \"Hey Jarv"],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-devices js → {"tag":"settings:devices","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-teach js → {"tag":"settings:teach","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:একবার কাজটা দেখান, স্কিল হিসেবে রাখুন"],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-profile js → {"tag":"settings:profile","lang":"bn","ctrls":74,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-account js → {"tag":"settings:account","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"],"latinUserContentRemoved":1}
[Smoke] step qabn-set-billing js → {"tag":"settings:billing","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-mail js → {"tag":"settings:mail","lang":"bn","ctrls":81,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:জিমেইল, আউটলুক, আপনার ক্যালেন্ডার"],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-home js → {"tag":"settings:home","lang":"bn","ctrls":85,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:আপনার নেটওয়ার্কের হোম অ্যাসিস্ট্যান্ট"],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-map js → {"tag":"settings:map","lang":"bn","ctrls":76,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":2,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-connectors js → {"tag":"settings:connectors","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:আপনার যোগ করা MCP সার্ভার"],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote"]}
[Smoke] step qabn-set-phone js → {"tag":"settings:phone","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote","Android phone · Chrome · added 10 Dec 2026"]}
[Smoke] step qabn-set-about js → {"tag":"settings:about","lang":"bn","ctrls":74,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":["span.nx-settings-tab-note:ভার্সন, ডায়াগনস্টিকস, মতামত"],"jarvis":[],"latin":["Visual Hub","Face Lock","Nova Remote","Nova 1.0.0"]}
[Smoke] step qabn-drawer-chat js → {"tag":"drawer:chat","lang":"bn","ctrls":46,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-drawer-system js → {"tag":"drawer:system","lang":"bn","ctrls":45,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub","10.0 GB free","Gemini · gemini-3.5-flash-lite"],"latinUserContentRemoved":1}
[Smoke] step qabn-drawer-work js → {"tag":"drawer:work","lang":"bn","ctrls":96,"unnamedN":16,"unnamed":["button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item"],"titleOnly":[],"selects":0,"off":[],"ellip":"6 chat titles (user content, removed)","jarvis":[],"latin":["Visual Hub"],"latinUserContentRemoved":11}
[Smoke] step qabn-drawer-console js → {"tag":"drawer:console","lang":"bn","ctrls":50,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
[Smoke] step qabn-launcher js → {"tag":"launcher","lang":"bn","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":[],"selects":0,"off":[],"ellip":[],"jarvis":[],"latin":["Visual Hub"]}
```

## Run 4: Bangla walk at 1000x680, audit lines

The `clipped` lists here hold only visually-hidden labels (screen-reader text, `nx-visually-hidden` / `nx-sr-only`) and the top-bar button words hidden on purpose at this width.


```
[Smoke] step qasm-home js → {"tag":"home","lang":"bn","ctrls":35,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["জার্ভিস অ্যাপ","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-visual js → {"tag":"page:visual","lang":"bn","ctrls":48,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-world js → {"tag":"page:world","lang":"bn","ctrls":65,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-notes js → {"tag":"page:notes","lang":"bn","ctrls":51,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-todos js → {"tag":"page:todos","lang":"bn","ctrls":57,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","নেই। ওপরে যোগ করুন, অথবা Jarvis-কে বলুন।"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-routines js → {"tag":"page:routines","lang":"bn","ctrls":49,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","এই পিসিতে Jarvis চালু থাকলে যে কাজগুলো সম","র সীমা আছে। পিসি বন্ধ বা Jarvis বন্ধ থাকলে কিছু চলে না। "],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-memory js → {"tag":"page:memory","lang":"bn","ctrls":75,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","থামানো থাকলে Jarvis কিছু সেভও করে না, মনেও ক","এই মাসে খরচ: $0.0020। Jarvis তোমার নিজের key দিয়ে মে"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-skills js → {"tag":"page:skills","lang":"bn","ctrls":174,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","asurable improvements to Jarvis workflows and behavior.","র তালিকার কোনো নাম) দিন। Jarvis শুধু তার SKILL.md নামায়"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-character js → {"tag":"page:character","lang":"bn","ctrls":59,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","চালু আছে Jarvis","Jarvis"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-page-status js → {"tag":"page:status","lang":"bn","ctrls":53,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"," মুখের উত্তর মাপা হয়নি। Jarvis-এর সাথে কথা বলে আবার দেখ"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step  js → "no button self"
[Smoke] step qasm-page-self js → {"tag":"page:self","lang":"bn","ctrls":53,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"," মুখের উত্তর মাপা হয়নি। Jarvis-এর সাথে কথা বলে আবার দেখ"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step  js → {"tag":"settings:keys","lang":"bn","ctrls":94,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:Gemini, Claude, OpenRouter"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","্ট করে রাখা। সেভ করা key Jarvis আর কখনো দেখায় না — বড়জ"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-brain js → {"tag":"settings:brain","lang":"bn","ctrls":87,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","উত্তর দেওয়ার আগে জার্ভিস কতক্ষণ ভাববে","ছে নেওয়া মডেলটি আর নেই, Jarvis নিজের তালিকা থেকে একই প্"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-memory js → {"tag":"settings:memory","lang":"bn","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","n ফাইলের যেকোনো ফোল্ডার, Jarvis সেটিকে নিজের মেমরির পাশা"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-voice js → {"tag":"settings:voice","lang":"bn","ctrls":86,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","Jarvis আপনাকে কীভাবে শোনে আর কে"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-gesture js → {"tag":"settings:gesture","lang":"bn","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","িজে থেকে চালু হয় না, আর জার্ভিস লক হলে বা পিসি ঘুমালে বন"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-safety js → {"tag":"settings:safety","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","কাজের আগে Jarvis কতটা জিজ্ঞেস করে, আর কী "],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-facelock js → {"tag":"settings:facelock","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","স্লিপ হলে, আর আপনি চাইলে Jarvis লক হয়ে যায়। খোলে আপনার"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-people js → {"tag":"settings:people","lang":"bn","ctrls":70,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","কে কে Jarvis ব্যবহার করে","Jarvis Remote"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-notify js → {"tag":"settings:notify","lang":"bn","ctrls":75,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","Jarvis কখন আপনাকে বিরক্ত করতে প"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-startup js → {"tag":"settings:startup","lang":"bn","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","Windows-এ সাইন ইন করলেই Jarvis তৈরি থাকবে কি না।"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-interface js → {"tag":"settings:interface","lang":"bn","ctrls":71,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","এই পিসিতে Jarvis দেখতে কেমন।"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-devices js → {"tag":"settings:devices","lang":"bn","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote"," ছোট একটি বোর্ডের সেন্সর Jarvis পড়তে পারে, যেমন তাপমাত্"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-teach js → {"tag":"settings:teach","lang":"bn","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:একবার কাজটা দেখান, স্কিল হিসেবে রাখুন"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","Jarvis দেখার সময় একবার কাজটা ক"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-profile js → {"tag":"settings:profile","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","জার্ভিস আপনাকে যেভাবে চেনে। এই প"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-account js → {"tag":"settings:account","lang":"bn","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-billing js → {"tag":"settings:billing","lang":"bn","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","আপনার লাইসেন্স, আর Jarvis-এর এই কপির জন্য টাকা দেও"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-mail js → {"tag":"settings:mail","lang":"bn","ctrls":79,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:জিমেইল, আউটলুক, আপনার ক্যালেন্ডার"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","্ট যুক্ত করুন: আপনি বললে জার্ভিস আপনার ক্যালেন্ডার ও মেইল"]
[Smoke] step qasm-set-home js → {"tag":"settings:home","lang":"bn","ctrls":83,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:আপনার নেটওয়ার্কের হোম অ্যাসিস্ট্যান্ট"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","্ট যুক্ত করুন: আপনি বললে জার্ভিস নিচে অনুমতি দেওয়�
[Smoke] step qasm-set-map js → {"tag":"settings:map","lang":"bn","ctrls":74,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":2,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","কা রুট সোজা লাইন হয় এবং Jarvis জানিয়ে দেয় যে রুট বের "],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-connectors js → {"tag":"settings:connectors","lang":"bn","ctrls":69,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:আপনার যোগ করা MCP সার্ভার"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","সার্ভার। তারপর আপনি বললে Jarvis এর টুলগুলো ব্যবহার করতে "],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-phone js → {"tag":"settings:phone","lang":"bn","ctrls":68,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","ফোন থেকে জার্ভিস ব্যবহার করুন। জার্ভিস এই"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-set-about js → {"tag":"settings:about","lang":"bn","ctrls":72,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-settings-tab-note:ভার্সন, ডায়াগনস্টিকস, মতামত"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না","Jarvis Remote","জার্ভিসের এই কপি।"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-drawer-chat js → {"tag":"drawer:chat","lang":"bn","ctrls":44,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-drawer-system js → {"tag":"drawer:system","lang":"bn","ctrls":43,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","Jarvis অ্যাপ"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-drawer-work js → {"tag":"drawer:work","lang":"bn","ctrls":94,"unnamedN":25,"unnamed":["button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item","button.nx-rail-item"],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":["span.nx-rail-item-title:[chat title removed]","span.nx-rail-item-title:[chat title removed]","span.nx-rail-item-title:[chat title removed]","span.nx-rail-item-title:[chat title removed]","span.nx-rail-item-title:[chat title removed]","span.nx-rail-item-title:[chat title removed]"],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলু�
[Smoke] step qasm-drawer-console js → {"tag":"drawer:console","lang":"bn","ctrls":48,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
[Smoke] step qasm-launcher js → {"tag":"launcher","lang":"bn","ctrls":49,"unnamedN":0,"unnamed":[],"titleOnly":"[8-9 top-bar page buttons: name from title only]","selects":0,"off":[],"ellip":[],"jarvis":["ান, প্যানেল যোগ করুন, বা Jarvis-কে কিছু আঁকতে বলুন।","স চালু করুন — দরকার হলেই Jarvis যুক্ত হবে।","Jarvis-কে মেসেজ","নাম লুকানো থাকে। আপনি আর জার্ভিস কী বলেন তা দেখানো হয় না"],"latin":"(left out of this extract; see the Bangla run)"}
```

## Run 5: focused repeat of Settings > Phone


```
[Smoke] step  js → "armed"
[Smoke] step  js → "world"
[Smoke] step  js → "settings"
[Phone] page for phones on this Wi-Fi: https://[LAN address]:47899
[Smoke] step  js → "phone"
[Smoke] step  js → "{\"t\":11036,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":14027,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":17040,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":20034,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":23040,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":26040,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":29027,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":32038,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":35031,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":38040,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":41037,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
[Smoke] step  js → "{\"t\":44043,\"open\":true,\"sec\":\"phone\",\"log\":[[\"settings\",true,7075,\"nx-btn nx-btn-ghost\"]]}"
```

Result: Settings stayed open on the Phone section for 33 s. The self-closing seen once in run 2 did not
happen again. In run 5 the voice engine was already warm from earlier runs and no World brief started.

## Static scans (renderer source)

### i18n tests

```
$ npx vitest run --config src/renderer/vite.config.mts src/renderer/i18n
 Test Files  4 passed (4)
      Tests  18 passed (18)
```

`i18n.test.ts` checks: every English key has a non-empty Bangla string, no extra Bangla keys, the same
`{placeholders}`, and Bangla strings of four or more words are in Bengali script.

### Main tables: Bangla strings that are the same Latin text as English

Regex read of `src/renderer/i18n/{en,en-screens,en-geo,en-browser,bn,bn-screens,bn-geo,bn-browser}.ts`:
3893 keys in each language, 31 Bangla values identical to English and Latin-only:

```
app.name = "Jarvis"
chat.jarvis = "Jarvis"
visual.hub = "Visual Hub"
voice.opt.base = "Base"
voice.opt.small = "Small"
cmd.cpu = "CPU"
cmd.gpu = "GPU"
settings.nav.phone = "Jarvis Remote"
blocked.placeholder = "shutdown"
phone.title = "Jarvis Remote"
pick.datePh = "YYYY-MM-DD"
explore.s.visual.t = "Visual Hub"
explore.s.remote.t = "Jarvis Remote"
brain.model.label = "{name} model"
ptt.key.ctrlSpace = "Ctrl + Space"
ptt.key.insert = "Insert"
routines.urlPh = "https://example.com/product"
shome.urlPlaceholder = "http://192.168.1.20:8123"
chrome.addPlaceholder = "example.com"
meet.brain.cloud = "Jarvis Cloud"
rmx.lite.title = "Lite mode"
rmx.custom.placeholder = "qwen3:8b"
settings.nav.keysNote = "Gemini, Claude, OpenRouter"
settings.nav.facelock = "Face Lock"
onb.langEn = "English"
onb.charJarvis = "Jarvis"
lock.pinLabel = "PIN"
facelock.title = "Face Lock"
facelock.loading = "Face Lock"
browser.placeholder = "example.com"
geo.set.key = "API key"
```

Most are names (Jarvis, Face Lock, Jarvis Remote, Lite mode), keys or examples (YYYY-MM-DD, example.com).
Real gaps: `brain.model.label` "{name} model", `voice.opt.base` / `voice.opt.small`, `visual.hub` (if
"Visual Hub" is not meant to stay a name).

### Feature-local string tables

40 files outside `src/renderer/i18n/` hold their own English and Bangla tables (for example
`features/routines/strings.ts`, `features/people/strings.ts`, `features/settings/localOnlyStrings.ts`).
Every one types its Bangla table as `Record<Key, string>` (or re-exports one), so a missing Bangla key is a
type error. Placeholder check by regex (single-line values only), with a one-off script kept outside the repository:

```
$ node ph.js <the 40 files>
checked pairs 2279 problems 0
```

Of these files only `services/appControl.ts` says "Jarvis" without `withName`, and only in comments.

### Native `<select>`

```
$ rg "<select\b" src/renderer
features/geomap/GeoMapPanel.tsx:351   <select value={state.style ...
features/geomap/GeoMapPanel.tsx:377   <select value={roadMode} ...
features/geomap/MapProviderSection.tsx:127   <select id="nx-geo-provider" ...
features/geomap/MapProviderSection.tsx:168   <select id="nx-geo-router" ...
(+ 3 in test files)
```

Run 2 and run 3: `settings:map` reports `"selects":2`; every other view reports 0. The map panel's two are
in the Visual Hub map panel, which needs a map provider (none is set up in the smoke profile).

### Hard-coded "Jarvis" shown on screen

```
$ grep -rn "Jarvis|JARVIS|জার্ভিস" (TSX/TS, not tests, not string tables, not comments)
features/onboarding/Onboarding.tsx:184     <span className="nx-onb-word">JARVIS</span>
features/signin/SignInScreen.tsx:117       <span className="nx-onb-word">JARVIS</span>
services/problemWatch.ts:66                'Jarvis could not do what was asked (a step failed)' / 'Jarvis said it could not do what was asked'
services/problemWatch.ts:69                `reply of ${lastReply.by || 'Jarvis'}`
features/lane/LaneSettings.tsx:20          withName('Jarvis Cloud')          (goes through withName: fine)
features/settings/AboutSection.tsx:35      withName('Jarvis') + version     (fine; run 3 shows "Nova 1.0.0")
features/settings/InterfaceSection.tsx:52  { factory: 'Jarvis' }            (the factory name on purpose)
services/tools/*.ts                        tool texts for the model, not shown as UI
```

Run 3 (name Nova): the only "Jarvis" left on the walked screens were the folder name
`Documents\Jarvis\Images`, the file name `JARVIS.md`, and the Interface section's factory-name hint and
"back to Jarvis" button (all on purpose, `i18n/name.ts:36`). The setup and sign-in screens were not on
the walk (skipped by the smoke flags).

### Corner bracket marks

```
$ rg "[「」『』【】〔〕⌜⌝⌞⌟┌┐└┘╭╮╰╯⌈⌉⌊⌋]" src/renderer   -> only a test that forbids them, and a box-drawing line in a comment
$ rg -i "corner|bracket" src/renderer/styles src/renderer/features/**/*.css -> scrollbar corners, rounded corners,
  the "corner" placement of the floating card, and the note "no corner marks anywhere" (polish-design-home.css:351)
```

### Keyboard focus

53 `:focus-visible` rules. Each of the 13 `outline: none` rules was read: 9 are containers that take focus
only to keep Escape working (`.nx-settings:focus`, `.nx-dlg:focus`, `.nx-explore:focus`, ...) or text
fields with their own focus border (`area.css:105` then `:focus` at 108; the composer has
`.nx-omni:focus-within` at `app.css:829`); `polish-design-settings.css:343` and `select.css:32` replace the
outline with a ring. No keyboard-only walk was done by hand in this phase.

### Dates that ignore the Bangla setting

```
features/problems/ProblemsView.tsx:16-17   toLocaleTimeString([] ...), toLocaleDateString([] ...)
features/settings/DevicesGroup.tsx:28      toLocaleString(undefined, ...)
features/teach/TeachSection.tsx:44         toLocaleString()
features/websafety/LogCheckLine.tsx:9      toLocaleString()
features/workspaces/panels/TasksPanel.tsx:37 toLocaleTimeString([] ...)
```

The app's own `dateFormat()` (`i18n/index.ts:72`) uses `bn-BD` in Bangla.
