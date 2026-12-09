# Decisions

Newest first.

## 0004 — Pivot from clean-room to direct port (2026-12-01)

After M0 (a clean-room Electron/Vite/Pipecat foundation, commit `279dbc7`), the owner chose to **port the reference app's readable code directly** for speed and fidelity. The clean-room policy in 0001 is therefore **withdrawn** for this repository.

Recorded risk, raised before the decision and acknowledged by the owner: the ported JavaScript, Python, prompts, personas and media are the reference vendor's copyrighted work. Using them for study is one thing; shipping them in a product is a legal exposure that belongs to the project owner. P4 ("De-the reference app") reduces the *visible* overlap but does not change the provenance of the code.

Consequences:
- `electron/services`, `electron/main/ipc`, `electron/preload.js`, `resources/reference-voice`, `resources/reference-computer`, `resources/wake_word_bg.py`, `dist/` come from `../the reference tree` unchanged (the renderer JS is the de-obfuscated, line-identical copy so it stays editable).
- `electron/main.js` is written new: the reference shipped it only as V8 bytecode. Its contract is the preload allowlist plus docs/01.
- The reference's backend (login, licence, gateway, Supabase, payments, telemetry) is replaced by local BYOK stubs.
- Python venvs are rebuilt from the reference's pinned `requirements.txt`, not copied.

## 0003 — Single voice path *(superseded by 0004)*

The reference runs two voice stacks (renderer-side Gemini Live "Classic" and the Python Pipecat engine). The port keeps both, because the renderer bundle depends on both.

## 0002 — Stack *(partly superseded)*

Electron 34.x (the reference's major; the bundle was built against Chromium 132 APIs and `better-sqlite3 12.11.1` prebuilds exist for it). Plain CommonJS main process — no bytenode, no obfuscator. Python 3.11 venvs via `uv` (the reference pins 3.11 wheels). BYOK keys through the reference's own `key-store.js` (safeStorage envelope).

## 0001 — Clean-room policy *(withdrawn, see 0004)*

Kept for the record: the first scaffold copied nothing from the reference and implemented the same feature set from the docs. That code is in git history (`279dbc7`) if the policy is ever reinstated.

## 0005 — Two different "references", reconciled (2026-12-03)

The documents were read as contradicting each other; they describe two separate things.

- **0004 (above)** is about the commercial reference app whose code, compiled UI, prompts, personas and media were ported directly. `docs/SOURCE_PROVENANCE.md` measures it: at commit `e64eab8`, 387 of 604 tracked files are that vendor's work or derived from it. This is the release blocker.
- **`docs/EXTERNAL_REPOSITORY_AUDIT.md`** is about four GitHub repositories studied for ideas only; no code was taken from them.

Consequence, unchanged from 0004: no commercial or open-source release until the ported material is replaced or permission is obtained. The project licence is the owner's open decision (`docs/LICENSING_AND_ATTRIBUTION.md`).
