# PLAN: clean version 1

Branch `v1-clean`, cut from `production-readiness-r4` at `3f20243a` on 2 Jan 2027.
Nothing has been changed yet. Work starts after the owner's go-ahead.

Owner decisions already given: the six in the brief, with one change made on 2 Jan 2027:
**the cockpit stays.** Nothing of the cockpit is removed.

## 1. Where the code disagrees with the brief

| Brief says | Code says (on this branch) | Effect on the plan |
|---|---|---|
| Remove the cockpit | Owner reversed this on 2 Jan | Item 1a is dropped. The cockpit already has a switch in Settings > Interface (`CockpitGroup.tsx`), so it meets the "visible switch" rule. Its type check and build stay in every verify run |
| Audited on `main`, 30 Dec | `main` is now `2dd28c14`, 17 commits ahead of this branch's base: cockpit work (Files, Media, Clipboard, home orb), COSMIC voice, a microphone time-out, security updates | This branch lacks that work. See item 0 |
| About 29 Node tests cancelled on Node 22 | `main` commit `cfe4e20b` fixes five test files that ended as "cancelled" on Node 22 | After item 0, count again on Node 22 before choosing in item 4 |
| `outbound_guard` is False | `True` since round 3 (`config.py` line 247) | Item 2 only confirms it |
| Safety rule table defaults to `log` | Correct (`electron/services/safety/index.js`, `state.mode`). Four observers are "log-only in every mode" by design | Item 2 changes the default only; the four log-only observers are listed for the owner, not changed |
| `RELEASE_KEYS` is empty | Correct | Left alone. Settings will say updates are not available yet |
| `mirrorRoot` never passed | Correct (`memory/service.js` reads it; `main.js` never gives it) | Item 3 |
| Procedures have no switch | Correct. They read `procedures-settings.json` or `JARVIS_PROCEDURES` | Item 3 |
| `main.js` about 3,000 lines, `safety.py` about 2,950 | 3,038 and 3,033 | Item 5 |
| One 3.1 MB bundle | Main chunk 3.09 MB; the map is already its own 1.04 MB chunk | Item 6 looks for other heavy panels |
| About 50 env switches | 84 distinct `JARVIS_*` / `AXE_*` names | Item 7 |
| 151 doc files | 176 tracked `.md` files | Item 8 |
| Unused: `demo-review.ts`, `demo-system.ts` | Both are cockpit files | Checked in item 1c: removed only if nothing imports them |
| Remove Arduino code | `hardware/` holds 2 sketch files, but the app also has a whole Boards feature: `electron/services/boards`, `boards-handlers.js`, `boards.py`, `BoardsSection.tsx`, and rules for boards in the safety table, emergency stop, roles and taint | Open question A |
| Remove Android | `android/` (45 files) is the app. The phone link (`phone/` web page, `phone-server.js`, `phone-push.js`, Settings > Phone) is separate and stays | Only `android/` and its tests and docs go |

## 2. Open questions for the owner

**A. Boards (Arduino).** Proposed: remove the whole Boards feature, not only `hardware/`: the service, IPC channels, preload entries, engine tool, Settings section, strings, tests and docs. The board lines in the safety table, emergency stop, roles and taint guard only boards, so they go with the feature; each one is listed before removal and I stop if any guards something else. The other choice is to keep the feature and delete only `hardware/`.

**B. Round reports.** Item 8 cuts `docs/` to five files. `docs/production/*` (rounds 1 to 4) holds the security evidence. Proposed: fold the open findings into SECURITY and KNOWN_LIMITATIONS, then remove the reports from the tree; git history keeps them.

**C. Merging `main` in (item 0).** Proposed, since the cockpit stays. It is a local merge into `v1-clean` only; `main` itself is not touched.

## 3. Items, one commit each, in this order

| # | Item | What I will do | Files | Proof |
|---|---|---|---|---|
| 0 | Bring in `main` | Ordinary merge of `main` (`2dd28c14`) into `v1-clean`. Four known conflicts, resolved by keeping both sides' logic. No force, no rebase | `electron/services/cockpit-ui.js`, `src/renderer/i18n/en.ts`, `bn.ts`, `src/renderer/services/voiceSession.ts` | Full verify list; counts compared with round 4 (Node 4755, vitest 2503, voice 6379, computer 315, IPC 455) |
| 1b | Remove macOS | `electron/platform/adapters/macos`, `.github/workflows/macos.yml`, `tools/build-mac.js`, `dist:mac`, the mac block in `electron-builder.yml`, mac tests, `docs/MACOS_SUPPORT.md`; `darwin` branches in 10 more `electron` files and 3 Python files where they are mac-only. `posix` code Linux uses stays | as listed | `git grep -i "darwin\|macos"` shown; verify list |
| 1b | Remove Arch | `packaging/arch`, `dist:arch`, the `pacman` block, the Arch CI job, its docs. Ubuntu and Pop!_OS packaging stays | as listed | `git grep -i "pacman\|PKGBUILD\|arch linux"` shown |
| 1b | Remove Android | `android/`, its tests and docs. The phone link stays | `android/` | `git grep -i android` shows only the phone page's device names, each explained |
| 1b | Remove Arduino | Per question A | per A | `git grep -i "arduino\|boards"` shown |
| 1c | Unused files | Build the import graph for `electron`, `src/renderer`, `src/cockpit`, `jarvis_voice`, `jarvis-computer`; remove source files nothing reaches | from the graph | The list before and after |
| 2 | Safety defaults on | Rule table default `enforce`. Fix every flow and test that passed only in `log`; each test change explained first. Confirm `outbound_guard` | `electron/services/safety/index.js`, callers, `tests/node/safety-*` | New tests for the enforcing default; verify list |
| 3a | Memory mirror | `main.js` passes `mirrorRoot`; Settings switch, default on | `main.js`, `memory/service.js`, a settings section, `en.ts`, `bn.ts` | Tests; the switch seen in the app on a test profile |
| 3b | Learned procedures | Settings switch, default off, writing `procedures-settings.json` | `procedures.py`, settings section, strings | Tests; the switch seen in the app |
| 3c | People | All People UI hidden unless the speaker model file is present | `src/renderer/features/people`, settings, identity service | Tests for both cases |
| 4 | Node floor | Count cancelled tests on Node 22 after item 0. If none: keep "Node 22" and add it to CI. If some remain: Node 24 as minimum in `package.json` `engines` and README | `package.json`, `README.md`, `ci.yml` | Node suite on the stated minimum |
| 5 | Split two files | `main.js` and `safety.py` into modules. No behaviour change, own commits, no test edited | `electron/main/*`, `jarvis_voice/safety/*` | Same test counts before and after |
| 6 | Code-split | Lazy-load heavy panels other than the map | `src/renderer`, vite config | Chunk sizes before and after; vitest |
| 7 | Env switches | Delete the ones nothing needs; list the rest in one doc. No prefix rename | code-wide | The name list before and after |
| 8 | Docs | README, ARCHITECTURE, SECURITY, TESTING, KNOWN_LIMITATIONS, all matching the code; `HAND_TEST.md` | `docs/`, doc tests in `tests/node` | Doc tests, each change explained |

## 4. Verify after every item

On Node 24, one suite at a time (this PC has lost power under load):

```
pnpm install --frozen-lockfile
pnpm ui:build
node tools/check-ipc.js
node node_modules/typescript/bin/tsc -p src/renderer/tsconfig.json
node node_modules/typescript/bin/tsc -p src/cockpit/tsconfig.json
node tools/run-node-tests.js
pnpm ui:test
node tools/run-py-tests.js voice
node tools/run-py-tests.js computer
```

`node tools/setup-runtimes.js voice computer` is not rerun: the runtimes already exist here.

**Cannot run on this PC:** `CI=true xvfb-run -a node tools/ci-smoke.js` (no Linux here). It will be reported as not run. It runs on GitHub only if the owner allows a push of `v1-clean`.

**Never claimed:** a real voice conversation, microphone, camera, phone, wake word, a clean install. These go to `HAND_TEST.md`.

## 5. Not done without asking

The updater's release key and code signing; product or prefix renames; sign-in rules; anything under `supabase/`; `electron/cloud.json`; any push, PR or remote-branch deletion.

## 6. Rules kept

One item per commit. A removal takes code, IPC channels, preload entries, tests, strings, build config and docs together, then a grep shows nothing is left. No removal weakens a security check: a guard that other code relies on stops the work. No test is weakened, skipped or deleted to pass. Refactors are separate from behaviour changes. Two failed attempts at a fix: stop and show the error.
