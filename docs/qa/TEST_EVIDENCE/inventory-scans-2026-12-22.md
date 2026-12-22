# Evidence: inventory and cleanup scans, 22 Dec 2026

Stage: final QA phases 1-2 (inventory and cleanup). Worktree `NEMESIS-qa`, branch `final-qa`, from `main`
`123d69d`. Machine: the shared Windows 11 dev PC. All scans are **read-only**; no app was started, no
test suite was run in this stage, no file outside `docs/qa/` was changed. No key, token or profile file
was read or printed; the outputs below contain only repository paths and symbol names.

Used by `docs/qa/FEATURE_INVENTORY.md` (sections 0, 7, 9) and `docs/qa/CODE_CLEANUP_REPORT.md`.

| Scan | Command (run from the worktree root) | Result |
|---|---|---|
| A0 | `node tools/check-ipc.js` | PASS: `allowlist 433 · handled 433 · owed 0 · unreachable 0`, exit 0 |
| A, B, E (JS) | `node <scratch>/scan.js .` (script in appendix 1) | output below |
| C | `node <scratch>/exports.js .` then narrowed to names used at most twice in their own file | output below |
| D | `node <scratch>/ui-scan.js .` (script in appendix 2), "todo" word noise filtered out | output below |
| E (Python) | `voice-runtime/venv/Scripts/python.exe -I <scratch>/revdeps.py jarvis-voice/requirements.txt` (top-level pins only shown) | output below |
| F | inline Node one-liner over `docs/*.md` and `README.md` (path existence) | 99 missing paths in 22 files; summary in the cleanup report section 8.1 |

`<scratch>` is a temporary folder outside the repository; the scripts are reproduced in the appendices.

## A0. IPC allowlist check

```
allowlist 433 · handled 433 · owed 0 · unreachable 0
exit 0
```

## A, B, E. IPC callers, events, reachability, package.json

```
## allowlist 433; no non-test renderer caller: 12
  browser:automation-status  [electron: electron/main/ipc/browser-handlers.js]
  browser:download-cancel  [electron: electron/main/ipc/browser-handlers.js]
  browser:downloads  [electron: electron/main/ipc/browser-handlers.js]
  browser:reorder-tabs  [electron: electron/main/ipc/browser-handlers.js]
  browser:screenshot  [electron: electron/main/ipc/browser-handlers.js]
  browser:settings-get  [electron: electron/main/ipc/browser-handlers.js]
  browser:settings-set  [electron: electron/main/ipc/browser-handlers.js]
  memory:entities  [electron: electron/main/ipc/memory-handlers.js]
  memory:entity  [electron: electron/main/ipc/memory-handlers.js]
  open-neural-browser  [electron: electron/main.js]
  ptt:recording  [electron: electron/services/push-to-talk.js]
  app-config:sync  [electron: electron/main.js]

## events sent from electron: 37; with no listener in renderer/preload:
  computer:event  [sent by electron/services/computer-manager.js]
  main-window-close  [sent by electron/main.js]
  ptt:event  [sent by electron/services/push-to-talk.js]
  startup:launch  [sent by electron/main.js] (named in preload)

## renderer non-test files 457; unreached from main.tsx: 2
  src/renderer/features/geomap/index.ts  [named in tests: 24]
  src/renderer/services/stubs/daily-js.ts  [named in tests: 0]

## electron non-test files 315; unreached from main/preload: 4
  electron/platform/adapters/fake/index.js  [named in tools/tests: tools/audit-shipped.js, tools/check-package.js, tools/ci-smoke.js, tools/eval/lib/cases.js …]
  electron/platform/linux-packages.js  [named in tools/tests: tools/linux-diagnostics.js, tests/node/platform-diagnostics.test.js, tests/node/platform-packaging.test.js]
  electron/services/geo/index.js  [named in tools/tests: tools/audit-shipped.js, tools/check-package.js, tools/ci-smoke.js, tools/eval/lib/cases.js …]
  electron/services/update-signature.js  [named in tools/tests: tests/node/update-signature.test.js]

## package.json dependencies with no import/require in electron, src, tools:
  [dependencies] @google/genai  tests:0  plain-string in: 
  [dependencies] axios  tests:0  plain-string in: 
  [dependencies] electron-updater  tests:0  plain-string in: 
  [dependencies] open  tests:0  plain-string in: src/renderer/features/area-select/useAreaSelecting.ts, src/renderer/features/character/CharacterSwitchFx.tsx, src/renderer/features/docs/FileCard.tsx
  [devDependencies] @electron/fuses  tests:0  plain-string in: 
  [devDependencies] @electron/rebuild  tests:0  plain-string in: tools/check-package.js
  [devDependencies] @testing-library/react  tests:126  plain-string in: 
  [devDependencies] @testing-library/user-event  tests:83  plain-string in: 
  [devDependencies] @types/react  tests:0  plain-string in: 
  [devDependencies] @types/react-dom  tests:0  plain-string in: 
  [devDependencies] @types/three  tests:0  plain-string in: 
  [devDependencies] @vitest/coverage-v8  tests:0  plain-string in: 
  [devDependencies] cross-env  tests:0  plain-string in: 
  [devDependencies] electron-builder  tests:0  plain-string in: tools/build-linux.js, tools/build-mac.js, tools/check-package.js
  [devDependencies] jsdom  tests:1  plain-string in: src/renderer/vite.config.mts
  [devDependencies] typescript  tests:0  plain-string in: tools/check-package.js
  [devDependencies] vitest  tests:191  plain-string in: tools/check-package.js
```

Notes on reading it:
- In a first run five Electron `index.js` files (`devices`, `identity`, `mail-calendar`, `safety`,
  `self`) looked unreached because of a path-separator bug in the scan; it was fixed and the output above
  is the fixed run.
- "named in tools/tests" for the `index.js` files is a match on the word "index", not a real use;
  `electron/services/geo/index.js` was checked by hand: no `require` of it anywhere.
- `open` in "plain-string in" is the English word in UI strings, not the package.

## C. Exports with no user (narrowed)

Electron: names whose only mentions are the definition and the export (no user in any other file,
tests included). Renderer: exported names with no user in any other file and none in their own file.

```
electron/main/bootstrap/jarvis-bootstrap.js :: getJarvisMemoryDir (mentions in own file: 2)
electron/main/ipc/skills-handlers.js :: setSkillInstallConfirm (mentions in own file: 2)
electron/main.js :: LOG_FILE (mentions in own file: 2)
electron/platform/adapters/macos/windows.js :: macListWindows (mentions in own file: 2)
electron/platform/backends.js :: LINUX_PROBES (mentions in own file: 1)
electron/platform/paths.js :: findBundledChromium (mentions in own file: 2)
electron/services/file-memory/official.js :: CLI_VERSION (mentions in own file: 2)
electron/services/mcp/protocol.js :: SUPPORTED_VERSIONS (mentions in own file: 2)
electron/services/media-finder.js :: EMBED_ORIGINS (mentions in own file: 2)
electron/services/memory/commitments.js :: isForgotten (mentions in own file: 2)
electron/services/memory/lexicon.js :: GROUP_COUNT (mentions in own file: 1)
electron/services/python-runtime.js :: relocateVenv (mentions in own file: 2)
electron/services/safety/index.js :: readMode (mentions in own file: 2)
electron/services/supervisor.js :: SUPERVISOR_DEFAULTS (mentions in own file: 1)
electron/services/visual-memory/photos.js :: IMAGE_EXT (mentions in own file: 2)
electron/services/web-agent.js :: WebAgentError (mentions in own file: 2)
electron/services/web-search.js :: _forgetAll (mentions in own file: 1)
electron/services/world-feed.js :: _internals (mentions in own file: 1)
src/renderer/features/gesture/machine.ts :: WheelItem  NO USER [not used in own file]
src/renderer/features/workspaces/panels/PendingPanel.tsx :: browserSlot  NO USER [not used in own file]
src/renderer/services/awareness.ts :: SoulDone  NO USER [not used in own file]
src/renderer/services/boards.ts :: BoardsFail  NO USER [not used in own file]
src/renderer/services/consoleLog.ts :: resetConsoleForTests  NO USER [not used in own file]
src/renderer/services/geo.ts :: geoGeocode  NO USER [not used in own file]
src/renderer/services/identityWatch.ts :: useWatchSettings  NO USER [not used in own file]
src/renderer/services/logs.ts :: resetLogsForTests  NO USER [not used in own file]
src/renderer/services/notesFolder.ts :: DEFAULT_READ_ONLY  NO USER [not used in own file]
src/renderer/services/recast.ts :: RECAST_FX_MS  NO USER [not used in own file]
```

## D. UI controls with no handler in the tag

903 interactive elements scanned. Every flagged line below was read; all but one are components that
carry their own handler inside (checked: `FeedbackButton`, `VersionButton`, `CopyButton`, `CameraSelect`,
`LaneSwitch`, `GestureSwitch`, `SavingToggle`, `MicCheck`, `MemoriesChip` each have `onClick` / `onChange`
in their own file; `ViewSwitch` uses have `onChange` beyond the scan's window; `FollowUpItem`,
`ProblemItem`, `DeviceOption`, `TodoItem`, `VisualItem`, `LogCheck` are TypeScript generics, not
elements). The one real case: `src/renderer/features/history/HistoryRail.tsx:62`.

```
interactive tags scanned: 903; findings: 180
src/renderer/app/App.tsx:468  FeedbackButton with no handler  ::  <FeedbackButton ipc={ipc} />
src/renderer/components/TopBar.tsx:93  VersionButton with no handler  ::  <VersionButton />
src/renderer/features/billing/BillingPanel.tsx:214  CopyButton with no handler  ::  <CopyButton key={`${method.id}-${f.copyId}`} what={f.label} value={f.value} />
src/renderer/features/character/CharacterPage.tsx:200  ViewSwitch with no handler  ::  <ViewSwitch<Gender>
src/renderer/features/chat/MessageList.tsx:103  CopyButton with no handler  ::  <CopyButton ipc={tools.ipc} text={message.text} label={s('chat.copyReply')} />
src/renderer/features/chat/MessageList.tsx:124  CopyButton with no handler  ::  <CopyButton ipc={tools.ipc} text={shown} label={s('chat.copyReply')} />
src/renderer/features/chat/MessageList.tsx:128  MemoriesChip with no handler  ::  <MemoriesChip memories={memories} />
src/renderer/features/chat/MessageList.tsx:221  CopyButton with no handler  ::  <CopyButton ipc={ipc} text={code} label={s('chat.copyCode')} className="nx-msg-act nx-md-code-copy" />
src/renderer/features/facelock/FaceLockSection.tsx:139  CameraSelect with no handler  ::  <CameraSelect storageKey={CAMERA_KEYS.faceLock} label={ft('facelock.camera')} />
src/renderer/features/facelock/FaceLockSection.tsx:170  CameraSelect with no handler  ::  <CameraSelect storageKey={CAMERA_KEYS.faceLock} label={ft('facelock.camera')} />
src/renderer/features/history/HistoryRail.tsx:62  button with no handler  ::  <button type="button" className="nx-rail-item" aria-current="true">
src/renderer/features/lane/LaneSettings.tsx:37  LaneSwitch with no handler  ::  <LaneSwitch />
src/renderer/features/memory/MemoryPage.tsx:96  ViewSwitch with no handler  ::  <ViewSwitch<Filter>
src/renderer/features/memory/MemoryPage.tsx:115  ViewSwitch with no handler  ::  <ViewSwitch<'list' | 'map'>
src/renderer/features/onboarding/Onboarding.tsx:312  MicCheck with no handler  ::  <MicCheck />
src/renderer/features/proactive/FollowUpsGroup.tsx:23  FollowUpItem with no handler  ::  <FollowUpItem[] | null>
src/renderer/features/problems/ProblemsView.tsx:25  ProblemItem with no handler  ::  <ProblemItem[] | null>
src/renderer/features/settings/AudioGroup.tsx:15  DeviceOption with no handler  ::  <DeviceOption[] | null>
src/renderer/features/settings/AudioGroup.tsx:16  DeviceOption with no handler  ::  <DeviceOption[] | null>
src/renderer/features/settings/AudioGroup.tsx:74  MicCheck with no handler  ::  <MicCheck key={mic} deviceId={mic} />
src/renderer/features/settings/ModelExtras.tsx:79  SavingToggle with no handler  ::  <SavingToggle voice={voice} field="lite" label={t('rmx.lite.label')} hint={t('rmx.lite.hint')} conversationLive={conversationLive} />
src/renderer/features/settings/ModelExtras.tsx:187  SavingToggle with no handler  ::  <SavingToggle voice={voice} field="replaceRetired" label={t('rmx.retired.label')} hint={t('rmx.retired.hint')} conversationLive={conversationLive} />
src/renderer/features/settings/ModelExtras.tsx:195  SavingToggle with no handler  ::  <SavingToggle voice={voice} field="tokensOnHome" label={t('rmx.tokens.label')} hint={t('rmx.tokens.hint')} conversationLive={conversationLive} />
src/renderer/features/stage/Stage.tsx:257  LaneSwitch with no handler  ::  <LaneSwitch />
src/renderer/features/todos/TodosPage.tsx:21  TodoItem with no handler  ::  <TodoItem, 'id' | 'title' | 'dueAt' | 'allDay' | 'focus'>
src/renderer/features/todos/TodosPage.tsx:33  TodoItem with no handler  ::  <TodoItem, 'dueAt' | 'allDay'>
src/renderer/features/visual/VisualHub.tsx:18  VisualItem with no handler  ::  <VisualItem['status'], { label: MessageKey; tone: string }>
src/renderer/features/visual/VisualHub.tsx:92  GestureSwitch with no handler  ::  <GestureSwitch gesture={gesture} />
src/renderer/features/websafety/LogCheckLine.tsx:14  LogCheck with no handler  ::  <LogCheck | 'checking'>
src/renderer/features/workspaces/panels/VisualPanel.tsx:111  GestureSwitch with no handler  ::  <GestureSwitch gesture={gesture} />
```

## E. Python top-level pins (nothing in the venv requires them)

```
aiortc: installed=True required_by=NOTHING (top-level)
anthropic: installed=True required_by=NOTHING (top-level)
claude-agent-sdk: installed=True required_by=NOTHING (top-level)
fastapi: installed=True required_by=NOTHING (top-level)
google-cloud-speech: installed=True required_by=NOTHING (top-level)
google-cloud-texttospeech: installed=True required_by=NOTHING (top-level)
google-genai: installed=True required_by=NOTHING (top-level)
grpcio-status: installed=True required_by=NOTHING (top-level)
h2: installed=True required_by=NOTHING (top-level)
httpx: installed=True required_by=NOTHING (top-level)
openpyxl: installed=True required_by=NOTHING (top-level)
pipecat-ai: installed=True required_by=NOTHING (top-level)
pypdf: installed=True required_by=NOTHING (top-level)
python-docx: installed=True required_by=NOTHING (top-level)
python-pptx: installed=True required_by=NOTHING (top-level)
sherpa-onnx: installed=True required_by=NOTHING (top-level)
soxr: installed=True required_by=NOTHING (top-level)
```

Each was then grepped for an import in `jarvis-voice/jarvis_voice/` and `jarvis-voice/server.py`.
Only `google-cloud-speech` has none, and Pipecat imports it only in `pipecat/services/google/stt.py`,
which the engine does not import (it imports `pipecat/services/google/gemini_live/stt.py` and
`pipecat/services/google/tts.py`; the latter imports `google.cloud.texttospeech_v1` at line 57, so
`google-cloud-texttospeech` is needed).

## Appendix 1: scan.js

```js
'use strict';
// Read-only scans for the QA inventory. Usage: node scan.js <repoRoot>
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(process.argv[2]);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const isTest = (p) => /(\.test\.|\/tests?\/|__snapshots__|\/test\/|fakeIpc|testUtils|setupTests)/.test(rel(p));

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === '__pycache__') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');

const renderer = walk(path.join(ROOT, 'src/renderer'), ['.ts', '.tsx']);
const rendererProd = renderer.filter((p) => !isTest(p) && !rel(p).endsWith('types/ipc.ts'));
const electron = walk(path.join(ROOT, 'electron'), ['.js']);
const electronProd = electron.filter((p) => !isTest(p));
const rsrc = rendererProd.map((p) => [p, read(p)]);
const esrc = electronProd.map((p) => [p, read(p)]);

// 1. Allowlisted channels with no non-test renderer caller.
const preload = read(path.join(ROOT, 'electron/preload.js'));
const allowed = [...preload.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]);
const noCaller = [];
for (const ch of allowed) {
  const q = new RegExp(`['"\`]${ch.replace(/[-:]/g, (c) => '\\' + c)}['"\`]`);
  const users = rsrc.filter(([, s]) => q.test(s)).map(([p]) => rel(p));
  if (!users.length) noCaller.push(ch);
}
console.log(`## allowlist ${allowed.length}; no non-test renderer caller: ${noCaller.length}`);
for (const ch of noCaller) {
  const q = new RegExp(`['"\`]${ch.replace(/[-:]/g, (c) => '\\' + c)}['"\`]`);
  const eu = esrc.filter(([p, s]) => q.test(s) && !p.endsWith('preload.js')).map(([p]) => rel(p));
  console.log(`  ${ch}  [electron: ${eu.join(', ')}]`);
}

// 2. Main -> page events with no renderer listener.
const sentRe = /\.(?:send|broadcast|sendToAll|emitToPage|toPage)\(\s*['"]([a-zA-Z0-9:_-]+)['"]/g;
const sent = new Map();
for (const [p, s] of esrc) for (const m of s.matchAll(sentRe)) {
  if (!sent.has(m[1])) sent.set(m[1], new Set());
  sent.get(m[1]).add(rel(p));
}
console.log(`\n## events sent from electron: ${sent.size}; with no listener in renderer/preload:`);
for (const [ch, files] of [...sent].sort()) {
  if (allowed.includes(ch)) continue; // invoke channel names reused
  const q = new RegExp(`['"\`]${ch.replace(/[-:]/g, (c) => '\\' + c)}['"\`]`);
  const r = rsrc.some(([, s]) => q.test(s));
  const pl = q.test(preload);
  if (!r) console.log(`  ${ch}  [sent by ${[...files].join(', ')}]${pl ? ' (named in preload)' : ''}`);
}

// 3. Renderer reachability from main.tsx.
function resolveImp(from, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return null;
  let base = spec.startsWith('@/') ? path.join(ROOT, 'src/renderer', spec.slice(2)) : path.resolve(path.dirname(from), spec);
  for (const c of [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}
const impRe = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
function reach(roots) {
  const seen = new Set(); const stack = [...roots];
  while (stack.length) {
    const f = stack.pop(); if (seen.has(f)) continue; seen.add(f);
    if (!/\.(ts|tsx)$/.test(f)) continue;
    for (const m of read(f).matchAll(impRe)) {
      const r = resolveImp(f, m[1] || m[2] || m[3]); if (r) stack.push(r);
    }
  }
  return seen;
}
const seenR = reach([path.join(ROOT, 'src/renderer/main.tsx')]);
const unreachedR = renderer.filter((p) => !isTest(p) && !seenR.has(p));
console.log(`\n## renderer non-test files ${renderer.filter((p) => !isTest(p)).length}; unreached from main.tsx: ${unreachedR.length}`);
for (const p of unreachedR) {
  const base = path.basename(p).replace(/\.(tsx?|ts)$/, '');
  const testUsers = renderer.filter((t) => isTest(t) && read(t).includes(base)).map(rel);
  console.log(`  ${rel(p)}  [named in tests: ${testUsers.length}]`);
}

// 4. Electron reachability from main.js + preload.js.
const reqRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
function resolveReq(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [base, base + ".js", base + ".json", path.join(base, "index.js")]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return path.normalize(c);
  return null;
}
const seenE = new Set(); const st = [path.join(ROOT, 'electron/main.js'), path.join(ROOT, 'electron/preload.js')];
while (st.length) { const f = st.pop(); if (seenE.has(f)) continue; seenE.add(f); if (!f.endsWith('.js')) continue;
  for (const m of read(f).matchAll(reqRe)) { const r = resolveReq(f, m[1]); if (r) st.push(r); } }
const unreachedE = electronProd.filter((p) => !seenE.has(p));
console.log(`\n## electron non-test files ${electronProd.length}; unreached from main/preload: ${unreachedE.length}`);
const toolsTests = [...walk(path.join(ROOT, 'tools'), ['.js']), ...walk(path.join(ROOT, 'tests'), ['.js'])];
for (const p of unreachedE) {
  const base = path.basename(p, '.js');
  const users = toolsTests.filter((t) => read(t).includes(base)).map(rel);
  console.log(`  ${rel(p)}  [named in tools/tests: ${users.slice(0, 4).join(', ')}${users.length > 4 ? ' …' : ''}]`);
}

// 5. Dependencies.
const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
const allSrc = [...rsrc, ...esrc, ...walk(path.join(ROOT, 'tools'), ['.js', '.mjs', '.cjs', '.ts']).map((p) => [p, read(p)]),
  ...walk(path.join(ROOT, 'src'), ['.mts', '.ts', '.tsx', '.js']).filter((p) => !p.includes('renderer')).map((p) => [p, read(p)]),
  ...[path.join(ROOT, 'src/renderer/vite.config.mts')].filter(fs.existsSync).map((p) => [p, read(p)])];
const allTests = walk(path.join(ROOT, 'tests'), ['.js']).concat(renderer.filter(isTest)).map((p) => [p, read(p)]);
console.log('\n## package.json dependencies with no import/require in electron, src, tools:');
for (const [kind, deps] of [['dependencies', pkg.dependencies || {}], ['devDependencies', pkg.devDependencies || {}]]) {
  for (const d of Object.keys(deps)) {
    const q = new RegExp(`(?:require\\(|from |import\\(|import )\\s*['"]${d.replace(/[/.@-]/g, (c) => '\\' + c)}(?:/[^'"]*)?['"]`);
    const prod = allSrc.some(([, s]) => q.test(s));
    if (prod) continue;
    const tests = allTests.filter(([, s]) => q.test(s)).length;
    const plain = allSrc.filter(([, s]) => s.includes(`'${d}'`) || s.includes(`"${d}"`)).map(([p]) => rel(p));
    console.log(`  [${kind}] ${d}  tests:${tests}  plain-string in: ${plain.slice(0, 3).join(', ')}`);
  }
}
```

## Appendix 2: ui-scan.js

```js
'use strict';
// Read-only: find JSX buttons/menu items with no handler, no-op handlers, and "pretend" wording.
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(process.argv[2]);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.tsx') && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}
const files = walk(path.join(ROOT, 'src/renderer'));
let count = 0;
const findings = [];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const lineOf = (i) => s.slice(0, i).split('\n').length;
  // Opening tags of interactive elements, up to the closing '>' at depth 0 of braces.
  const re = /<([A-Z]\w*(?:Button|Switch|Toggle|Item|Chip|Select|Check|Checkbox|Pill|Option|Radio|Slider)|Button|Switch|Toggle|Select|button|input|select|a)\b/g;
  let m;
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length, depth = 0, end = -1;
    for (; i < s.length && i < m.index + 4000; i++) {
      const c = s[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && s[i - 1] !== '=') { end = i; break; }
    }
    if (end < 0) continue;
    const tag = s.slice(m.index, end + 1);
    count++;
    const name = m[1];
    if (/\{\.\.\./.test(tag)) continue; // spread props: cannot tell
    const hasHandler = /\bon[A-Z]\w*\s*=/.test(tag) || /\b(readOnly|disabled|aria-hidden|hidden|type=["'](hidden|text|search|password|email|number|url|file|range|date|time|color)["'])/.test(tag) || /\bon(Click)\s*=/.test(tag) || /type=["']submit["']/.test(tag) || /\bhref=/.test(tag) || /\bto=/.test(tag);
    const noop = /on(Click|Change|Select)=\{\s*\(\s*\)\s*=>\s*(\{\s*\}|undefined|null)\s*\}/.test(tag) || /on(Click|Change|Select)=\{\s*(undefined|null|noop)\s*\}/.test(tag);
    if (name === 'a' && !hasHandler) findings.push([rel(f), lineOf(m.index), 'anchor with no href/handler', tag.slice(0, 160)]);
    else if (!hasHandler && name !== 'a') findings.push([rel(f), lineOf(m.index), `${name} with no handler`, tag.replace(/\s+/g, ' ').slice(0, 200)]);
    else if (noop) findings.push([rel(f), lineOf(m.index), `${name} no-op handler`, tag.replace(/\s+/g, ' ').slice(0, 200)]);
  }
  // Pretend wording in UI strings
  for (const w of s.matchAll(/(coming soon|not yet available|TODO|FIXME|placeholder only|stub|fake data|mock data|lorem)/gi)) {
    const ln = lineOf(w.index);
    const line = s.split('\n')[ln - 1].trim();
    if (/placeholder=/.test(line)) continue;
    findings.push([rel(f), ln, `wording: ${w[1]}`, line.slice(0, 160)]);
  }
}
console.log(`interactive tags scanned: ${count}; findings: ${findings.length}`);
for (const x of findings) console.log(`${x[0]}:${x[1]}  ${x[2]}  ::  ${x[3]}`);
```

## Appendix 3: revdeps.py

```python
"""Read-only: for each pinned requirement, who requires it inside the installed venv.
Usage: python -I revdeps.py <requirements.txt> <name> [<name> ...]"""
import re
import sys
from importlib import metadata

def norm(n):
    return re.sub(r"[-_.]+", "-", n).lower()

reqfile = sys.argv[1]
pinned = []
for line in open(reqfile, encoding="utf-8"):
    line = line.split("#")[0].strip()
    if not line:
        continue
    m = re.match(r"([A-Za-z0-9_.\-]+)", line)
    if m:
        pinned.append(norm(m.group(1)))
rev = {}
installed = set()
for dist in metadata.distributions():
    name = norm(dist.metadata["Name"] or "")
    installed.add(name)
    for r in dist.requires or []:
        if "extra ==" in r:
            continue
        m = re.match(r"([A-Za-z0-9_.\-]+)", r)
        if m:
            rev.setdefault(norm(m.group(1)), set()).add(name)
want = [norm(x) for x in sys.argv[2:]] or pinned
for n in want:
    by = sorted(rev.get(n, set()) & set(pinned + list(installed)))
    print(f"{n}: installed={n in installed} required_by={by or 'NOTHING (top-level)'}")
```

