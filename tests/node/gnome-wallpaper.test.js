'use strict';
// The living wallpaper on GNOME (electron/platform/gnome-wallpaper.js and the shell extension in
// extensions/gnome-wallpaper). Everything runs against a temporary HOME and fake programs: the
// real ~/.local/share/gnome-shell is never touched and no extension is enabled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const gw = require('../../electron/platform/gnome-wallpaper');
const { describe } = require('../../electron/platform');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'extensions', 'gnome-wallpaper');

const dirs = [];
const tmp = (label) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-gnome-wall-${label}-`));
  dirs.push(dir);
  return dir;
};
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/** A folder with a fake executable `gnome-extensions`, for PATH. */
function binWithTool() {
  const bin = tmp('bin');
  const tool = path.join(bin, 'gnome-extensions');
  fs.writeFileSync(tool, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(tool, 0o755);
  return bin;
}

/** A fake runner: answers from a table of handlers, records every call. */
function fakeRun(handlers) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = `${cmd} ${args.slice(0, 2).join(' ')}`;
    for (const [prefix, fn] of Object.entries(handlers)) if (key.startsWith(prefix)) return fn(args);
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  return { run, calls };
}

const INFO_ACTIVE = { code: 0, stdout: `${gw.UUID}\n  Name: Jarvis Living Wallpaper\n  Enabled: Yes\n  State: ACTIVE\n`, stderr: '' };
const INFO_UNKNOWN = { code: 2, stdout: '', stderr: `Extension “${gw.UUID}” doesn't exist\n` };

test('supported on GNOME (Wayland or X11) with gnome-extensions, with a reason otherwise', () => {
  const PATH = binWithTool();
  const gnome = (session, desktop = 'ubuntu:GNOME') => describe({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: session, XDG_CURRENT_DESKTOP: desktop } });
  assert.deepEqual(gw.supportInfo({ desc: gnome('wayland'), env: { PATH } }), { supported: true, reason: '' });
  assert.equal(gw.supportInfo({ desc: gnome('x11', 'GNOME'), env: { PATH } }).supported, true);
  assert.equal(gw.supportInfo({ desc: gnome('wayland', 'KDE'), env: { PATH } }).reason, 'not-gnome');
  assert.equal(gw.supportInfo({ desc: gnome('wayland', 'GNOME-Flashback:GNOME') , env: { PATH } }).supported, true);
  assert.equal(gw.supportInfo({ desc: gnome('wayland'), env: { PATH: tmp('empty') } }).reason, 'no-tool');
  assert.equal(gw.supportInfo({ desc: gnome('tty'), env: { PATH } }).reason, 'no-session');
  assert.equal(gw.supportInfo({ desc: describe({ platform: 'win32', env: {} }), env: { PATH } }).reason, 'not-linux');
  assert.equal(gw.supportInfo({ desc: describe({ platform: 'darwin', env: {} }), env: { PATH } }).reason, 'not-linux');
});

test('install copies the extension into a temp HOME once, honouring XDG_DATA_HOME', () => {
  const home = tmp('home');
  const first = gw.installFiles({ source: EXT, env: {}, home });
  assert.equal(first.ok, true);
  assert.equal(first.copied, true);
  assert.equal(first.dir, path.join(home, '.local', 'share', 'gnome-shell', 'extensions', gw.UUID));
  for (const f of gw.FILES) assert.deepEqual(fs.readFileSync(path.join(first.dir, f)), fs.readFileSync(path.join(EXT, f)));
  // Same files: nothing to copy.
  assert.equal(gw.installFiles({ source: EXT, env: {}, home }).copied, false);
  // A changed file (an update of Jarvis) is copied again.
  fs.writeFileSync(path.join(first.dir, 'extension.js'), '// old');
  assert.equal(gw.installFiles({ source: EXT, env: {}, home }).copied, true);

  const data = tmp('data');
  const viaXdg = gw.installFiles({ source: EXT, env: { XDG_DATA_HOME: data }, home });
  assert.equal(viaXdg.dir, path.join(data, 'gnome-shell', 'extensions', gw.UUID));
  assert.equal(gw.installFiles({ source: null, env: {}, home }).ok, false);
});

test('gnome-extensions info is read into a plain state', () => {
  const s = (info, installed = true) => gw.stateFromInfo(info, { installed }).state;
  assert.equal(s(INFO_ACTIVE), 'active');
  assert.equal(s({ code: 0, stdout: '  Enabled: Yes\n  State: ENABLED\n', stderr: '' }), 'active');
  assert.equal(s(INFO_UNKNOWN, true), 'needs-logout');
  assert.equal(s(INFO_UNKNOWN, false), 'not-installed');
  assert.equal(s({ code: 0, stdout: '  Enabled: No\n  State: INACTIVE\n', stderr: '' }), 'disabled');
  assert.equal(s({ code: 0, stdout: '  Enabled: Yes\n  State: ERROR\n', stderr: '' }), 'error');
  assert.equal(gw.stateFromInfo({ code: 0, stdout: '  State: OUT OF DATE\n', stderr: '' }, { installed: true }).detail, 'out-of-date');
});

test('enable: gnome-extensions first; a shell that does not know it yet gets it through gsettings', async () => {
  const ok = fakeRun({ 'gnome-extensions enable': () => ({ code: 0, stdout: '', stderr: '' }) });
  assert.deepEqual(await gw.enable({ run: ok.run }), { ok: true, via: 'gnome-extensions' });
  assert.equal(ok.calls.length, 1);

  const fallback = fakeRun({
    'gnome-extensions enable': () => ({ code: 2, stdout: '', stderr: 'doesn\'t exist' }),
    'gsettings get org.gnome.shell': (args) => ({ code: 0, stdout: args[2] === 'enabled-extensions' ? "['ding@rastersoft.com']\n" : `['${gw.UUID}']\n`, stderr: '' }),
    'gsettings set org.gnome.shell': () => ({ code: 0, stdout: '', stderr: '' }),
  });
  assert.deepEqual(await gw.enable({ run: fallback.run }), { ok: true, via: 'gsettings' });
  const sets = fallback.calls.filter((c) => c[1] === 'set');
  assert.deepEqual(sets[0], ['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', `['ding@rastersoft.com', '${gw.UUID}']`]);
  assert.deepEqual(sets[1], ['gsettings', 'set', 'org.gnome.shell', 'disabled-extensions', '[]']);
  assert.deepEqual(gw.parseStrv('@as []'), []);
});

test('prepare: first time copies, enables and says log out; once active it only checks', async () => {
  const home = tmp('home');
  let shellKnows = false;
  const fake = fakeRun({
    'gnome-extensions info': () => (shellKnows ? INFO_ACTIVE : INFO_UNKNOWN),
    'gnome-extensions enable': () => ({ code: shellKnows ? 0 : 2, stdout: '', stderr: '' }),
    'gsettings get org.gnome.shell': () => ({ code: 0, stdout: '@as []\n', stderr: '' }),
    'gsettings set org.gnome.shell': () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const first = await gw.prepare({ source: EXT, run: fake.run, env: {}, home });
  assert.equal(first.state, 'needs-logout');
  assert.equal(first.copied, true);
  assert.ok(fake.calls.some((c) => c.join(' ').startsWith('gsettings set org.gnome.shell enabled-extensions')));
  // Never a logout or a shell restart.
  assert.equal(fake.calls.some((c) => /logout|log-out|restart|--replace|killall/.test(c.join(' '))), false);

  // After the login.
  shellKnows = true;
  fake.calls.length = 0;
  const later = await gw.prepare({ source: EXT, run: fake.run, env: {}, home });
  assert.equal(later.state, 'active');
  assert.deepEqual(fake.calls, [['gnome-extensions', 'info', gw.UUID]]);
});

test('the extension\'s state file says whether it holds this window', async () => {
  const runtime = tmp('run');
  const env = { XDG_RUNTIME_DIR: runtime };
  assert.equal(gw.stateFile({ env }), path.join(runtime, 'jarvis-wallpaper', 'state.json'));
  assert.equal(await gw.waitAttached({ env, timeoutMs: 30, everyMs: 10 }), false);
  fs.mkdirSync(path.dirname(gw.stateFile({ env })), { recursive: true });
  fs.writeFileSync(gw.stateFile({ env }), JSON.stringify({ attached: true, pid: 4242, at: 2000 }));
  assert.equal(gw.isAttached(gw.readAttached({ env }), { pid: 4242, since: 1000 }), true);
  assert.equal(gw.isAttached(gw.readAttached({ env }), { pid: 99, since: 1000 }), false, 'another process\'s window');
  assert.equal(gw.isAttached(gw.readAttached({ env }), { pid: 4242, since: 3000 }), false, 'an old file');
  assert.equal(await gw.waitAttached({ env, pid: 4242, since: 1000, timeoutMs: 30, everyMs: 10 }), true);
});

test('the extension: metadata for GNOME 45 to 50, the same uuid and window title, valid ESM', () => {
  const meta = JSON.parse(fs.readFileSync(path.join(EXT, 'metadata.json'), 'utf8'));
  assert.equal(meta.uuid, gw.UUID);
  assert.deepEqual(meta['shell-version'], ['45', '46', '47', '48', '49', '50']);
  const source = fs.readFileSync(path.join(EXT, 'extension.js'), 'utf8');
  assert.match(source, new RegExp(`const WALLPAPER_TITLE = '${gw.WINDOW_TITLE}';`));
  assert.match(source, /export default class \w+ extends Extension/);
  // No network, no subprocesses.
  assert.doesNotMatch(source, /Soup|Gio\.Socket|spawn|subprocess/i);
  // Parse it as an ES module (node --check on an .mjs copy; the gi:// imports are not resolved).
  const copy = path.join(tmp('esm'), 'extension.mjs');
  fs.copyFileSync(path.join(EXT, 'extension.js'), copy);
  execFileSync(process.execPath, ['--check', copy]);
  assert.equal(gw.sourceDir({ resourcesPath: '', appPath: ROOT }), EXT);
});

test('packaging ships the extension beside the app (resources/gnome-wallpaper)', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /- from: extensions\/gnome-wallpaper\r?\n\s+to: gnome-wallpaper/);
});
