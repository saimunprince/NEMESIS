# Open Questions

Things that could not be settled from the code or the documents. Each entry says what is unclear, why it matters, and who can settle it. Remove an entry when it is answered, and put the answer in the document it belongs to.

Started 8 December 2026 (commit `fc48a45`) during the documentation reconcile. Test counts and overall state are in `docs/MASTER_IMPLEMENTATION_STATUS.md`, section "Current state".

## Product and scope

1. **Accounts and payment: built or shelved?** `docs/PARITY.md` (1 Dec 2026) lists the account, licence check, manual payment and support contact as DONE, and the code has `electron/services/cloud-account.js` and `billing.js`. `docs/MASTER_IMPLEMENTATION_STATUS.md` (standing constraint 5) says payment, the community channel, auto-update, the support contact and Jarvis Cloud are shelved. The README product rules say "No billing, subscription, plans or payment anywhere". Which one describes the product the owner wants today? Owner to decide; then PARITY.md, the README rules and constraint 5 should say the same thing.
2. **README first paragraph.** It said "there are no accounts, plans or hosted services". That was changed on 8 Dec 2026 to say sign-in is optional, because the code has account sign-in and the phone page is hosted. Owner to confirm the new wording.
3. **Is `docs/PARITY.md` still a live checklist?** It is dated 1 Dec 2026 and was not marked historical because it may still guide the own-server work. Its states were not re-checked against the code for this update.

## Not verified

4. **CI result.** `.github/workflows/ci.yml` exists, but whether the last run on GitHub passed was not checked (no GitHub tool on this PC). `main` was 2 commits ahead of `origin/main` on 8 Dec 2026.
5. **Installer.** `release/Jarvis-Setup-1.0.0.exe` on disk is dated 3 Dec 2026 (893 MB). `docs/PRODUCTION_READINESS.md` describes the 2 Dec build (491 MB) and its smoke run. Was the 3 Dec build smoke-tested? No installer has been built from the code after 3 Dec.
6. **Electron binary after `pnpm install`.** `docs/PLAN.md` describes a manual extract step for Electron 34.5.8. The app is on Electron 45.6.0 now. Is the manual step still needed on Windows? Needs a fresh `pnpm install` to find out.
7. **Python engine suite and the real Ollama server.** The suite was run with `JARVIS_OLLAMA_URL=http://127.0.0.1:9` so no test reaches a real machine. Which test calls the configured server when the variable is not set, and should it be changed to never do so? `pnpm test:py` and CI do not set the variable.
8. **Smoke run after the 7-8 Dec changes.** The testing rules ask for one smoke boot after every batch. No smoke run was made for this update (the app was not started), and the documents do not record one for the commits of 7-8 Dec.
9. **Memory migration on the real file.** v3 to v4 on the owner's own memory file is still NOT_VERIFIED.
10. **`route()` caller.** The round 2 notes say `route()` "has no caller yet"; round 3 says background tasks pick their brain with it. Not re-checked in the code for this update.

## Still waiting for a person or a device

These are known and repeated here only so they are in one list: a voice session on a real microphone (cloud and offline), the owner's own Bangla recordings for the voice benchmark, the screen-control benchmark's `calc_moved` scenario and 3-run pass, phone device revoke and the task card on a real phone, Face Lock and gestures, a clean-machine install, a code-signing certificate, and the licence decision (Milestone A in the status document).
