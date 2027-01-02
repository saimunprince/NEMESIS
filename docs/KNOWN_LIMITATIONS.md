# Known limitations

What version 1 does not do, what has not been verified, and what is switched off. Security findings that are still open are in `docs/SECURITY.md`; the checklist for the things only a person at a real PC can verify is `HAND_TEST.md`.

## Scope of version 1

- **Systems:** Windows (x64) and Ubuntu-based Linux (x64). macOS, Arch Linux packaging, the Android app, Arduino boards ("Boards") and sensor routines were removed and are not supported.
- **Phone:** the phone link is the web page in `phone/`. There is no phone app.
- **Updates:** not available. There is no release key, every update is refused, and Settings, About says so. A new version arrives as a new installer, by hand.
- **Node:** Node 24 or newer is required to build and test. Older versions are not supported.

## Not verified

None of the following has been verified on real hardware or by a real person for this branch. Automated tests replace each of them with a fake.

| Area | State |
|---|---|
| A real voice conversation (English, Bangla) with a microphone and speakers | not verified |
| Wake word, push-to-talk | not verified |
| Camera features, Face Lock with a real face | not verified |
| Phone link with a real phone (pair, chat, call, to-do) | not verified |
| Reminders that fire while the app is closed | not verified |
| Sign-in, payment and the licence flow with a real account | not verified |
| Installing, upgrading and uninstalling on a clean PC | not done on any system |
| Linux on real hardware | the code as it is now has not been run on a Linux PC; earlier versions were run on Ubuntu 26.04 (GNOME, Wayland) and Pop!_OS in December 2026. Today's Linux evidence is the CI jobs (tests, unpacked build, one smoke start under a virtual display) |
| Windows 10 | never run; Windows 11 is the only system the app was developed on |
| Code signing | none: every build is unsigned and no certificate exists |
| Legal clearance | none: the product name, the licences of bundled models and the provenance of the code have not been reviewed by a lawyer |
| Security review by an outside party | none |

Ten security checks were run once in the running app from the source tree with a local model (before the version 1 changes): five passed, one passed within limits, one partly, and three could not be run without a signed-in account or a cloud key. Six defects they found were fixed with tests only and not looked at again in the running app.

## Off by default

| Feature | Where to turn it on | Why it is off |
|---|---|---|
| The cockpit (a second interface, `src/cockpit`) | Settings, Interface | a second way to drive the same app; the main interface is the supported one |
| People (who is at the PC, by face and voice) | Settings, People. The section is hidden unless the speaker model file is present or People is already on | its speaker model does not ship, and its hand tests have not been done |
| "Remember ways that worked" (learned procedures) | Settings, Brain | it changes what the brain is told from past runs; not tried enough to be on for everyone |
| Local-only mode | Settings, Safety | it switches off sign-in, sync, web search, mail and cloud speech |
| "Ask before irreversible actions" and the Ask approvals mode | Settings, Safety | the owner's choice: Full trust is the default, with the hard rules, the taint gate and the send question still active |

On by default and worth knowing: the safety rule table is enforced (it acts on phone requests; elsewhere it records), the outbound-data guard asks before secrets or files leave the PC, and the memory backup mirror keeps a second copy of the newest memory backups under `Documents\Jarvis Data\memory-backups` (switch on the Memory page).

### Reached only through the environment

Four behaviours have no switch in Settings and can be changed only with an environment variable (details in `docs/ENVIRONMENT.md`, "Reached only through the environment"): `JARVIS_MEETING_REQUIRE_GESTURE`, `JARVIS_HUB_ORIGIN`, `JARVIS_LOCAL_BACKGROUND` and `JARVIS_VOICE_PTT_CLIP`. Two of them (`JARVIS_MEETING_REQUIRE_GESTURE`, `JARVIS_HUB_ORIGIN`) are safer settings that stay off until they are tried by hand.

## Does not ship

- **The speaker model** People uses to tell voices apart is not in the package or in git. Without it People's Settings section stays hidden.
- **No AI model is built in.** The app runs on the user's own API keys or the user's own local Ollama server.
- **Offline speech packs** are fetched separately (`tools/fetch-offline-models.js`). Their licence state is open: the English offline voice was trained on research-only data and may not be sold, and no licence file sits beside the models. See `docs/LICENSING_AND_ATTRIBUTION.md`.
- **The Chrome extension** in `extensions/` is loaded by hand.

The provenance and licensing evidence (`docs/SOURCE_PROVENANCE.md`, `docs/LICENSING_AND_ATTRIBUTION.md`, `docs/cleanroom/`, `docs/THIRD_PARTY_NOTICES.md`, `docs/sbom/`, `docs/legal/`) is kept as it was, for the owner's later decision. It was not rewritten for version 1 and may describe earlier states of the tree.

## Known gaps in what ships

- **The cockpit's own Settings page lists a People section** whose buttons only say that the main interface is needed.
- **People's per-person memory stores have no backup mirror.** The mirror covers the main memory database only.
- **The start-up script of the main interface is about 1,865 kB in English** (a 241 kB start file and a 1,624 kB app file). The Bangla strings are a file of their own (about 437 kB) that loads only in a Bangla interface, which therefore still loads about 2,300 kB. Each feature's own smaller string tables still hold both languages. Settings loads when it is first opened; the 3D library of the orb is a file of its own (about 570 kB) that loads at start.
- **Stop cannot cancel everything.** An app action already running in main, the provider's side of an answer in progress and detached children of a shell command continue; Stop says so.
- **In Full trust a shutdown or restart the user asks for runs with no question.**
- **Uninstalling keeps the user's data.** Windows: the profile under `%APPDATA%\jarvis` and `Documents\Jarvis Data` stay. Linux: nothing in the home folder is removed; the README lists the commands. "Delete all my data" in Settings removes the data from inside the app.
- **Linux:** screen control works on Wayland through the desktop portal only (not on X11 or wlroots desktops); Face Lock and People need a keyring; the `.tar.gz` installs no system packages; the living wallpaper is GNOME only.
- **Chats:** `chats.json` keeps the newest 500 chats.

### Carried over, not re-checked for this file

These were recorded in earlier audits and were not looked at again on this branch:

- The sign-in flow needs a Google account and an internet connection.
- Opening Settings, Jarvis Remote starts the phone page server.
- The map's routing draws a straight line when the map provider has no route.
- The memory database's upgrade from an older format was never run on a real, long-used file.
- At rest the app used 375 to 570 MB of memory and 2.4 to 6.8 % CPU with the orb moving (measured in December 2026, not measured since).
- The name "Jarvis" has not been checked by a trademark lawyer.

## Where the rest is

- Open security findings, with ids and severity: `docs/SECURITY.md`
- What the tests cover and how to run them: `docs/TESTING.md`
- Every environment switch: `docs/ENVIRONMENT.md`
- What to check by hand on a real Windows 11 PC: `HAND_TEST.md`
