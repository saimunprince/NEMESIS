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

### Update, 29 December 2026 (branch cockpit-link)

Changed in the workflows and checked on the Windows dev PC only; **no run on GitHub has been seen
with these changes**, so each line is "written and parsed", not "green".

- Item 2, closed: the audit step blocks. `pnpm audit --prod` and the full `pnpm audit` gave no
  finding at any level on 29 Dec; `node tools/audit-shipped.js --level high` exits 0.
- Item 3, closed: every `uses:` is a full commit SHA with its release in a comment, all on Node 24
  (checkout v7.0.1, setup-node v7.2.0, upload-artifact v7.0.2, setup-uv v10.4.2, gitleaks-action
  v3.0.0, pnpm/action-setup v6.1.1). SHAs were read from each action's tags, and `action.yml` at
  that SHA was read for the runtime and the inputs used.
- Item 5, closed as written: job `installer` on windows-latest runs `pnpm dist --publish never`
  (unsigned) and `node tools/check-package.js release/win-unpacked`; only the installer's name,
  size and SHA-256 are uploaded. Whether a clean runner finishes it inside 60 minutes is unknown.
- Item 7, closed: pushes to `cockpit-link` and `production-readiness-*` and `workflow_dispatch`
  start CI.
- New: `pnpm run cockpit:check` in the node, arch and macOS jobs; `tools/check-package.js` fails a
  package without the interface, the cockpit page, its PC side or its preload.
- Still open: items 1 (if any of the three failures remains on the runners), 4 and 6.

## 6. What was run

- `pnpm install --frozen-lockfile --lockfile-only --ignore-scripts`: no change.
- `node tools/py-lock.js --check`, `node tools/sbom.js --check`: fail before, pass after.
- `node --test "tests/node/*.test.js"`: 4264 pass, 2 fail, 25 skipped.
- `node tools/check-ipc.js`: pass.
- Voice Python suite with the dev PC runtime: 5906, 1 failure (flaky, see above).
- GitHub API (public, unauthenticated): run list, job list, annotations. Job logs need auth and were
  not read.

### Update, 30 December 2026 (round 3, branch `production-readiness-r3`)

**CI is green, seen on GitHub: run 52690990314 on commit `56e2df8b`, all eight jobs passed** (Windows
unit tests and audit, Windows Python tests, Ubuntu, Arch container, Linux package build, Windows
installer build, Linux smoke run, secret scan). Read through the public Actions API. The macOS
workflow is started by hand only and was not run. Later commits of this round are reports and the
UI lane; the run for the last commit is named in FINAL_PRODUCTION_READINESS_REPORT.md.

Before this round every run since 29 December had failed (twelve in a row on `cockpit-link` and
`main`, checked through the API). The job logs need a sign-in, so each failure was reproduced on the
dev PC in a fresh clone on another drive with Node 24, or made to name itself (see the last row).

| Failing job and step | Cause | Fix | Proof |
|---|---|---|---|
| Windows and Arch, "Unit tests" (intermittent; Ubuntu usually passed) | The jobs install with `--ignore-scripts`, so the Electron binary is absent. Each test file that loads a module with `require('electron')` then made Electron download itself: 26 downloads at once into one folder, and whichever lost the race failed its file | `ELECTRON_OVERRIDE_DIST_PATH` on the unit-test steps (ci.yml and macos.yml): the require answers a path and nothing is fetched. No unit test starts Electron | Fresh clone, same install: before 4626 tests, 2 fail (`chrome-control-handlers`, `cockpit-linux`), 26 downloads; after 4650 tests, 4625 pass, 0 fail, 25 skipped, 0 downloads |
| Windows installer, "Install" | `better-sqlite3` was on the build list, so pnpm ran the implicit `node-gyp rebuild` for its `binding.gyp`: a compile that needs Visual Studio. The package ships N-API prebuilds and that is what loads | Off the build list in `pnpm-workspace.yaml` and `package.json` | Fresh clone: `pnpm install --frozen-lockfile` exit 1 before, exit 0 after, native check ok for all three modules. On GitHub the job now builds the installer and passes the package check |
| Windows, "Unit tests" (second cause) | The runner's temp folder is `C:\Users\RUNNER~1\…` (an 8.3 short name). One test compared it with the long name | The test uses the folder's real name | Reproduced with a short-name temp folder here: 1 fail before, 0 after |
| Windows, "Voice engine tests" | A real defect, not a test problem: a wildcard pattern under a short folder name passed the data-folder guard (R3-CI-2 in the security audit) | `safety.py` | New test failed first on the dev PC |
| Arch, "Voice engine tests" | A real defect: an ended, uncollected process was read as alive by the wake listener (R3-CI-3). Nothing collects orphans in the container | `wake_word_bg.py` | New test; the Arch job passes |
| (how the last three were found) | Logs need a sign-in; annotations do not | `tools/run-node-tests.js` and `tools/run-py-tests.js` print each failing test with the end of its error as a `::error` annotation when run on GitHub. `tests/node/ci-config.test.js` checks the runner | The next run named the tests |

Running the whole Node suite with a short-name temp folder also found R3-CI-1 (download-and-run
allowed when the path has a space), a High security defect that no runner had shown because the
runner's user name has no space.

Still open: item 4 (the Arch job is unpinned by design; the voice runtime installs exact pins
without `--require-hashes`), item 6 (macOS workflow never run: it needs the owner to start it), and
signing (no certificate; the installer job builds unsigned and publishes nothing).

What was run here for this update: `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm
install --frozen-lockfile` in a fresh clone under Node 24.21; `node --test "tests/node/*.test.js"`
there (numbers above); `node tools/setup-runtimes.js voice computer` and `node tools/run-py-tests.js
voice` there (6069 tests, OK, 79 skipped, before the lanes were merged); the Node and voice suites
again with `TEMP` set to a short-name folder.

### Update, 2 January 2027 (round 4, branch `production-readiness-r4`)

The workflow file was not changed in round 4. Four runs, each read through the public API after it had finished:

| Run | Commit | Jobs | What it found |
|---|---|---|---|
| 52726567884 | `47687c7e` | 5 of 8 | Ubuntu and Arch: a real Linux-only defect (an empty proxy variable hid a set one) and a test that assumed Windows. Windows Node job: an older real defect in the face store's cache |
| 52728331883 | `05818ad0` | 8 of 8 | — |
| 53250903771 | `58a49f39` | 7 of 8 | Dependency audit: five High advisories for `ws`, published after 30 December |
| 53251893591 | `884dd333` | **8 of 8** | — |

The last run is on the round's last code commit. No run is claimed for the reports-only commit that follows it. The pipeline did what it is for three times in this round: two defects that do not show on the development PC, and a set of new advisories, were caught before any merge. Unchanged and still open: the macOS workflow has never been run; no job installs the built installer; nothing is signed.
