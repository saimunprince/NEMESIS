# Marketplace and Release Checklist

Final QA, phase 11. Written 22 Dec 2026 on branch `final-qa` (from `main` at `123d69d`). Companion documents: [INSTALLATION_COMPATIBILITY_REPORT.md](INSTALLATION_COMPATIBILITY_REPORT.md), [LICENSE_AND_DISTRIBUTION_AUDIT.md](LICENSE_AND_DISTRIBUTION_AUDIT.md), [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). Evidence: [TEST_EVIDENCE/install-license-release-2026-12-22.md](TEST_EVIDENCE/install-license-release-2026-12-22.md).

**Today the answer is: not ready to sell or list anywhere.** This matches the final verdict, **NOT READY**, in [FINAL_QA_REPORT.md](FINAL_QA_REPORT.md). The project is private by the owner's decision (19 Dec 2026), and nothing in this checklist was released, signed or uploaded. This list says what must happen first, who does it, and how it will be checked.

Each line has a state: **DONE** (with evidence), **OPEN** (work to do), **BLOCKED** (needs the owner, a lawyer, money or a device) or **N/A**.

## 1. Legal (must come first)

| # | Item | State | Who | How it is checked |
|---|---|---|---|---|
| L1 | Replace or get written permission for the reference vendor's code and media (P-2), and decide what to do with the pushed git history (P-3) | BLOCKED | Owner and lawyer | The provenance tool finds no reference-derived file in what ships |
| L2 | Trademark view on "Jarvis" before any sale or store listing | BLOCKED | Owner with a trademark lawyer | The lawyer's view filed in `docs/DECISIONS.md` |
| L3 | Rulings on `claude.exe`, espeak-ng (GPL), the Lessac voice, the GigaSpeech model, codec patents, the Bengali voice's share-alike, DuckDuckGo and the Google speech key | BLOCKED | Lawyer | One line per item in `docs/DECISIONS.md` |
| L4 | Choose the product's licence and write the EULA (end-user licence) | DRAFTED (23 Dec 2026), lawyer review open | Owner and lawyer | `docs/legal/EULA.md`, shown as the Windows installer's licence page (`electron-builder.yml` `nsis.license: build/eula.txt`, written by `tools/build-legal.js`; `tests/node/legal-docs.test.js`). Company name, address, contact and governing law are `[placeholders]` |
| L5 | Licence texts, notices and source offers inside the installer (LIC-03), including freefall's MIT text | OPEN (engineering) | Developer | A `licenses/` folder in a built installer, listed |
| L6 | Logo origin (F-4) and orb source (F-8) | BLOCKED | Owner | A written note of where each came from |

## 2. Privacy and data

| # | Item | State | Who | Notes |
|---|---|---|---|---|
| D1 | Privacy policy | DRAFTED (23 Dec 2026): `docs/legal/PRIVACY_POLICY.md`, public page `site/legal/privacy.html`, bundled as `resources/legal` and opened from Settings > About and Account. Placeholders left: company, address, contact, retention periods, data location. Hosting the page online and a lawyer's review are open | Owner, then a lawyer | Must cover: Google sign-in and the Supabase account, synced notes and to-dos, phone push, payment screenshots (manual payment), the machine ID sent for device slots, what goes to the model provider the user picks, local files and memory, logs. `docs/DATA_FLOW.md` is the engineering source for it. |
| D2 | Terms of service | DRAFTED (23 Dec 2026): `docs/legal/TERMS_OF_USE.md`, `site/legal/terms.html`. Prices, refunds, law and court are placeholders | Owner, lawyer | |
| D3 | Publish the Google sign-in app (it is in Testing mode, so only listed test users can sign in) | BLOCKED | Owner (Google Cloud console) | Needs D1 and a home page. Without it no customer can pass the sign-in screen (INS-02). |
| D4 | Delete-my-account and delete-my-data path, inside the app and on the server | PARTLY DONE (23 Dec 2026) | Developer, owner | Local: Settings > Account > Delete all my data (typed word, then a native confirm; signs out, removes the reminder tasks and start-at-login, restarts and erases the profile, Memory/Faces, `Documents\Jarvis Data` and the harness reminders at the next start; `electron/services/data-wipe.js`, `tests/node/data-wipe.test.js`). Still open: deleting the online account and its rows (notes, tasks, feedback, events, licence devices) needs a server-side function; until then the policy says to write to the contact address. |
| D5 | Data-processing terms with Supabase, Cloudflare and Metered (TURN) | BLOCKED | Owner | |
| D6 | A real contact address for web push (`mailto:support@jarvis.local` today) | OPEN | Owner gives the address, developer puts it in | `electron/services/phone-push.js` line 25 |

## 3. Build, signing and updates

| # | Item | State | Who | Notes |
|---|---|---|---|---|
| B1 | Build the installer from a clean checkout of the release commit | PARTLY DONE | Developer | Built from 4d64a21 on 22 Dec 2026 (897 MB, unsigned, package check passes); rebuild from the final release commit (INS-01). Build with no Python venv active (INS-06). |
| B2 | `pnpm package:check` on the built folder | OPEN | Developer | Implemented, never run on a current build |
| B3 | Install, start, upgrade over the old version, uninstall, on a second PC or a fresh Windows user | BLOCKED | Owner (second PC) and developer | Never done (CA-03, CA-15) |
| B4 | Windows code-signing certificate | BLOCKED | Owner buys it (OV, EV, or Azure Trusted Signing) | Without it SmartScreen warns "unknown publisher". The certificate and its password must never enter the repository; electron-builder reads them from environment variables on the build PC. |
| B5 | macOS: Apple Developer account, Developer ID certificate, notarisation | BLOCKED | Owner | macOS has never been built or run; icon too small (PKG-05) |
| B6 | Auto-update | BLOCKED (owner decision) | Owner decides; developer builds | Shelved today (`publish: null`). The signature gate exists (`update-signature.js`, tests PASS) but `RELEASE_KEYS` is empty, so every update is refused. If updates are wanted: make an Ed25519 key on the release PC (the private half never enters the repository), paste the public half into `RELEASE_KEYS`, pick a host, and wire an update check through the gate. The unused `electron-updater` dependency was removed in the cleanup of 22 Dec 2026 (INS-08). |
| B7 | Version number and changelog for customers | OPEN | Developer | `package.json` is `1.0.0`; `docs/CHANGELOG.md` is an engineering log |
| B8 | Release build has no development switches | DONE for the switches checked | | `electron/main.js` lines 81-84: `AXE_PROFILE`, `NODE_ENV`, `AXE_SMOKE` ignored when packaged; Linux record confirms the packaged build ignores `AXE_SMOKE` (`LINUX_SUPPORT.md` section 10) |
| B9 | Electron fuses and asar integrity | DONE (config); last seen on a built exe on 2 Dec | | `electron-builder.yml` `electronFuses`; `docs/history/PRODUCTION_READINESS.md` |
| B10 | All test suites green on the release commit | DONE on branch `final-qa` (22 Dec), to repeat on the release commit | Developer | FINAL_QA_REPORT section 2: Node 2933/2948 (2 known GNOME failures), vitest 2125/2125, voice 4727 run (2 known Linux failures), computer 698 OK, tsc 0, check-ipc 433/433/0/0, scripted eval all as expected |
| B11 | Uninstall removes the scheduled reminder tasks and the Run value (INS-03) | OPEN | Developer | An NSIS `customUnInstall` step in `build/installer.nsh` |
| B12 | Computer runtime installed from the hashed lock file (INS-07), and the bundled Python checked to be a real interpreter (INS-06) | OPEN | Developer | `tools/setup-runtimes.js`, `prepare-dist` |

## 3a. Safety decisions before a release

| # | Item | State | Who | Notes |
|---|---|---|---|---|
| S1 | Upload question (SA-04) under Full trust, the default: always ask, or only after outside content? (QA-INV-02 / HS-05) | BLOCKED (owner decision) | Owner | High. Today a clean turn sends with no question. Write the decision in `docs/DECISIONS.md` |
| S2 | Which screens People guards from a guest (QA-SEC-06, HS-06) | BLOCKED (owner decision) | Owner | People is off by default |
| S3 | Hand tests of the final-QA fixes: push-to-talk key, wake word under Local-only, DevTools in the ask box, meeting gesture | OPEN | Owner at the PC | FINAL_QA_REPORT section 7 |

## 4. Store and marketplace targets

| Target | State | What it would need |
|---|---|---|
| Direct download from a web site (Windows installer) | Closest to ready | All of sections 1-3, a download page, a checksum next to the file |
| Microsoft Store | N/A today | No MSIX/AppX target is configured; would need one, a Partner Center account and the Store's own policy review (including the name) |
| Mac App Store | N/A | Not configured; the app's screen control and Python runtimes are unlikely to fit its sandbox rules |
| Linux: `.deb` / `.tar.gz` download | OPEN | Install the `.deb` for real once (only simulated, 16 Dec) |
| Linux: Snap, Flatpak, AUR | N/A | Not configured; Arch package never built |
| Chrome Web Store (the Chrome extension) | N/A today | Today the customer loads the extension by hand in developer mode. A store listing needs a developer account, a privacy statement for the extension, and L2 (name) |
| Google Play (phone companion) | N/A | No UI yet; not shipped |

## 5. Customer documents, onboarding and support

| # | Item | State | Notes |
|---|---|---|---|
| C1 | Install guide for customers (Windows; Linux packages and dependencies) | OPEN | `README.md` is for developers (`pnpm install`, `engines:setup`) |
| C2 | Getting started: sign in, add a model key or Ollama, first voice chat, permissions (microphone, camera, screen control) | OPEN | The app has an onboarding flow, a tour and a "what's new" page (`src/renderer/features/onboarding`, `tour`, `whatsnew`). The tour's narration is reference-derived (F-5) and needs replacing before release; the onboarding's unused reference media (F-6) was removed in the cleanup of 22 Dec 2026. |
| C3 | How to remove the app and its data | OPEN | Must list what stays (INS report section 6) |
| C4 | Known limitations page for customers | OPEN | Start from [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md), in plain customer language |
| C5 | Support channel and response promise | BLOCKED | Owner. The app has a Feedback button (`src/renderer/features/feedback`); where feedback lands and who answers is not written down. `docs/history/OPEN_QUESTIONS.md` item 1 notes the support contact was once shelved. |
| C6 | Payment and licence process (manual bKash / Nagad / Rocket / Upay with a screenshot the owner approves) | BLOCKED | Owner. The process works on the owner's Supabase (`billing.js`); refund policy, receipts and the review turnaround must be written for customers. Payment and licence check were not tested for this QA. |
| C7 | Price page and what a licence covers (devices per licence) | BLOCKED | Owner |

## 6. What only the owner can do (by hand)

1. Decide whether the project stays private. Everything else waits on this.
2. Check whether the GitHub repository is public today; if so, decide about making it private and about the history (L1).
3. Hire a lawyer for L1 to L4 and D1, D2; hire or ask a trademark lawyer for L2.
4. Say where the logo picture and the orb design came from (L6).
5. Buy a Windows code-signing certificate (B4); for macOS, an Apple Developer account (B5).
6. Publish the Google sign-in app after the privacy policy and home page exist (D3).
7. Give a real support address and decide the support channel (C5, D6).
8. Decide on auto-update (B6), and if yes, make the release key on the release PC and keep the private half offline.
9. Provide a second PC (or a fresh Windows user) for the install, upgrade and uninstall test (B3), and sit at it for the hand checks.
10. Decide what to do with the unused reference media and fonts that ship today (F-1, F-2, F-6, F-7).
11. Decide the price, the licence terms and the refund policy (C6, C7).
12. Settle the safety decisions in section 3a (S1, S2) and the other owner decisions listed in FINAL_QA_REPORT section 6.

## 7. Gate before the first public file

All of these must be true, each with its evidence filed under `docs/qa/TEST_EVIDENCE/`:

- [ ] L1 to L4 decided and filed
- [ ] Licence step in the build, and the built installer's `licenses/` folder listed (L5)
- [ ] Privacy policy and terms online; Google sign-in app published (D1 to D3)
- [ ] Installer built from a clean checkout, signed, `package:check` clean (B1, B2, B4)
- [ ] Install, upgrade and uninstall on a second PC recorded (B3)
- [ ] A voice session on a real microphone recorded on the packaged build (still open since 2 Dec)
- [ ] Customer install guide, getting started, data removal and known limitations published (C1 to C4)
- [ ] Support channel live (C5)
- [ ] Safety decisions S1 and S2 filed, and the hand tests in S3 recorded
- [ ] All suites green on the release commit, with only known failures (B10)
