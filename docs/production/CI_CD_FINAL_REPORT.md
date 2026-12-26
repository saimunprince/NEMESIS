# CI/CD final report (production readiness, mission 10)

Date: 26 Dec 2026. Branch: `production-readiness-final` (base 7ea39b6). Scope: `.github/workflows/*`,
`package.json` scripts, `pnpm-lock.yaml`, the Python locks, `tools/*`. Nothing was published and no
release was made.

## Verdict

The CI design is broad and has no auto-publish path. **But CI on `main` has been red since 19 Dec
2026** (last green run: `edb84bb`, 19 Dec; every run on `main` since then failed or was cancelled,
including the latest, `371995b`, 26 Dec). The causes found are listed in section 3. Two config and
data defects were fixed on this branch; three test failures in product code remain open and need an
owner (they belong to the clean-room and Arduino work, not to CI config).

## 1. Workflows

| Workflow | Trigger | Jobs |
|---|---|---|
| `ci.yml` | every pull request; push to `main` | `node` (Windows), `python` (Windows), `linux` (Ubuntu), `arch` (archlinux container), `package` (Ubuntu, unpacked build), `smoke` (Ubuntu, Electron under Xvfb), `secrets` (gitleaks) |
| `macos.yml` | `workflow_dispatch` only (by hand) | `macos` (macos-14, Apple Silicon): unit, IPC, UI, wheel resolution, voice runtime and tests; computer runtime non-blocking |

Permissions are `contents: read` in both. Concurrency cancels superseded runs.

## 2. Checklist

| Check | Status | Where |
|---|---|---|
| Lockfile consistency (pnpm) | Pass. `pnpm install --frozen-lockfile --lockfile-only --ignore-scripts` on the Windows dev PC changed no content (only line endings; reverted). Every CI install uses `--frozen-lockfile`. | `ci.yml`, all install steps |
| Python locks match their inputs | **Was failing, fixed** (see 4.1). `node tools/py-lock.js --check` now passes. | `node` job |
| SBOMs match the locks | Pass after the fix (`node tools/sbom.js --check`). | `node` job |
| Windows coverage | `node`, `python` jobs on `windows-latest` | `ci.yml` |
| Ubuntu coverage | `linux`, `package`, `smoke`, `secrets` on `ubuntu-latest` | `ci.yml` |
| Arch coverage | `arch` job in `archlinux:latest`, tests as a non-root user | `ci.yml` |
| macOS coverage | Manual workflow only. **Never run** (0 runs on GitHub). | `macos.yml` |
| Secret scan | gitleaks on full history, every PR and push; `.gitleaks.toml` present. Green in recent runs. | `secrets` job |
| Dependency audit | Present (`tools/audit-shipped.js --level high`) but **non-blocking** (`continue-on-error: true`, "until the baseline is triaged"). | `node` job |
| Platform guard | Runs inside the unit suite (`tests/node/platform-guard.test.js`, allowlist may only shrink). | all unit-test steps |
| IPC check | `node tools/check-ipc.js` in node, linux, arch, macos. Local: 437 handled, 0 owed, 0 unreachable. | |
| Provenance check | `tests/node/provenance-overlap.test.js`. **Was silently skipped in CI** (shallow clone), fixed (see 4.2). | `node` job |
| Package content check | `tools/check-package.js` on a Linux unpacked build. No Windows package job. | `package` job |
| No auto-publish | Pass. No release workflow, no `electron-builder --publish`, `publish: null` in `electron-builder.yml`, no tokens with write scope. A release is a manual step on the build machine. | |

## 3. Why CI is red (read from the public GitHub API, no auth)

Run 51900878964 (`371995b`, 26 Dec), failed steps:

- `node`, `linux`, `arch`: **Unit tests**. Reproduced locally on this branch: 4291 tests, 2 fail:
  - `tests/node/boards-handlers.test.js:213` "main.js wiring: a pin write asks the user on the
    banner": expected `{ code: 'declined' }`, got `{ code: 'not_connected' }`.
  - `tests/node/cleanroom-vb-screen.test.js:112` "emergencyStop with an engine": the code now adds
    `attempts: 3` to the `engine_unreachable` answer; the clean-room spec test expects no `attempts`.
  Both are product-code versus test drift (Arduino A1-A6 and clean-room stage-1 specs). Not fixed
  here: which side is right is a product decision for the owner of that work.
- `python` (Windows): **Voice engine tests**. The job log needs auth, so the exact failure was not
  read. Locally (dev PC voice runtime, this branch's code): 5906 tests, 1 failure,
  `tests.test_turn_watch...test_no_give_up_while_a_tool_runs_or_a_question_is_on_screen`; it passed
  3 of 3 times when run alone, so it is timing-sensitive under load (flaky). Whether that is the CI
  failure is **not verified**.
- Hidden behind the unit-test failure: the Python lock check (step after unit tests) would also have
  failed on every job since 24 Dec (4.1).
- `package`, `smoke`, `secrets`: green.
- Every job warns that `actions/checkout@v4`, `actions/setup-node@v4`, `pnpm/action-setup@v4` and
  `astral-sh/setup-uv@v5` target Node 20 and are forced onto Node 24.

## 4. Fixes made on this branch

### 4.1 Voice lock out of date (CI blocker)

Commit 33fd2cd (24 Dec) rewrote the comments of `jarvis-voice/requirements.txt` without running
`node tools/py-lock.js`, so the lock's recorded "Inputs sha256" no longer matched and
`py-lock.js --check` failed. The pins are unchanged (checked: the non-comment lines before and after
33fd2cd are identical), so only the header hash was updated, with the tool's own `inputsSha()`, and
the matching `jarvis:source-sha256` and serial number in `docs/sbom/python-voice.cdx.json` were
recomputed with `tools/sbom.js`'s own `serialFor()` (old serial reproduced first). No package,
version or hash changed. Both checks pass.

### 4.2 Provenance check never ran in CI

`provenance-overlap.test.js` reads the reference commit `6e16a03` from git and skips itself when it
is not in the clone. `actions/checkout@v4` makes a depth-1 clone, so the PROV-01 check was skipped
in every CI run. The `node` job now checks out with `fetch-depth: 0`, and
`tests/node/ci-config.test.js` pins that (24 of 24 pass).

## 5. Open items (not fixed; need a decision or are larger than a small fix)

1. The three test failures in section 3 (two Node, one probably flaky Python). Until they are fixed
   CI stays red and gives no signal.
2. Dependency audit is non-blocking. Recommend making it blocking once the baseline is triaged.
3. Actions are pinned by major tag, not by commit SHA, and run on deprecated Node 20. Recommend
   moving to the current majors and pinning SHAs.
4. Reproducibility: `archlinux:latest` plus `pacman -Syu` is unpinned by design (it tests what an
   Arch user gets). Voice runtime installs `requirements.txt` exact pins with `--no-deps` but without
   `--require-hashes` (the computer runtime does use its hashed lock).
5. No CI job builds the Windows NSIS installer or runs `check-package.js` on a Windows build; the
   Windows installer is only built by hand.
6. macOS workflow has never been run.
7. CI runs only on PRs and pushes to `main`; work branches such as `production-readiness-final`
   have no runs until a PR is opened.

## 6. What was run

- `pnpm install --frozen-lockfile --lockfile-only --ignore-scripts`: no change.
- `node tools/py-lock.js --check`, `node tools/sbom.js --check`: fail before, pass after.
- `node --test "tests/node/*.test.js"`: 4264 pass, 2 fail, 25 skipped.
- `node tools/check-ipc.js`: pass.
- Voice Python suite with the dev PC runtime: 5906, 1 failure (flaky, see above).
- GitHub API (public, unauthenticated): run list, job list, annotations. Job logs need auth and were
  not read.
