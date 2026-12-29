'use strict';
/**
 * Brings the cockpit's source into src/cockpit from its own checkout:  node tools/import-cockpit.js <folder of the cockpit>
 *
 * The cockpit is developed on its own and is copied, never edited here. On the way in:
 *   - the names of the product it grew out of go (the assistant's name comes from this app), and so does its drawing of an eye:
 *     the middle of the cockpit is this app's own orb;
 *   - its recordings stay behind (this app's sounds are made in code), and so do its demo pages and its own Electron window;
 *   - of its PC side only the read-only readings come along. Opening programs, files, the clipboard and the power stay out.
 * The script fails when something it has to change is no longer there, or when a name is left.
 */
const fs = require('fs');
const path = require('path');

const from = path.resolve(process.argv[2] || '');
const to = path.resolve(__dirname, '../src/cockpit');
if (!fs.existsSync(path.join(from, 'src/app.ts'))) { console.error('usage: node tools/import-cockpit.js <the cockpit\'s folder>'); process.exit(2); }

const SHELL = ['live', 'readings', 'winread', 'winhelp', 'winpc', 'backdrop', 'shape'];
const LEFT_OUT = /^sound\/lab\.ts$/;

/** Changes that need more than a new name: file -> [text, replacement]. Each must be found exactly once. */
const PATCHES = {
  'src/prefs.ts': [["export const holoCentre = () => settingsStore.get(Keys.centre, 'holo') !== 'eye';", 'export const holoCentre = () => true;'], ["'contrast', 'holo', 'era']", "'contrast', 'era']"]],
  'src/panels/kinds/review.ts': [["['holo', words.holo], ", '']],
  'src/engine/motion.ts': [["'../../../assets/cues.json'", "'../../public/cues.json'"]],
};
/** What acts on the PC stays out of the PC side: [file, from this text, up to this text]. */
const CUTS = [
  ['winpc', '/** Not programs: papers,', "/** Windows' own, and shells"],
  ['winpc', '/** Asks its windows to close,', '\nconst names = async'],
  ['winpc', "import type { Program }", '\nconst Sys = '],
  ['live', '/** Asks a program of the owner', 'async function apps()'],
];
function readOnly(name, text) {
  let t = text;
  for (const [n, a, b] of CUTS) {
    if (n !== name) continue;
    const i = t.indexOf(a); const j = t.indexOf(b, i);
    if (i < 0 || j < 0) throw new Error(`${name}.ts: not found: ${a}`);
    t = t.slice(0, i) + t.slice(j);
  }
  if (/taskkill|shutdown\.exe|LockWorkStation|AppsFolder|process\.kill/.test(t)) throw new Error(`${name}.ts still acts on the PC`);
  return t;
}
/** The drawing of the eye becomes a plain ring; nothing asks for it while the orb stands in the middle. */
function plainEye(text) {
  const a = text.indexOf('const IRIS = /* glsl */ `'); const b = text.indexOf('`;', a);
  if (a < 0 || b < 0) throw new Error('shaders.ts: the eye was not found');
  return `${text.slice(0, a)}const IRIS = /* glsl */ \`\nvoid main() { vec2 p = vT * 2. - 1.; float r = length(p); float a = smoothstep(.05, 0., abs(r - .8)) * uCol.a; oc = vec4(uCol.rgb * a, a); }${text.slice(b)}`;
}
const words = (f) => /strings[^/]*\.ts$|\/words\.ts$|\/ready\.ts$|nemesis\/text\.ts$/.test(f);
function rename(f, s) {
  let t = s.replace(/শারিঙ্গান/g, 'গভীর মনোযোগ').replace(/Eye: Sharingan/g, 'Deep focus').replace(/Sharingan, deep focus|Sharingan \(deep focus\)/g, 'Deep focus');
  t = t.replace(/(['"])Sharingan\1/g, "'Deep focus'").replace(/the Sharingan/gi, 'deep focus').replace(/Sharingan/g, 'DeepFocus').replace(/sharingan/g, 'deepLook');
  if (words(f)) t = t.replace(/ITACHI/g, 'Jarvis').replace(/NEMESIS/g, 'Jarvis');
  t = t.replace(/const Own = 'ITACHI'/, "const Own = 'Jarvis'").replace(/ITACHI's/g, "the cockpit's").replace(/ITACHI’s/g, 'the cockpit’s').replace(/ITACHI/g, 'the cockpit').replace(/Itachi\.[A-Z]\w+\//g, '').replace(/ItachiBridge/g, 'CockpitBridge').replace(/itachi([A-Z])/g, 'cockpit$1').replace(/Itachi/g, 'Cockpit').replace(/itachi/g, 'cockpit');
  return t.replace(/NEMESIS/g, 'Jarvis').replace(/src\/nemesis/g, 'src/features').replace(/(['"/])nemesis\//g, '$1features/').replace(/cockpit\.nemesis/g, 'cockpit.features');
}

function walk(dir, base = '') { return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir, path.join(base, e.name)) : [path.join(base, e.name).split(path.sep).join('/')])); }
const out = new Map();
for (const f of walk(path.join(from, 'src'))) {
  if (LEFT_OUT.test(f)) continue;
  const file = path.join(from, 'src', f); const dest = `page/src/${f.replace(/^nemesis\//, 'features/')}`;
  if (!/\.(ts|txt)$/.test(f)) { out.set(dest, fs.readFileSync(file)); continue; }
  let s = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  for (const [a, b] of PATCHES[`src/${f}`] || []) { if (s.split(a).length !== 2) throw new Error(`${f}: not found once: ${a}`); s = s.replace(a, () => b); }
  if (f === 'engine/shaders.ts') s = plainEye(s);
  out.set(dest, f.endsWith('.txt') ? s : rename(f, s));
}
// Only its own files, and only this PC's link to talk to.
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:*; base-uri 'none'; form-action 'none'";
const html = rename('index.html', fs.readFileSync(path.join(from, 'index.html'), 'utf8').replace(/\r\n/g, '\n'));
if (html.split('<!--csp-->').length !== 2) throw new Error('index.html: no place for the content policy');
out.set('page/index.html', html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`));
out.set('page/public/cues.json', fs.readFileSync(path.join(from, '../assets/cues.json')));
for (const n of SHELL) out.set(`shell/${n}.ts`, rename(n, readOnly(n, fs.readFileSync(path.join(from, 'electron', `${n}.ts`), 'utf8').replace(/\r\n/g, '\n'))));

const left = [...out].filter(([f, s]) => typeof s === 'string' && !f.endsWith('.txt') && /itachi|sharingan|শারিঙ্গান/i.test(s)).map(([f]) => f);
if (left.length) { console.error('a name is left in:', left.join(', ')); process.exit(1); }
for (const d of ['page/src', 'page/public', 'shell']) fs.rmSync(path.join(to, d), { recursive: true, force: true });
for (const [f, s] of out) { const p = path.join(to, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }
console.log(`${out.size} files in src/cockpit`);
