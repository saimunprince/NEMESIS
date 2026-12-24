'use strict';
// Clean-room black-box tests for electron/services/media-browser.js (docs/cleanroom/services-b.md, section 8).
// The finder (network) is replaced by a fake; the browser and media control are injected; playerctl is a fake `run`.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const finderPath = require.resolve(path.join(servicesDir, 'media-finder'));
const realFinder = require(finderPath);
let nextFind = null;
const finderOpts = [];
require.cache[finderPath].exports = {
  ...realFinder,
  createMediaFinder: (opts) => { finderOpts.push(opts); return { find: async (req) => nextFind(req) }; },
};
const handles = new Map();
const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain: { handle: (c, fn) => handles.set(c, fn) }, shell: { openExternal: async () => {} } } };

const { createMediaBrowser, runMediaControl, runMediaControlLinux, buildSmtcScript } = require('../../electron/services/media-browser');

const item = (n, extra = {}) => ({
  title: `Song ${n}`, channel: `Channel ${n}`, platform: 'youtube', duration: '3:2' + n, published: '1 day ago', live: false,
  pageUrl: `https://www.youtube.com/watch?v=abcdefghij${n}`, ...extra,
});
const silent = { warn: () => {} };

function browser({ locked = false, control } = {}) {
  const opened = [];
  const controlCalls = [];
  const b = createMediaBrowser({
    isFaceLocked: () => locked,
    fetchImpl: 'FETCH',
    openExternal: async (url) => { opened.push(url); },
    mediaControl: async (action, hint) => { controlCalls.push([action, hint]); return control ? control(action, hint) : { ok: true, action }; },
    log: silent,
  });
  return { b, opened, controlCalls };
}

test('buildSmtcScript: only the five actions; the hint goes in as base64 of at most 200 characters', () => {
  assert.throws(() => buildSmtcScript('stop'), /Unknown media action "stop"/);
  const hint = `Kesariya ${'x'.repeat(300)}`;
  const script = buildSmtcScript('pause', hint);
  assert.ok(script.includes("'pause'"));
  assert.ok(script.includes(Buffer.from(hint.slice(0, 200), 'utf8').toString('base64')));
  assert.ok(!script.includes('Kesariya'), 'outside text never appears as script text');
  assert.ok(!script.includes('__ACTION__') && !script.includes('__HINT__'));
  for (const a of ['pause', 'resume', 'next', 'previous', 'quiet']) assert.doesNotThrow(() => buildSmtcScript(a));
});

test('play: the finder gets a clean request; the media is quieted first, then the page opens; the answer', async () => {
  const { b, opened, controlCalls } = browser();
  assert.deepEqual(finderOpts.at(-1), { fetchImpl: 'FETCH' });
  let asked = null;
  nextFind = (req) => { asked = req; return { mode: 'latest', notice: 'note', items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => item(n)) }; };
  const r = await b.play({ query: 'arijit', mode: 'latest', url: 5, platform: 'youtube', extra: 'x' });
  assert.deepEqual(asked, { query: 'arijit', mode: 'latest', url: '', platform: 'youtube', related: false });
  assert.deepEqual(controlCalls, [['quiet', undefined]]);
  assert.deepEqual(opened, [item(1).pageUrl]);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'latest');
  assert.equal(r.query, 'arijit');
  assert.equal(r.notice, 'note');
  assert.deepEqual(r.playing, { title: 'Song 1', channel: 'Channel 1', platform: realFinder.PLATFORM_NAMES.youtube || 'youtube', duration: '3:21', published: '1 day ago', live: false });
  assert.equal(r.list.length, 7);
  assert.deepEqual(r.list[6].n, 7);
  assert.equal(r.list[0].title, 'Song 1');

  nextFind = () => ({ mode: 'song', items: [item(9)] });
  const one = await b.play({});
  assert.equal(one.query, 'Song 9', 'no query: the title names it');
  assert.equal(one.notice, '');
  assert.deepEqual(one.list, []);
});

test('play refusals: locked, search errors, a link that may not open, a browser that fails', async () => {
  const locked = browser({ locked: true });
  assert.deepEqual(await locked.b.play({ query: 'x' }), { ok: false, code: 'LOCKED', error: 'Jarvis is locked right now.' });

  const { b } = browser();
  nextFind = () => { throw new Error('ENOTFOUND'); };
  assert.deepEqual(await b.play({ query: 'x' }), { ok: false, code: 'SEARCH_FAILED', error: 'Could not reach YouTube right now (ENOTFOUND). Check the internet connection.' });
  nextFind = () => { throw Object.assign(new Error('Nothing found for that.'), { code: 'NO_RESULTS' }); };
  assert.deepEqual(await b.play({ query: 'x' }), { ok: false, code: 'NO_RESULTS', error: 'Nothing found for that.' });
  nextFind = () => ({ mode: 'song', items: [item(1, { pageUrl: 'file:///C:/evil.exe' })] });
  assert.deepEqual(await b.play({ query: 'x' }), { ok: false, code: 'UNSUPPORTED_LINK', error: 'This video link cannot be opened.' });

  const failing = createMediaBrowser({ openExternal: async () => { throw new Error('no browser'); }, mediaControl: async () => ({ ok: false, reason: 'unsupported' }), log: silent });
  nextFind = () => ({ mode: 'song', items: [item(1)] });
  assert.deepEqual(await failing.play({ query: 'x' }), { ok: false, code: 'BROWSER_FAILED', error: 'The browser did not open (no browser).' });
});

test('control: pick from the last list, or say there is none', async () => {
  const { b, opened } = browser();
  assert.deepEqual(await b.control({ action: 'pick', number: 1 }), { ok: false, code: 'NO_LIST', error: 'Nothing was searched yet.' });
  nextFind = () => ({ mode: 'latest', items: [item(1), item(2)] });
  await b.play({ query: 'q' });
  assert.deepEqual(await b.control({ action: 'PICK', number: '9' }), { ok: false, code: 'NO_LIST', error: 'There is no number 9 in the last list.' });
  const r = await b.control({ action: 'pick', number: 2.7 });
  assert.equal(r.ok, true);
  assert.equal(r.result, 'Opened it in their browser.');
  assert.equal(r.playing.title, 'Song 2');
  assert.equal(opened.at(-1), item(2).pageUrl);
  const locked = browser({ locked: true });
  assert.equal((await locked.b.control({ action: 'pick', number: 1 })).code, 'LOCKED');
});

test('control: playback words, the hint is the last title, and every answer text', async () => {
  const replies = { pause: { ok: true }, resume: { ok: true, title: 'T' }, next: { ok: true, title: 'New one' }, previous: { ok: true } };
  const { b, controlCalls } = browser({ control: (action) => ({ action, ...replies[action] }) });
  nextFind = () => ({ mode: 'song', items: [item(3)] });
  await b.play({ query: 'q' });
  assert.deepEqual(await b.control({ action: 'stop' }), { ok: true, result: 'Paused.' });
  assert.deepEqual(controlCalls.at(-1), ['pause', 'Song 3']);
  assert.deepEqual(await b.control({ action: 'close' }), { ok: true, result: 'Paused.' });
  assert.deepEqual(await b.control({ action: 'resume' }), { ok: true, result: 'Playing again.', playing: { title: 'T' } });
  assert.deepEqual(await b.control({ action: 'next' }), { ok: true, result: 'Skipped to the next video.', playing: { title: 'New one' } });
  await b.control({ action: 'previous' });
  assert.deepEqual(controlCalls.at(-1), ['previous', 'New one'], 'the new title from "next" is the next hint');
  assert.deepEqual(await b.control({ action: 'previous' }), { ok: true, result: 'Went back.' });
  assert.deepEqual(await b.control({ action: 'louder' }), { ok: false, code: 'BAD_ACTION', error: 'Unknown action "louder".' });
  assert.deepEqual(await b.control({}), { ok: false, code: 'BAD_ACTION', error: 'Unknown action "".' });

  const already = browser({ control: (action) => ({ ok: true, action, already: action === 'pause' ? 'paused' : 'playing', title: 'X'.repeat(300) }) });
  assert.deepEqual(await already.b.control({ action: 'pause' }), { ok: true, result: 'It was already paused.' });
  const playing = await already.b.control({ action: 'resume' });
  assert.equal(playing.result, 'It is already playing.');
  assert.equal(playing.playing.title.length, 200);
});

test('control failures: nothing playing, unsupported (per system), any other failure', async () => {
  const none = browser({ control: () => ({ ok: false, reason: 'none' }) });
  assert.deepEqual(await none.b.control({ action: 'pause' }), { ok: false, code: 'NOTHING_PLAYING', error: 'Nothing is playing in the browser right now.' });
  const other = browser({ control: () => ({ ok: false, reason: 'timeout' }) });
  assert.deepEqual(await other.b.control({ action: 'next' }), { ok: false, code: 'CONTROL_FAILED', error: 'The browser did not take the command. They can use the play/pause button there.' });
  const unsupported = browser({ control: () => ({ ok: false, reason: 'unsupported' }) });
  const real = process.platform;
  try {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    assert.deepEqual(await unsupported.b.control({ action: 'resume' }), { ok: false, code: 'UNSUPPORTED', error: 'Media control needs the `playerctl` program, which is not installed on this PC.' });
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    assert.deepEqual(await unsupported.b.control({ action: 'resume' }), { ok: false, code: 'UNSUPPORTED', error: 'Media control works on Windows and Linux only.' });
    assert.deepEqual(await runMediaControl('pause', 'x'), { ok: false, action: 'pause', reason: 'unsupported' }, 'macOS: no media control');
  } finally {
    Object.defineProperty(process, 'platform', { value: real });
  }
});

test('Linux playerctl: missing, quiet, none, pick by title, already paused, next waits for the new title', async () => {
  const fakeRun = (players, { missing = false, failVerb = false } = {}) => {
    const seen = [];
    const run = (file, args, opts, cb) => {
      seen.push(args.join(' '));
      assert.equal(file, 'playerctl');
      assert.equal(opts.timeout, 4000);
      if (missing) { cb(Object.assign(new Error('nope'), { code: 'ENOENT' }), ''); return; }
      if (args[0] === '--list-all') { cb(null, Object.keys(players).join('\n') + '\n'); return; }
      const p = players[args[1]];
      if (args[2] === 'status') { cb(null, `${p.status}\n`); return; }
      if (args[2] === 'metadata') { const t = p.titles.length > 1 ? p.titles.shift() : p.titles[0]; cb(null, `${t}\n`); return; }
      if (failVerb) { cb(Object.assign(new Error('x'), { code: 1 }), ''); return; }
      cb(null, '');
    };
    return { run, seen };
  };
  assert.deepEqual(await runMediaControlLinux('pause', '', fakeRun({}, { missing: true }).run), { ok: false, action: 'pause', reason: 'unsupported', error: 'playerctl is not installed' });
  assert.deepEqual(await runMediaControlLinux('dance', ''), { ok: false, action: 'dance', reason: 'error', error: 'Unknown media action "dance"' });
  assert.deepEqual(await runMediaControlLinux('pause', '', fakeRun({}).run), { ok: false, action: 'pause', reason: 'none' });

  const q = fakeRun({ firefox: { status: 'Playing', titles: ['A'] }, vlc: { status: 'Paused', titles: ['B'] }, spotify: { status: 'Playing', titles: ['C'] } });
  assert.deepEqual(await runMediaControlLinux('quiet', '', q.run), { ok: true, action: 'quiet', paused: 2 });
  assert.ok(q.seen.includes('-p firefox pause') && q.seen.includes('-p spotify pause') && !q.seen.includes('-p vlc pause'));

  const byHint = fakeRun({ firefox: { status: 'Playing', titles: ['Other'] }, chromium: { status: 'Paused', titles: ['Kesariya - Official'] } });
  assert.deepEqual(await runMediaControlLinux('pause', 'kesariya', byHint.run), { ok: true, action: 'pause', already: 'paused', title: 'Kesariya - Official', app: 'chromium' });

  const resume = fakeRun({ mpv: { status: 'Playing', titles: ['Now'] } });
  assert.deepEqual(await runMediaControlLinux('resume', '', resume.run), { ok: true, action: 'resume', already: 'playing', title: 'Now', app: 'mpv' });

  const next = fakeRun({ mpv: { status: 'Playing', titles: ['Old', 'Old', 'Fresh'] } });
  assert.deepEqual(await runMediaControlLinux('next', '', next.run), { ok: true, action: 'next', title: 'Fresh', app: 'mpv' });
  assert.ok(next.seen.includes('-p mpv next'));

  const refused = fakeRun({ mpv: { status: 'Paused', titles: ['X'] } }, { failVerb: true });
  assert.deepEqual(await runMediaControlLinux('resume', '', refused.run), { ok: false, action: 'resume', reason: 'error', error: 'the player did not take the command' });
});

test('register: the two IPC channels, with a missing argument read as {}', async () => {
  const { b } = browser({ control: (action) => ({ ok: true, action }) });
  b.register();
  assert.ok(handles.has('media:play') && handles.has('media:control'));
  assert.deepEqual(await handles.get('media:control')({}, null), { ok: false, code: 'BAD_ACTION', error: 'Unknown action "".' });
  nextFind = () => ({ mode: 'song', items: [item(4)] });
  assert.equal((await handles.get('media:play')({}, undefined)).ok, true);
});
