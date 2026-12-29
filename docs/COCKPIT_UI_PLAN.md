# Cockpit as the second interface

Owner's decision, 28 Dec 2026: Jarvis has two interfaces, the present one (unchanged) and the cockpit. The user picks one, and everything Jarvis can do is reachable from either. Work starts when the owner says so; the cockpit itself is finished first.

## Shape

- The cockpit is a window of Jarvis itself: a transparent layer over the screen, not a separate program to install or start.
- Conversation, voice state, tasks, notices, approvals and PC readings are drawn by the cockpit (over the existing Cockpit link).
- Full pages (Notes, To-dos, Memory, Skills, Mail, Workspaces, Settings and so on) are not rewritten. They open in Jarvis's own window, without its home screen, in the cockpit's glass look and colour, placed between the cockpit's cards.
- The present interface stays complete. A choice in Settings switches between the two; Jarvis falls back to the present one when the graphics card cannot draw the cockpit or in safe mode.

## Rules

- The present interface is the default; the cockpit can be chosen once step 5 passes.
- Every security gate stays where it is: the lock screen, sign-in, approvals, People rules, outside-content checks. The cockpit shows nothing while Jarvis is locked or signed out.
- No names or patterns from other products. The assistant's name comes from `named()` / `withName()`. English and Bangla strings.
- One cockpit at a time: two of them share the graphics card and drop frames.

## Steps

| # | Work | Done when |
|---|---|---|
| 1 | Bundle the cockpit's build; Jarvis opens it as its own window behind a switch | It starts and stops with Jarvis; lock and sign-out hide it |
| 2 | Pages from the cockpit: dock, search and voice ("open notes") open each page in the glass window | Every page and Settings section opens and closes from the cockpit |
| 3 | One look: the pages take the cockpit's glass, type and accent colour | Colour change in one place changes both |
| 4 | Coverage: a list of every feature with the way to reach it from the cockpit, checked by a test | No feature without a way in |
| 5 | Full test run, smoothness measurement, real run in the test profile | All pass; no dropped frames caused by the pages |

## State, 29 Dec 2026

Step 1 is done: `src/cockpit` holds the cockpit's source (brought in by `node tools/import-cockpit.js <its folder>`, never edited here), `pnpm ui:build` builds it into `dist/cockpit`, and `electron/services/cockpit-ui.js` opens it when Settings, Interface, Interface style says so. Off by default. Checked in a real run in the test profile on Windows; not yet run on Linux or macOS, nor from a packaged build.

Files, media, clipboard, open windows, programs and the power work from the cockpit. Each is off until the owner allows it, and each act needs the owner's own press: a script has none, and one made by Jarvis's own screen hands does not count (`takeHumanPress` in `electron/services/approval-gesture.js`, the rule of an Approve).

Step 2 is done for Notes, To-dos, Routines, Memory, Skills, Character, World, Status and Settings: the main window itself stands in the place the cockpit keeps free (`electron/services/cockpit-pages.js`) and goes back to its own place and size afterwards. The Visual Hub stands there too, and a page takes the cockpit's colour while it is in it. Chat answers in both lanes, takes files and pictures, and shows Jarvis's past chats to read. Not tried yet: speaking by microphone, Linux and macOS, and a packaged build.

Step 3 is done: the cockpit shows this app's own home screen (`src/renderer/features/cockpit/useCockpitHome.ts` reads it, the link passes it on). Its colour, faces, language, state and lane, figures, privacy flags and open to-dos are the same ones, and a to-do or lane changed in the cockpit is changed here. Another colour can still be chosen in the cockpit alone.
