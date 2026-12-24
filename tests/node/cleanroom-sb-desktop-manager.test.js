'use strict';
// Clean-room black-box tests for electron/services/desktop-manager.js (docs/cleanroom/services-b.md, section 9).
// Electron, the lock registry, the capture helpers and the screenshot package are stand-ins; no screen is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const handlers = new Map();

// The OS is read when the module loads: this file tests the Windows / macOS path.
const platform = require('../../electron/platform');
const realCurrent = platform.current;
platform.current = () => ({ ...realCurrent(), os: 'windows' });

function fakeImage(width, height, log) {
  return {
    getSize: () => ({ width, height }),
    resize: ({ width: w, height: h }) => { log.push(['resize', w, h]); return fakeImage(w, h, log); },
    toJPEG: (q) => { log.push(['jpeg', q]); return Buffer.from(`jpeg${width}x${height}`); },
    toPNG: () => Buffer.from('png'),
  };
}
const imageLog = [];
let nextImage = { width: 2560, height: 1440 };
const displays = [
  { id: 11, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 22, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
];
let capturerSources = [];
const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    nativeImage: { createFromBuffer: () => fakeImage(nextImage.width, nextImage.height, imageLog) },
    desktopCapturer: { getSources: async (opts) => { capturerSources.asked = opts; return capturerSources; } },
    screen: { getPrimaryDisplay: () => displays[0], getAllDisplays: () => displays },
  },
};
let locked = false;
const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => locked }), getAwarenessManager: () => null } };
const sdPath = require.resolve('screenshot-desktop', { paths: [servicesDir] });
require.cache[sdPath] = { id: sdPath, filename: sdPath, loaded: true, exports: Object.assign(async () => { throw new Error('no screenshot-desktop here'); }, { listDisplays: async () => [] }) };

const screenShots = require('../../electron/services/screen-shots');
const lookSign = require('../../electron/services/look-sign');
const flashed = [];
const fakeSign = { beforeCapture: async () => {}, flash: (ids) => { flashed.push(ids); return ids; } };
lookSign.getLookSign = () => fakeSign;
const permissions = require('../../electron/platform/permissions');
let denial = null;
permissions.permissionGate = (cap, what) => (denial ? { ...denial, cap, what } : null);
const areaSelect = require('../../electron/services/area-select');
const areaCalls = [];
areaSelect.takeArea = (area) => { areaCalls.push(area); return { success: true, from: 'area' }; };

const { registerDesktopHandlers, pickScreenSource } = require('../../electron/services/desktop-manager');
platform.current = realCurrent;

const quietly = async (fn) => {
  const { log, warn, error } = console;
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; console.error = error; }
};

test('pickScreenSource: a valid index, else the primary screen, else the first', () => {
  const s = [{ display_id: '7' }, { display_id: '8' }, { display_id: '9' }];
  assert.equal(pickScreenSource(s, 2, '8'), s[2]);
  assert.equal(pickScreenSource(s, undefined, '8'), s[1]);
  assert.equal(pickScreenSource(s, 5, 9), s[2]);
  assert.equal(pickScreenSource(s, -1, ''), s[0]);
  assert.equal(pickScreenSource(s, 1.5, 'nope'), s[0]);
  assert.equal(pickScreenSource(null, 0, '7'), undefined);
});

test('registration: one channel; locked and permission refusals come first; an area is handed over as is', async () => {
  await quietly(() => registerDesktopHandlers());
  assert.ok(handlers.has('desktop-screenshot'));
  const shot = (args) => quietly(() => handlers.get('desktop-screenshot')({}, args));

  locked = true;
  assert.deepEqual(await shot({}), { success: false, code: 'LOCKED', error: screenShots.LOCKED });
  locked = false;
  denial = { errorMessage: 'Allow Screen Recording first.' };
  assert.deepEqual(await shot({}), { success: false, code: 'PERMISSION_DENIED', error: 'Allow Screen Recording first.' });
  denial = null;
  assert.deepEqual(await shot({ area: 'bogus' }), { success: true, from: 'area' });
  assert.deepEqual(areaCalls, ['bogus'], 'any area, even a malformed one, goes to the area picture');
});

test('the every-screen picture is the answer when it works, with the screen asked for', async () => {
  const seen = [];
  screenShots.captureScreens = async (deps, opts) => { seen.push({ keys: Object.keys(deps).sort(), opts }); return { success: true, note: 'all 2 screens' }; };
  const r = await quietly(() => handlers.get('desktop-screenshot')({}, { screen: 2, displayId: 1 }));
  assert.deepEqual(r, { success: true, note: 'all 2 screens' });
  assert.deepEqual(seen[0].opts, { screen: 2, displayId: 1 });
  assert.deepEqual(seen[0].keys, ['desktopCapturer', 'focus', 'isLocked', 'lookSign', 'nativeImage', 'screen']);
});

test('fallback: the system capturer, scaled to 1280 wide, JPEG 50, the sign on that screen, and the one-screen note', async () => {
  screenShots.captureScreens = async () => { throw new Error('broken'); };
  screenShots.privacyRefusal = async () => null;
  capturerSources = [
    { display_id: '22', thumbnail: { toPNG: () => Buffer.from('second') } },
    { display_id: '11', thumbnail: { toPNG: () => Buffer.from('primary') } },
  ];
  imageLog.length = 0;
  flashed.length = 0;
  nextImage = { width: 2560, height: 1440 };
  const r = await quietly(() => handlers.get('desktop-screenshot')({}, {}));
  assert.deepEqual(capturerSources.asked, { types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
  assert.equal(r.success, true);
  assert.equal(r.mimeType, 'image/jpeg');
  assert.deepEqual(r.resolution, { width: 1280, height: 720 });
  assert.equal(Buffer.from(r.data, 'base64').toString(), 'jpeg1280x720');
  assert.deepEqual(imageLog, [['resize', 1280, 720], ['jpeg', 50]]);
  assert.equal(r.note, 'It shows only one screen; the other screens could not be read this time.');
  assert.deepEqual(flashed, [[11]], 'the primary screen is the one pictured');

  nextImage = { width: 1024, height: 768 };
  imageLog.length = 0;
  const small = await quietly(() => handlers.get('desktop-screenshot')({}, { displayId: 1 }));
  assert.deepEqual(small.resolution, { width: 1024, height: 768 });
  assert.deepEqual(imageLog, [['jpeg', 50]], 'not wider than 1280: no resize');
  assert.deepEqual(flashed.at(-1), [22]);
});

test('fallback refusals: a private window, and every method failing', async () => {
  screenShots.captureScreens = async () => { throw new Error('broken'); };
  screenShots.privacyRefusal = async () => ({ success: false, code: 'PRIVATE_WINDOW', error: screenShots.PRIVATE });
  assert.deepEqual(await quietly(() => handlers.get('desktop-screenshot')({}, {})), { success: false, code: 'PRIVATE_WINDOW', error: screenShots.PRIVATE });
  screenShots.privacyRefusal = async () => null;
  capturerSources = [];
  const r = await quietly(() => handlers.get('desktop-screenshot')({}, {}));
  assert.deepEqual(r, { success: false, error: 'Screenshot failed: All capture methods exhausted. Last error: No screen sources found from desktopCapturer' });
});

test('a null argument is "no options": the fallback capturer still answers (owner finding 4)', async () => {
  screenShots.captureScreens = async () => { throw new Error('broken'); };
  screenShots.privacyRefusal = async () => null;
  capturerSources = [{ display_id: '11', thumbnail: { toPNG: () => Buffer.from('primary') } }];
  nextImage = { width: 1024, height: 768 };
  const r = await quietly(() => handlers.get('desktop-screenshot')({}, null));
  assert.equal(r.success, true, JSON.stringify(r));
});
