'use strict';
/**
 * Writes the third-party notices file the installer carries (resources/licenses/THIRD_PARTY_NOTICES.txt):
 * every npm package that ships (app.asar and the interface bundle), every Python package in the
 * bundled runtimes, the Python interpreter, the bundled models, fonts and wasm files, and the
 * notices of code adapted from other projects. For each: name, version, licence, and the licence
 * texts the package itself carries (LICENSE / COPYING / NOTICE files).
 *
 *   node tools/gen-notices.js [--out <file>]     default: release/stage/licenses/THIRD_PARTY_NOTICES.txt
 *   node tools/gen-notices.js --list             print the component list only (no texts)
 *
 * Run by tools/prepare-dist.js; electron-builder.yml copies release/stage/licenses to
 * resources/licenses. tools/check-package.js fails a package whose notices file is missing or does
 * not name a package that ships. Development tool only (tools/ is not in the installer). Reads
 * files only: no network. Reproducible: no timestamp in the output.
 *
 * What ships is decided by the same sources the installer uses: docs/sbom/node.cdx.json (scope
 * "required", tools/sbom.js) for npm, and the runtime venvs minus tools/package-rules.js (the
 * electron-builder.yml filters) for Python.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { excludedBy, gplOnly } = require('./package-rules');

const LICENCE_FILE = /^(licen[cs]e|copying|notice|copyright|authors|patents|thirdpartynotices|third[-_]party[-_]notices)([-_.][^/]*)?$/i;
const MAX_TEXT = 200_000; // one licence file; anything bigger is cut with a note
const RULE = '='.repeat(78);
const SUB = '-'.repeat(78);

const normPy = (n) => String(n).toLowerCase().replace(/[-_.]+/g, '-');

function readText(file) {
  try {
    let t = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (t.length > MAX_TEXT) t = `${t.slice(0, MAX_TEXT)}\n[... cut at ${MAX_TEXT} characters; the full file is in the package ...]\n`;
    return t.trimEnd();
  } catch { return null; }
}

function licenceFilesIn(dir, { depth = 1 } = {}) {
  const out = [];
  const walk = (d, left, prefix) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isFile() && LICENCE_FILE.test(e.name) && !/\.(js|ts|py|json|html?)$/i.test(e.name)) out.push({ rel: prefix + e.name, file: p });
      else if (e.isDirectory() && left > 0 && /^(licen[cs]es?|LICENSES)$/i.test(e.name)) walk(p, left - 1, `${prefix}${e.name}/`);
    }
  };
  walk(dir, depth, '');
  return out;
}

// ─── npm ─────────────────────────────────────────────────────────────────────

/** name@version → package folder, from node_modules/.pnpm (the folders themselves, not links). */
function npmDirs() {
  const index = new Map();
  const store = path.join(ROOT, 'node_modules', '.pnpm');
  if (!fs.existsSync(store)) return index;
  const read = (dir) => {
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pj.name && pj.version && !index.has(`${pj.name}@${pj.version}`)) index.set(`${pj.name}@${pj.version}`, { dir, pj });
    } catch { /* not a package */ }
  };
  for (const d of fs.readdirSync(store, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const nm = path.join(store, d.name, 'node_modules');
    let entries = [];
    try { entries = fs.readdirSync(nm, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.name.startsWith('@')) {
        for (const s of fs.readdirSync(path.join(nm, e.name), { withFileTypes: true })) if (!s.isSymbolicLink()) read(path.join(nm, e.name, s.name));
      } else if (e.isDirectory()) read(path.join(nm, e.name));
    }
  }
  return index;
}

function npmLicence(pj) {
  if (typeof pj.license === 'string') return pj.license;
  if (pj.license && typeof pj.license.type === 'string') return pj.license.type;
  if (Array.isArray(pj.licenses)) return pj.licenses.map((l) => (typeof l === 'string' ? l : l.type)).filter(Boolean).join(' OR ');
  return '';
}

function npmComponents() {
  const sbom = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'sbom', 'node.cdx.json'), 'utf8'));
  const full = (c) => (c.group ? `${c.group}/${c.name}` : c.name);
  const dirs = npmDirs();
  const out = [];
  for (const c of sbom.components.filter((x) => x.scope === 'required')) {
    const id = `${full(c)}@${c.version}`;
    const shipped = (c.properties || []).find((p) => p.name === 'jarvis:shipped')?.value || '';
    const found = dirs.get(id);
    const sbomLic = (c.licenses || []).map((l) => l.expression || l.license?.id || l.license?.name).filter(Boolean).join(' AND ');
    if (!found) {
      // An optional package for another system (e.g. a Linux build of a native module): not installed
      // here, so not in this installer.
      out.push({ group: 'npm', name: full(c), version: c.version, licence: sbomLic, where: shipped, installed: false, texts: [] });
      continue;
    }
    const lic = npmLicence(found.pj) || sbomLic;
    out.push({
      group: 'npm',
      name: full(c),
      version: c.version,
      licence: lic,
      where: shipped,
      installed: true,
      homepage: typeof found.pj.homepage === 'string' ? found.pj.homepage : (found.pj.repository && (found.pj.repository.url || found.pj.repository)) || '',
      texts: licenceFilesIn(found.dir).map((f) => ({ name: f.rel, text: readText(f.file) })).filter((t) => t.text),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Python ──────────────────────────────────────────────────────────────────

function sitePackages(venv) {
  const win = path.join(venv, 'Lib', 'site-packages');
  if (fs.existsSync(win)) return [win];
  const lib = path.join(venv, 'lib');
  if (!fs.existsSync(lib)) return [];
  return fs.readdirSync(lib).filter((n) => /^python3/.test(n)).map((n) => path.join(lib, n, 'site-packages')).filter((p) => fs.existsSync(p));
}

function metadata(distInfo) {
  const text = readText(path.join(distInfo, 'METADATA')) || readText(path.join(distInfo, 'PKG-INFO')) || '';
  const head = text.split(/\n\n/)[0];
  const all = (k) => [...head.matchAll(new RegExp(`^${k}: (.*)$`, 'gmi'))].map((m) => m[1].trim());
  const one = (k) => all(k)[0] || '';
  const classifiers = all('Classifier').filter((c) => c.startsWith('License ::')).map((c) => c.split('::').pop().trim());
  let licence = one('License-Expression');
  if (!licence) {
    const field = one('License');
    licence = field && field.length <= 120 && !/^copyright\b/i.test(field) ? field : '';
  }
  if (!licence && classifiers.length) licence = classifiers.join(' / ');
  return { name: one('Name'), version: one('Version'), licence, classifiers, homepage: one('Home-page') || (all('Project-URL')[0] || '').split(',').pop().trim() };
}

function pythonComponents(runtime) {
  const venv = path.join(ROOT, runtime, 'venv');
  const out = [];
  for (const sp of sitePackages(venv)) {
    // Packages vendored inside another package (setuptools/_vendor, pkg_resources/_vendor) ship too.
    const dirs = [sp, ...['setuptools', 'pkg_resources'].map((v) => path.join(sp, v, '_vendor')).filter((d) => fs.existsSync(d))];
    for (const dir of dirs) for (const n of fs.readdirSync(dir).filter((e) => e.endsWith('.dist-info')).sort()) {
      const rel = path.relative(path.join(ROOT, runtime), path.join(dir, n)).split(path.sep).join('/');
      if (excludedBy(runtime, rel)) continue;
      const di = path.join(dir, n);
      const m = metadata(di);
      if (!m.name) continue;
      out.push({
        group: runtime,
        name: m.name,
        version: m.version,
        licence: m.licence,
        homepage: m.homepage,
        installed: true,
        texts: licenceFilesIn(di, { depth: 3 }).map((f) => ({ name: f.rel, text: readText(f.file) })).filter((t) => t.text),
      });
    }
  }
  return out.sort((a, b) => normPy(a.name).localeCompare(normPy(b.name)));
}

function interpreterComponent() {
  const dir = path.join(ROOT, 'python-runtime', 'python');
  let real = dir;
  try { real = fs.realpathSync(dir); } catch { return null; }
  const lic = readText(path.join(real, 'LICENSE.txt')) || readText(path.join(real, 'LICENSE'));
  const ver = (() => {
    try {
      const h = fs.readFileSync(path.join(real, 'include', 'patchlevel.h'), 'utf8');
      return (h.match(/#define PY_VERSION\s+"([^"]+)"/) || [])[1] || '';
    } catch { return ''; }
  })();
  return { group: 'python-runtime', name: 'CPython', version: ver, licence: 'PSF-2.0 (and the licences of the libraries it bundles, in the same file)', installed: true, texts: lic ? [{ name: 'LICENSE.txt', text: lic }] : [] };
}

// ─── files that are not packages ─────────────────────────────────────────────

/** Models, fonts and wasm files in the app (dist/), with upstream and licence (docs/THIRD_PARTY_NOTICES.md). */
const ASSETS = [
  { name: 'MediaPipe Face Landmarker model', files: 'dist/facelock/face_landmarker.task', licence: 'Apache-2.0', upstream: 'https://ai.google.dev/edge/mediapipe (Google LLC)' },
  { name: 'MediaPipe Hand Landmarker model', files: 'dist/mediapipe/hand_landmarker.task', licence: 'Apache-2.0', upstream: 'https://ai.google.dev/edge/mediapipe (Google LLC)' },
  { name: 'MediaPipe Tasks Vision WASM', files: 'dist/mediapipe/wasm/*', licence: 'Apache-2.0', upstream: '@mediapipe/tasks-vision 0.10.35 (Google LLC)' },
  { name: 'SFace face recognition model', files: 'dist/facelock/sface.onnx', licence: 'Apache-2.0', upstream: 'OpenCV Zoo, face_recognition_sface (OpenCV team)' },
  { name: 'ONNX Runtime Web', files: 'dist/facelock/ort.wasm.bundle.min.js, ort-wasm-simd-threaded.wasm', licence: 'MIT', upstream: 'https://github.com/microsoft/onnxruntime, Copyright (c) Microsoft Corporation' },
  { name: 'Barlow and Barlow Condensed fonts', files: 'dist/onboarding/fonts/*.woff2', licence: 'OFL-1.1', upstream: 'Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow)' },
  { name: 'Orbitron font', files: 'phone/orbitron-700.woff2 and the interface bundle', licence: 'OFL-1.1', upstream: 'Copyright 2018 The Orbitron Project Authors (https://github.com/theleagueof/orbitron)' },
];

const MIT_MICROSOFT = `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** A standard licence text found in a shipped package (so the file carries it once, verbatim). */
function standardText(components, test) {
  for (const c of components) for (const t of c.texts) if (test(t.text)) return t.text;
  return null;
}

// ─── output ──────────────────────────────────────────────────────────────────

function header(pkgVersion) {
  return [
    'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
    `Desktop assistant ${pkgVersion}`,
    '',
    'This product includes the third-party software listed below. Each part is licensed by its',
    'authors under the licence named with it; the licence texts follow each entry, as the part',
    'itself carries them. Nothing here changes those licences. Generated by tools/gen-notices.js',
    'from the files that go into this installer.',
    '',
    'LGPL components and source offer: the parts in the LGPL COMPONENTS section are used unmodified,',
    'as separate shared libraries or Python packages that can be replaced. Their source code is',
    'available from the upstream projects named with them; on request we provide, for three years',
    'from the date you received this product, a copy of the exact source of those LGPL parts as',
    'shipped, for no more than the cost of providing it. Write to the publisher of this product.',
    '',
    'Electron and Chromium: their own notices are in LICENSE.electron.txt and LICENSES.chromium.html',
    'in the program folder.',
    '',
    'Not included in this installer (fetched only when you ask, from the original publisher, with',
    'its terms shown first): the Claude Code CLI (Anthropic PBC; proprietary) and the offline',
    'speech pack (sherpa-onnx with espeak-ng, GPL-3.0-or-later; the offline voices and the wake-word',
    'model, each under its own terms). See the NOT INCLUDED section.',
    '',
  ];
}

function entryLines(c, n) {
  const lines = [SUB, `${n}. ${c.name} ${c.version}`.trimEnd(), `   Licence: ${c.licence || 'not stated by the package'}`];
  if (c.where) lines.push(`   Ships in: ${c.where}`);
  if (c.homepage) lines.push(`   Source: ${String(c.homepage).replace(/^git\+/, '')}`);
  if (!c.texts.length) lines.push('   The package carries no licence file; its licence is the one named above.');
  for (const t of c.texts) lines.push('', `   --- ${t.name} ---`, '', t.text);
  lines.push('');
  return lines;
}

function build({ pkgVersion }) {
  const npm = npmComponents();
  const py = ['voice-runtime', 'computer-runtime', 'wake-runtime'].map((rt) => ({ rt, list: pythonComponents(rt) }));
  const interp = interpreterComponent();
  const all = [...npm, ...py.flatMap((p) => p.list), ...(interp ? [interp] : [])];
  const lines = header(pkgVersion);

  lines.push(RULE, '1. JAVASCRIPT PACKAGES (app.asar node_modules and the interface bundle)', RULE, '');
  let n = 0;
  for (const c of npm.filter((x) => x.installed)) lines.push(...entryLines(c, (n += 1)));
  const absent = npm.filter((x) => !x.installed);
  if (absent.length) {
    lines.push(SUB, 'Optional packages for other systems (not installed by this build, so not in this installer):');
    for (const c of absent) lines.push(`   ${c.name} ${c.version} (${c.licence || 'licence not recorded'})`);
    lines.push('');
  }

  const titles = { 'voice-runtime': 'voice engine runtime', 'computer-runtime': 'screen helper runtime', 'wake-runtime': 'wake word runtime' };
  let sec = 2;
  for (const { rt, list } of py) {
    lines.push(RULE, `${sec}. PYTHON PACKAGES: ${titles[rt]} (resources/${rt})`, RULE, '');
    n = 0;
    for (const c of list) lines.push(...entryLines(c, (n += 1)));
    sec += 1;
  }
  if (interp) {
    lines.push(RULE, `${sec}. PYTHON INTERPRETER (resources/python-runtime)`, RULE, '', ...entryLines(interp, 1));
    sec += 1;
  }

  const lgpl = all.filter((c) => /LGPL|Lesser General Public/i.test(c.licence));
  lines.push(RULE, `${sec}. LGPL COMPONENTS (see the source offer at the top)`, RULE, '');
  sec += 1;
  for (const c of lgpl) lines.push(`   ${c.group}: ${c.name} ${c.version} (${c.licence})`);
  lines.push(
    '   voice-runtime: FFmpeg libraries inside PyAV (avcodec, avformat, avutil, avfilter, avdevice, swresample,',
    '     swscale; LGPL-3.0-or-later as built), with LAME and libiconv (LGPL-2.1-or-later); https://ffmpeg.org',
    '   voice-runtime: libsoxr inside soxr (LGPL-2.1-or-later); https://sourceforge.net/projects/soxr/',
    '   voice-runtime: libsndfile inside soundfile, where present (LGPL-2.1-or-later); https://libsndfile.github.io/libsndfile/',
    '   voice-runtime: libiconv built into lxml (LGPL-2.1-or-later; lxml itself is BSD-3-Clause and can be rebuilt from its source); https://www.gnu.org/software/libiconv/',
    '   voice-runtime: the GCC runtime beside the FFmpeg libraries (libgcc_s, libstdc++: GPL-3.0 with the GCC Runtime Library Exception, which allows this use; libwinpthread: MIT and BSD)',
    '   Electron: ffmpeg.dll / libffmpeg (LGPL-2.1-or-later, Chromium build); https://chromium.googlesource.com/chromium/third_party/ffmpeg',
    '',
    '   The x264 and x265 encoder libraries that PyAV links to are not included: the files of those names',
    '   in resources/voice-runtime are stand-ins written for this product that contain no x264 or x265',
    '   code (they only let the FFmpeg libraries load; the encoders cannot be opened).',
    '',
  );

  lines.push(RULE, `${sec}. NOT INCLUDED: fetched on request from the original publisher`, RULE, '',
    '   Claude Code CLI (Anthropic PBC). Licence file of the npm package: "© Anthropic PBC. All rights',
    '     reserved. Use is subject to the Legal Agreements outlined here:',
    '     https://code.claude.com/docs/en/legal-and-compliance." Downloaded from registry.npmjs.org.',
    '   sherpa-onnx and sherpa-onnx-core (Apache-2.0; built with espeak-ng, GPL-3.0-or-later). Downloaded',
    '     from pypi.org.',
    '   Offline speech models, downloaded from github.com/k2-fsa/sherpa-onnx releases: Whisper base and',
    '     small (MIT), Silero VAD (MIT), Piper en_US Lessac voice (model MIT; trained on the Lessac',
    '     Blizzard 2013 data, research use), Mimic 3 Bengali voice (CC BY-SA 4.0), espeak-ng data',
    '     (GPL-3.0-or-later), the GigaSpeech keyword-spotting model (Apache-2.0; trained on GigaSpeech,',
    '     whose terms limit use).',
    '');
  sec += 1;

  lines.push(RULE, `${sec}. MODELS, FONTS AND WASM FILES IN THE APP`, RULE, '');
  sec += 1;
  for (const a of ASSETS) lines.push(`   ${a.name}: ${a.files}`, `     Licence: ${a.licence}. ${a.upstream}`);
  lines.push('');
  const apache = standardText(all, (t) => /^\s*Apache License\s*\n\s*Version 2\.0, January 2004/.test(t));
  const ofl = standardText(npm, (t) => /SIL OPEN FONT LICENSE Version 1\.1/i.test(t));
  lines.push('   --- Apache License 2.0 (the models and WASM files above) ---', '', apache || '   Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0', '');
  lines.push('   --- MIT License (ONNX Runtime Web) ---', '', MIT_MICROSOFT, '');
  lines.push('   --- SIL Open Font License 1.1 (the fonts above; text as carried by @fontsource/orbitron) ---', '', ofl || '   SIL Open Font License 1.1: https://openfontlicense.org', '');

  lines.push(RULE, `${sec}. CODE ADAPTED FROM OTHER PROJECTS`, RULE, '');
  const licDir = path.join(ROOT, 'licenses');
  for (const f of fs.existsSync(licDir) ? fs.readdirSync(licDir).filter((x) => /\.txt$/i.test(x) && x !== 'THIRD_PARTY_NOTICES.txt').sort() : []) {
    lines.push(`   --- ${f} ---`, '', readText(path.join(licDir, f)) || '', '');
  }

  const gpl = all.filter((c) => c.installed && gplOnly(c.licence));
  return { text: `${lines.join('\n')}\n`, components: all, gpl };
}

function defaultOut() { return path.join(ROOT, 'release', 'stage', 'licenses', 'THIRD_PARTY_NOTICES.txt'); }

if (require.main === module) {
  const args = process.argv.slice(2);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const result = build({ pkgVersion: pkg.version });
  if (args.includes('--list')) {
    for (const c of result.components) console.log(`${c.group}\t${c.name}\t${c.version}\t${c.licence}\t${c.installed ? c.texts.length : 'not installed'}`);
  } else {
    const i = args.indexOf('--out');
    const out = i >= 0 ? path.resolve(args[i + 1]) : defaultOut();
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, result.text);
    const noText = result.components.filter((c) => c.installed && !c.texts.length).length;
    console.log(`wrote ${path.relative(ROOT, out)}: ${result.components.length} components (${noText} without a licence file of their own), ${(result.text.length / 1024 / 1024).toFixed(1)} MB`);
  }
  if (result.gpl.length) {
    for (const c of result.gpl) console.error(`GPL in the package: ${c.group} ${c.name} ${c.version} (${c.licence})`);
    process.exit(1);
  }
}

module.exports = { build, npmComponents, pythonComponents, metadata, licenceFilesIn, defaultOut, ASSETS };
