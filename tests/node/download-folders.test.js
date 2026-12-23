// QA-SEC-02 (23 Dec 2026): main tells the engine where downloads land (JARVIS_DOWNLOAD_FOLDERS), so a file
// read from there counts as outside content for the taint gate (jarvis-voice taint.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ENV, downloadFolders, addDownloadFolders } = require('../../electron/services/download-folders');

const fakeElectron = (downloads) => ({ app: { getPath: (name) => (name === 'downloads' ? downloads : '') } });

test('the system Downloads folder and the Jarvis Browser folder are listed, once each', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-secdl-'));
  try {
    const sys = path.join(os.tmpdir(), 'Moved Downloads');
    const mine = path.join(os.tmpdir(), 'JB saves');
    fs.writeFileSync(path.join(dir, 'browser_settings.json'), JSON.stringify({ downloadsDir: mine }));
    assert.deepEqual(downloadFolders({ userDataDir: dir, electron: fakeElectron(sys) }), [sys, mine]);
    fs.writeFileSync(path.join(dir, 'browser_settings.json'), JSON.stringify({ downloadsDir: sys }));
    assert.deepEqual(downloadFolders({ userDataDir: dir, electron: fakeElectron(sys) }), [sys]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('relative paths, empty values and a broken electron are left out; env gets JSON only when there is a folder', () => {
  assert.deepEqual(downloadFolders({ electron: fakeElectron('relative/dl'), extra: ['', 5, 'x'] }), []);
  assert.deepEqual(downloadFolders({ electron: { app: { getPath: () => { throw new Error('no'); } } } }), []);
  const env = {};
  assert.deepEqual(addDownloadFolders(env, { electron: fakeElectron('') }), []);
  assert.equal(ENV in env, false);
  const abs = path.join(os.tmpdir(), 'dl');
  addDownloadFolders(env, { electron: fakeElectron(abs) });
  assert.deepEqual(JSON.parse(env[ENV]), [abs]);
});

test('the engine start passes the list (voice-beta-manager)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  assert.match(src, /require\('\.\/download-folders'\)\.addDownloadFolders\(env/);
});
