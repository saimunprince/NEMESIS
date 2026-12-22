# Ideas from Jiwa: plan

Status: written 20 Dec 2026. Ideas list only; **the owner has not said go** for any item. Each item,
when built, sits behind its own switch, off by default, until the owner has tried it.

## 1. Source and licence

[Jiwa](https://github.com/AryaBandhu/jiwa) (v0.9.2) is a desktop voice assistant for Windows and
macOS. The user says "Hey Jiwa" and controls the PC in Hindi, English or Hinglish: browser, pointer,
windows, screenshots, Gmail. It is an Electron app using Gemini Live, OpenRouter or OpenAI.

Jiwa is licensed **MIT**. Copying code would be allowed with its copyright notice kept, but we
take the same line as with Roamies (`ROAMIES_IDEAS_PLAN.md`):

- **Ideas only.** No code, art, wording or file layout. Each item is designed from Jarvis's own code
  and documented OS APIs.
- Only the README, `docs/guide.md`, `ANALYTICS.md` and `releases/v0.9.2.md` were read (20 Dec 2026).
  Its source was not opened.
- When an item is built, `docs/SOURCE_PROVENANCE.md` gets a row: "idea seen in Jiwa (README and
  guide only), no code or assets taken".

## 2. What Jarvis already has

| Jiwa feature | Jarvis today |
| --- | --- |
| Wake word, voice session | wake word engine, voice engine |
| Ask before acting ("Approvals") | approvals in `web-agent.js`, `voice-beta-manager.js`, `main.js` |
| "Act only on what you ask, not on what the screen says" | untrusted-content rules in `main.js`, `chrome-control.js`, the engine's taint gate (`jarvis_voice/taint.py`) |
| Screenshots, hotkeys, Gmail | `screen-shots.js`, push-to-talk, mail and calendar service |
| Stop the running task | cancel paths in `web-agent.js`, `wayland-robot.js` |

Checked by a quick code search on 20 Dec 2026, not by hand.

## 3. Ideas to take

Jarvis runs on Windows and Linux, so every item is built for both: Windows through UI Automation
and Win32, Linux through AT-SPI, X11 and the desktop portal. Where Wayland blocks something (input
to native Wayland windows, window placement), the item says so to the user instead of failing quietly.

| # | Idea | What it would do in Jarvis | Priority |
| --- | --- | --- | --- |
| J1 | **Pick by position** | When several controls share a name, the user narrows it by place: "dan dikerta", "baam dikerta", "uporerta", "nicherta", or "second one". Works in Banglish, Bengali and English. Built on the accessibility tree positions Jarvis already reads. | P1 |
| J2 | **Short follow-up on the last target** | Within about 15 seconds of pointing at or naming a control, "ebar ispe click koro" / "click it" / "type here" acts on that same control without naming it again. | P1 |
| J3 | **Offline fast path** | A small fixed list of commands answered with no model call and no key: scroll, new tab, reload, volume, mute, pause media, show desktop, minimise, close window, screenshot. Matched locally before the brain is called; anything unmatched goes to the brain as today. Faster, free, works with no internet. | P1 |
| J4 | **Arrange windows by voice** | "Duita window pasapasi rakho", "eta baame sorao", "sob minimise koro", "restore koro". Windows: snap APIs; Linux X11: window manager hints; Linux Wayland: limited, say so. | P2 |
| J5 | **Re-check before click** | Right before a click, check again that the pointer, the active window and the target control are still the ones chosen. If anything moved, stop and ask instead of clicking. | P1 |
| J6 | **Memory with an expiry** | Session memory of recent requests kept for 30 minutes; an optional saved history, encrypted, that deletes itself after 7 days. Separate from Jarvis's long-term memory, which stays as it is. | P2 |
| J7 | **Queue follow-ups during a task** | While a task runs, a new spoken request is queued, not dropped, and runs after it. Esc or "thamo" cancels the remaining steps and the queue. | P2 |
| J8 | **Desktop context switch** | One switch, off by default: when on, open window titles and the last few Jarvis actions (last 30 minutes) go with the request to the model, for better answers to "eta ki?" style questions. | P3 |

## 4. Not taking

- **Hands-free acting without confirmation by default.** Jiwa's README warns it can click Send,
  uploads or purchases by mistake. Jarvis keeps confirmation for risky actions.
- **Google Analytics** (Jiwa has it opt-in). Jarvis sends no usage analytics.
- **Unsigned / non-notarized builds** as a release practice.

## 5. Suggested order

1. J3 offline fast path, J5 re-check before click (small, safe, visible win).
2. J1 pick by position, then J2 follow-up (together they make pointer control feel natural).
3. J7 queue, J4 window arrange.
4. J6, J8 after the owner decides on memory and privacy defaults.

Each item needs: unit tests, a hand test on Windows and on Linux (X11 and Wayland noted
separately), a row in `history/IMPLEMENTATION_STATUS.md`, and a provenance row.
