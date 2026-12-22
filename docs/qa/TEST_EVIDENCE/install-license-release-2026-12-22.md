# Evidence: installation, licences and release (final QA phases 10-11)

Date: 22 Dec 2026. Worktree `C:/ai-agent/NEMESIS-qa`, branch `final-qa`, from `main` at `123d69d`.
Everything below is read-only. No installer was built, no packaged app was run, nothing under the
owner's real profile was opened. No key or key-store file was read. Throwaway scripts were kept in
the session scratchpad, outside the repository.

## E1. SBOMs match the lock files — PASS

```
$ node tools/sbom.js --check
SBOMs match the lock files
exit 0
```

## E2. Licence counts of shipped components (from `docs/sbom/*.cdx.json`, scope not `excluded`)

Throwaway script `sbomsum.js` (scratchpad), reading the five committed SBOMs.

```
== node.cdx.json total 613 shipped 274
  196 MIT | 18 ISC | 18 BSD-3-Clause | 12 Apache-2.0 | 10 BSD-2-Clause | 9 NONE | 2 BlueOak-1.0.0
  2 0BSD | 1 OFL-1.1 | 1 (MIT OR Apache-2.0) | 1 Python-2.0 | 1 BSD | 1 (MIT OR GPL-3.0-or-later)
  1 (MIT AND Zlib) | 1 MPL-2.0
  NO LICENCE: the 9 @napi-rs/canvas-* platform binaries 0.1.80
  FLAGGED: jszip@3.10.2 = (MIT OR GPL-3.0-or-later); web-push@3.6.7 = MPL-2.0
== python-computer.cdx.json total 55 shipped 55
  NO LICENCE: httpx2-jsfetch, pyobjc-core, pyobjc-framework-cocoa, pyobjc-framework-quartz,
              python3-xlib, rubicon-objc (all for other systems)
  FLAGGED: certifi (MPL-2.0), mouseinfo 0.1.3 (GPLv3+), pymsgbox 2.0.1 (GPLv3+), tqdm (MPL-2.0 AND MIT)
== python-interpreter.cdx.json total 10 shipped 10  (MIT 3, TCL 2, PSF-2.0, Apache-2.0, SQLite PD, Zlib, BSD-2-Clause)
== python-voice.cdx.json total 110 shipped 110
  FLAGGED: certifi (MPL-2.0), num2words 0.5.14 (LGPL), soxr 1.0.0 (LGPL-2.1-or-later)
== python-wake.cdx.json total 7 shipped 7  (MIT 4, BSD-3-Clause, PSF-2.0, Apache-2.0 OR BSD-2-Clause)
```

Change since the 19 Dec audit (`6507845`): shipped npm components 228 -> 274 (serialport and its
16 `@serialport/*` packages, maplibre-gl 6.23.0 and its map libraries). No new licence family:
every addition is MIT, ISC or BSD-3-Clause.

## E3. Independent read of `node_modules` (license-checker style) — PASS with gaps

Throwaway script `nmread.js` (scratchpad): every `node_modules/.pnpm/*/node_modules/<pkg>/package.json`
(symlinks skipped), its `license` field and whether a LICENSE / COPYING / NOTICE file is beside it,
matched to the SBOM scope.

```
packages read 567 ; SBOM-required matched 265
(same licence tally as E2 for the 265 installed shipped packages; no GPL-only, AGPL, SSPL or
 non-commercial package)
shipped with NO licence file:
  @mediapipe/tasks-vision@0.10.35, @napi-rs/canvas-win32-x64-msvc@0.1.80, @pipecat-ai/client-js@1.18.0,
  agent-base@6.0.2, data-uri-to-buffer@4.0.1, https-proxy-agent@5.0.1, http_ece@1.2.0, isarray@1.0.0,
  lazy-val@1.0.5, murmurhash-js@1.0.0, screenshot-desktop@1.15.8
maplibre-gl@6.23.0 BSD-3-Clause scope=required files=LICENSE.txt
electron-updater@6.8.11 MIT scope=required files=LICENSE
```

Mismatch found: `@napi-rs/canvas-win32-x64-msvc` 0.1.80 says `"license": "MIT"` in its own
`package.json` (line 29), but `docs/sbom/node.cdx.json` records no licence for it. The SBOM is
built from the lock file, which carries no licence for that optional platform package.

## E4. Packaging-related tests — PASS

```
$ node --test tests/node/ci-config.test.js tests/node/people-models-not-shipped.test.js \
    tests/node/platform-packaging.test.js tests/node/update-signature.test.js
tests 62, pass 62, fail 0, cancelled 0, skipped 0 (19.3 s)
```

## E5. No licence step in the build — FAIL (unchanged)

```
$ grep -n -iE "licen|notice" electron-builder.yml tools/prepare-dist.js tools/check-package.js \
    tools/build-linux.js tools/build-mac.js
(no output) grep exit 1
```

## E6. Items still present in the runtimes the installer copies (this worktree's runtimes)

```
voice-runtime/.../av.libs: libx264-165-*.dll, libx265-*.dll                       (GPL-2.0+)
computer-runtime/.../site-packages: mouseinfo 0.1.3, pymsgbox 2.0.1                (GPLv3+)
wake-runtime/.../speech_recognition: flac-linux-x86, flac-linux-x86_64, flac-mac, flac-win32.exe (GPL)
grep -c -a espeak_Initialize _sherpa_onnx.cp311-win_amd64.pyd -> 1                 (espeak-ng, GPL-3.0+)
voice-runtime/.../claude_agent_sdk/_bundled/claude.exe 342,408,352 bytes           (Anthropic, proprietary)
wake_word_bg.py:607  text = r.recognize_google(audio).lower()                      (library's built-in Google key)
voice-runtime/models/offline: kws-zipformer-gigaspeech, pyannote (filtered), whisper-base, whisper-small,
  speaker (filtered), vits-mimic3-bn-multi_low, vits-piper-en_US-lessac-medium-int8, silero_vad_v5.onnx
```

## E7. freefall (MIT) notice

```
$ grep -rl "adapted from freefall" jarvis-voice jarvis-computer electron src
jarvis-voice/jarvis_voice/{action_checks,agent_service,hands,input_watch,key_gate,model_traits}.py,
jarvis-voice/jarvis_voice/vision/resolve.py, jarvis-voice/tests/test_freefall_f1.py
$ grep -n -i freefall docs/THIRD_PARTY_NOTICES.md docs/LICENSING_AND_ATTRIBUTION.md
(no output)
```

The full MIT text is in `docs/SOURCE_PROVENANCE.md` (section "freefall licence notice (MIT)").
`jarvis-voice/` ships whole (`electron-builder.yml` extraResources), so the file headers ship;
the MIT text itself is not in the installer.

## E8. Auto-update

```
$ grep -rln "electron-updater" electron src tools jarvis-voice   -> no file (exit 1)
electron-builder.yml: publish: null
electron/services/update-signature.js:39  const RELEASE_KEYS = Object.freeze([]);
```

`electron-updater` is a production dependency (`package.json`) that no code loads.

## E9. Data left on the PC (read from code, not seen on an uninstall)

```
electron-builder.yml        nsis.deleteAppDataOnUninstall: false ; perMachine: false
electron/main.js:81,92,98   userData = %APPDATA%\jarvis
electron/main.js:93-96      old profile %APPDATA%\axe is copied (fs.cpSync), never removed
electron/services/file-memory/service.js:43-44   <appData>\Jarvis\Memory
electron/main/bootstrap/jarvis-bootstrap.js:9    Documents\Jarvis Data
electron/services/voice-reminders.js:25          <home>\.claude\scheduled_tasks.json (the brain's reminders)
electron/services/os-reminders.js                Task Scheduler \Jarvis\reminder-* ; Linux ~/.config/systemd/user/jarvis-reminder-*
electron/services/launch-at-login.js             HKCU\...\Run value ; Linux ~/.config/autostart/jarvis.desktop
electron/platform/gnome-wallpaper.js             ~/.local/share/gnome-shell/extensions (copied extension)
build/                                           no installer.nsh (no custom uninstall step)
```

## E10. Build-machine Python link

```
C:/ai-agent/NEMESIS/python-runtime/runtime.json  "uvPython": "c:\\ai-agent\\NEMESIS\\.venv-dev\\Scripts\\python.exe"  (19 Dec)
C:/ai-agent/NEMESIS/python-runtime/python        <JUNCTION> -> C:\Users\<user>\AppData\Roaming\uv\python\cpython-3.11-windows-x86_64-none  (1 Dec)
tools/setup-runtimes.js:127-145  home = dirname(`uv python find 3.11`); link made only if python-runtime/python/python.exe is missing
```

On 19 Dec `uv python find 3.11` answered with a development venv's interpreter. The link was not
remade only because it already existed from 1 Dec.

## E11. Last packaged build on disk

```
C:/ai-agent/NEMESIS/release: phone-site.zip (15 Dec), stage/ (1 Dec), win-unpacked/ (10 Dec, holds only resources/voice-runtime)
```

No installer `.exe` is on disk. No packaged build exists from the current code.

## E12. Not possible here

- Repository visibility on GitHub: `gh` is not installed on this PC (`command -v gh` printed nothing).
