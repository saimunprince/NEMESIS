# Production Readiness

Release gates from the master brief (phase 19), with the evidence for each one as of 2 December 2026. Anything not proven is marked BLOCKED or NOT_VERIFIED.

| Gate | Status | Evidence |
|---|---|---|
| Unit tests green | VERIFIED | Node 314/314, Python 389/389 (1 skipped), computer sidecar 52/52, IPC contract 288/288 |
| `pnpm dist` builds | VERIFIED | `release/Jarvis-Setup-1.0.0.exe` (491 MB) built locally; `publish: null`, nothing uploaded |
| Packaged app starts | VERIFIED | `release/win-unpacked/Jarvis.exe` smoke run: engine ready, memory open on the new schema, status panel and usage answer, screenshot taken |
| Installer on a clean machine | NOT_VERIFIED | not run on a second PC or a fresh Windows user |
| Code signing | BLOCKED | no certificate; Windows SmartScreen will warn on install |
| Electron supported version + fuses (E-09/E-28) | VERIFIED | Electron 45.6.0 (supported). better-sqlite3 13.2.0 (N-API prebuilt, no compiler needed). Fuses on the packed exe: RunAsNode, NODE_OPTIONS and --inspect off, app only from asar, cookie encryption on (checked with `getCurrentFuseWire`; `ELECTRON_RUN_AS_NODE=1` no longer gives a Node shell). Dev and packaged smoke runs clean; a real Ollama turn completed. Open: `safeStorage` sync calls are deprecated (still work in 45); embedded ASAR integrity is off |
| Memory migration + backup | VERIFIED (dev profile) | schema v2 migration ran on the smoke profile; a backup file is written before migrating; refusal of a newer file tested |
| Permission / security tests | VERIFIED | navigation bypass blocked, IPC from foreign frames refused, CSP blocks eval and remote script, traversal 403, command deny list (186 cases), brain shell policy (93 bypass cases); blocked navigation appears in the security log |
| Task recovery | TESTED | interrupted tasks are re-queued; irreversible steps become "needs verify" instead of re-running. A real SDK task after a crash is NOT_VERIFIED |
| Model fallback | TESTED + partly VERIFIED | fake 429/unreachable servers switch brains (tests); real work turns on the owner's Ollama recorded in the usage log |
| No secrets in logs | TESTED | one redactor for app logs and the security log; engine token and provider keys scrubbed from tool shells (checked against the real CLI) |
| Phone features | NOT_VERIFIED | device list/revoke and the phone task card need a signed-in phone; migration applied and page redeployed; not yet tried on a phone |
| Hardware (mic, camera, Face Lock, gestures) | NOT_VERIFIED by these changes | not touched beyond permission checks; needs device testing |

## Before a public release

1. Owner approval to commit, then a clean-machine install test.
2. A code-signing certificate.
3. Move key-store to the async `safeStorage` API before Electron removes the sync one; a voice session on a real microphone on Electron 45.
4. Test device revoke and the task card on a phone (SQL applied and page redeployed on 2 Dec 2026).
5. Rebuild the installer so the runtime includes pypdf (added after the last build).
