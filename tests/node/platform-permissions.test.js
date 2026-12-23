'use strict';
// The system privacy permissions (electron/platform/permissions.js, adapters/macos/permissions.js;
// docs/MACOS_SUPPORT.md section 4, work list step 5): read, ask, open the settings page, and the
// gates that turn the three fake successes (EL-13, EL-11 screenshot of the wallpaper only; EL-06
// key and pointer calls that do nothing) into PERMISSION_DENIED. Every macOS answer here comes from
// a fake systemPreferences: nothing was run on a Mac, and nothing here asks a real system.
const test = require('node:test');
const assert = require('node:assert/strict');

const { invoke, electronStub } = require('./_ipc-electron-stub');
const { describe: describePc } = require('../../electron/platform');
const { problems } = require('../../electron/platform/contract');
const { createPermissions, IDS, LABELS, CAPABILITY } = require('../../electron/platform/permissions');
const macAdapter = require('../../electron/platform/adapters/macos/permissions');
const { RULES } = require('../../electron/platform/capabilities');
const { probeMacPermissions } = require('../../electron/platform/probes/macos');

const MAC = describePc({ platform: 'darwin', arch: 'arm64', env: {} });
const WIN = describePc({ platform: 'win32', arch: 'x64', env: {} });
const LINUX = describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' } });

/** A fake systemPreferences: media states, Accessibility trust, and what askForMediaAccess turns a state into. */
function fakePrefs({ media = {}, trusted = false, askGrants = {} } = {}) {
  const calls = [];
  const state = { media: { microphone: 'not-determined', camera: 'not-determined', screen: 'not-determined', ...media }, trusted };
  return {
    calls,
    state,
    getMediaAccessStatus(type) { calls.push(['status', type]); return state.media[type]; },
    isTrustedAccessibilityClient(prompt) { calls.push(['trusted', prompt]); return state.trusted; },
    async askForMediaAccess(type) {
      calls.push(['ask', type]);
      if (askGrants[type] && state.media[type] === 'not-determined') state.media[type] = 'granted';
      return state.media[type] === 'granted';
    },
  };
}

function macPermissions(opts = {}) {
  const prefs = opts.prefs || fakePrefs(opts);
  const opened = [];
  const listed = [];
  const capturer = opts.capturer || { getSources: async (o) => { listed.push(o); if (opts.screenGrantsOnList) prefs.state.media.screen = 'granted'; return []; } };
  const p = createPermissions({ desc: MAC, options: { systemPreferences: prefs, desktopCapturer: capturer, openExternal: async (u) => { opened.push(u); } } });
  return { p, prefs, opened, listed };
}

test('status reads every permission without asking; the result keeps the contract', () => {
  const { p, prefs } = macPermissions({ media: { microphone: 'granted', screen: 'denied' }, trusted: true });
  const r = p.status();
  assert.deepEqual(problems(r), []);
  assert.equal(r.success, true);
  assert.equal(r.capability, CAPABILITY);
  assert.equal(r.result.applies, true);
  assert.deepEqual(Object.keys(r.result.permissions).sort(), [...IDS].sort());
  assert.equal(r.result.permissions.microphone.state, 'granted');
  assert.equal(r.result.permissions.screen.state, 'denied');
  assert.equal(r.result.permissions.accessibility.state, 'granted');
  assert.equal(r.result.permissions.automation.state, 'cannot-check');
  assert.equal(r.result.permissions.automation.canAsk, false);
  assert.equal(r.result.permissions.screen.label, LABELS.screen);
  // Read only: no ask, and Accessibility read with false (true would open the prompt).
  assert.equal(prefs.calls.some((c) => c[0] === 'ask'), false);
  assert.ok(prefs.calls.filter((c) => c[0] === 'trusted').every((c) => c[1] === false));
});

test('Windows and Linux: the question does not apply, every gate is open, nothing can be asked', async () => {
  for (const desc of [WIN, LINUX]) {
    const p = createPermissions({ desc });
    assert.equal(p.applies, false);
    const s = p.status();
    assert.equal(s.success, true);
    assert.deepEqual(s.result, { applies: false, permissions: {} });
    for (const id of IDS) assert.equal(p.gate(id), null);
    const asked = await p.request('microphone');
    assert.equal(asked.errorCode, 'UNSUPPORTED_CAPABILITY');
    assert.deepEqual(problems(asked), []);
    assert.equal((await p.openSettings('screen')).errorCode, 'UNSUPPORTED_CAPABILITY');
  }
});

test('the gate: open when granted or unreadable, PERMISSION_DENIED with the fix otherwise (EL-13, EL-11, EL-06)', () => {
  for (const s of ['denied', 'not-determined', 'restricted']) {
    const { p } = macPermissions({ media: { screen: s } });
    const r = p.gate('screen', 'A screen picture');
    assert.equal(r.errorCode, 'PERMISSION_DENIED', s);
    assert.deepEqual(problems(r), [], s);
    assert.match(r.errorMessage, new RegExp(`A screen picture needs the macOS Screen Recording permission, which is not granted \\(${s}\\)`));
    assert.match(r.errorMessage, /Allow Jarvis in System Settings > Privacy & Security > Screen/);
    // Never asked: the app is not in System Settings' list yet, so the message points at Ask.
    assert.equal(/press Ask/.test(r.errorMessage), s === 'not-determined', s);
  }
  assert.equal(macPermissions({ media: { screen: 'granted' } }).p.gate('screen'), null);
  const off = macPermissions({ trusted: false }).p.gate('accessibility', 'Pressing a key');
  assert.equal(off.errorCode, 'PERMISSION_DENIED');
  assert.match(off.errorMessage, /Pressing a key needs the macOS Accessibility permission/);
  assert.equal(macPermissions({ trusted: true }).p.gate('accessibility'), null);
  // Not readable by apps (Automation), an unknown state, a broken systemPreferences: the call goes
  // ahead as before and shows its own result; the gate never invents a denial.
  assert.equal(macPermissions().p.gate('automation'), null);
  assert.equal(macPermissions({ media: { screen: 'weird' } }).p.gate('screen'), null);
  const broken = createPermissions({ desc: MAC, options: { systemPreferences: { getMediaAccessStatus() { throw new Error('x'); }, isTrustedAccessibilityClient() { throw new Error('x'); } } } });
  assert.equal(broken.gate('screen'), null);
  assert.equal(broken.gate('nonsense'), null);
});

test('a permission revoked while the app runs: the next gate reads it again and refuses', () => {
  const { p, prefs } = macPermissions({ media: { screen: 'granted' }, trusted: true });
  assert.equal(p.gate('screen'), null);
  assert.equal(p.gate('accessibility'), null);
  prefs.state.media.screen = 'denied';
  prefs.state.trusted = false;
  assert.equal(p.gate('screen').errorCode, 'PERMISSION_DENIED');
  assert.equal(p.gate('accessibility').errorCode, 'PERMISSION_DENIED');
});

test('request: microphone and camera through askForMediaAccess; success only when the read-back says granted', async () => {
  const { p, prefs } = macPermissions({ askGrants: { microphone: true } });
  const yes = await p.request('microphone');
  assert.equal(yes.success, true);
  assert.deepEqual(yes.result, { id: 'microphone', state: 'granted' });
  assert.deepEqual(problems(yes), []);
  assert.deepEqual(prefs.calls.filter((c) => c[0] === 'ask'), [['ask', 'microphone']]);
  const no = await p.request('camera');
  assert.equal(no.success, false);
  assert.equal(no.errorCode, 'PERMISSION_DENIED');
  assert.match(no.errorMessage, /Camera is not allowed \(not-determined\)\. Allow Jarvis in System Settings > Privacy & Security > Camera/);
});

test('request: Accessibility opens macOS\'s own prompt (true) and reads the trust back; Screen Recording lists screens once', async () => {
  const a = macPermissions();
  const r = await a.p.request('accessibility');
  assert.equal(r.errorCode, 'PERMISSION_DENIED');
  assert.ok(a.prefs.calls.some((c) => c[0] === 'trusted' && c[1] === true));
  a.prefs.state.trusted = true;
  assert.equal((await a.p.request('accessibility')).success, true);

  const s = macPermissions({ screenGrantsOnList: true });
  const shot = await s.p.request('screen');
  assert.equal(shot.success, true);
  assert.equal(s.listed.length, 1);
  assert.deepEqual(s.listed[0].types, ['screen']);
  // A capturer that throws is the same as no answer: the read-back decides.
  const t = macPermissions({ capturer: { getSources: async () => { throw new Error('no'); } } });
  assert.equal((await t.p.request('screen')).errorCode, 'PERMISSION_DENIED');
});

test('request: Automation and Input Monitoring cannot be asked for; unknown ids are refused before the adapter', async () => {
  const { p, prefs } = macPermissions();
  for (const id of ['automation', 'inputMonitoring']) {
    const r = await p.request(id);
    assert.equal(r.errorCode, 'PLATFORM_RESTRICTION', id);
    assert.match(r.errorMessage, /no way to ask/);
  }
  for (const bad of ['', 'Microphone', '__proto__', 'screen; rm -rf', null, 7]) {
    const r = await p.request(bad);
    assert.equal(r.errorCode, 'UNSUPPORTED_CAPABILITY', String(bad));
  }
  assert.equal(prefs.calls.some((c) => c[0] === 'ask'), false);
});

test('openSettings: one fixed System Settings URL per permission; nothing from the caller goes into it', async () => {
  const { p, opened } = macPermissions();
  for (const id of IDS) {
    const r = await p.openSettings(id);
    assert.equal(r.success, true, id);
  }
  assert.equal(opened.length, IDS.length);
  for (const u of opened) assert.match(u, /^x-apple\.systempreferences:com\.apple\.preference\.security\?Privacy_[A-Za-z]+$/);
  assert.ok(opened.includes(`${macAdapter.PANE_URL}Privacy_ScreenCapture`));
  assert.equal((await p.openSettings('../../etc')).errorCode, 'UNSUPPORTED_CAPABILITY');
  assert.equal(opened.length, IDS.length);
});

test('outside the running app (no systemPreferences): status fails with a reason, the gate stays open', () => {
  const p = createPermissions({ desc: MAC, options: { systemPreferences: { nothing: true } } });
  const s = p.status();
  assert.equal(s.success, false);
  assert.equal(s.errorCode, 'PLATFORM_RESTRICTION');
  assert.deepEqual(problems(s), []);
  assert.equal(p.gate('screen'), null);
});

test('capability permissions.os: Requires permission names what is missing; Implemented when all readable are granted; never Verified', () => {
  const missing = { macPermissions: probeMacPermissions({ desc: MAC, systemPreferences: fakePrefs({ media: { screen: 'denied' } }) }) };
  const r = RULES['permissions.os']({ desc: MAC, backends: missing });
  assert.equal(r.status, 'Requires permission');
  assert.match(r.reason, /screen/);
  assert.match(r.fix, /allow/i);
  const all = { macPermissions: probeMacPermissions({ desc: MAC, systemPreferences: fakePrefs({ media: { microphone: 'granted', camera: 'granted', screen: 'granted' }, trusted: true }) }) };
  assert.equal(RULES['permissions.os']({ desc: MAC, backends: all }).status, 'Implemented but not manually verified');
  assert.equal(RULES['permissions.os']({ desc: MAC, backends: null }).status, 'Implemented but not manually verified');
  assert.equal(RULES['permissions.os']({ desc: WIN }).status, 'Unsupported by platform');
  assert.equal(RULES['permissions.os']({ desc: LINUX }).status, 'Unsupported by platform');
  for (const d of [MAC, WIN, LINUX]) assert.notEqual(RULES['permissions.os']({ desc: d }).status, 'Verified');
});

// ─── IPC ─────────────────────────────────────────────────────────────────────

test('IPC: platform:permissions, -request and -settings pass a plain id only and answer in the page\'s shape', async () => {
  const { registerPlatformHandlers } = require('../../electron/main/ipc/platform-handlers');
  const { p, opened } = macPermissions({ askGrants: { microphone: true } });
  const asked = [];
  registerPlatformHandlers({
    liveCapabilities: () => ({}),
    permissions: () => ({ ...p, request: (id) => { asked.push(id); return p.request(id); } }),
  });
  const s = await invoke('platform:permissions');
  assert.equal(s.ok, true);
  assert.equal(s.applies, true);
  assert.equal(s.permissions.screen.state, 'not-determined');
  assert.deepEqual(await invoke('platform:permission-request', { id: 'microphone' }), { ok: true, id: 'microphone', state: 'granted' });
  const denied = await invoke('platform:permission-request', { id: 'camera' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'PERMISSION_DENIED');
  // Not a plain short word: the adapter is asked for '' and refuses it.
  for (const bad of [{ id: 'screen\nx' }, { id: { toString: () => 'screen' } }, 'screen', null]) {
    const r = await invoke('platform:permission-request', bad);
    assert.equal(r.code, 'UNSUPPORTED_CAPABILITY');
  }
  assert.deepEqual(asked.filter(Boolean), ['microphone', 'camera']);
  assert.equal((await invoke('platform:permission-settings', { id: 'accessibility' })).ok, true);
  assert.ok(opened.at(-1).endsWith('Privacy_Accessibility'));
  registerPlatformHandlers({ liveCapabilities: () => ({}), permissions: () => { throw new Error('boom'); } });
  assert.deepEqual(await invoke('platform:permissions'), { ok: false, code: 'PLATFORM_RESTRICTION', message: 'boom' });
});

// ─── The three fake successes ────────────────────────────────────────────────

test('EL-06: a quick key without Accessibility is refused with the reason; nothing is pressed', async () => {
  const { createQuickActions } = require('../../electron/services/quick-actions');
  const pressed = [];
  const { p } = macPermissions({ trusted: false });
  const actions = createQuickActions({
    os: () => 'macos', loadRobot: () => ({ keyTap: (k) => pressed.push(k) }), openExternal: async () => {}, permissionGate: (id, what) => p.gate(id, what),
  });
  const r = await actions.run({ action: 'key', id: 'mute' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'permission_denied');
  assert.match(r.message, /Accessibility/);
  assert.deepEqual(pressed, []);
  const granted = macPermissions({ trusted: true }).p;
  const ok = createQuickActions({ os: () => 'macos', loadRobot: () => ({ keyTap: (k) => pressed.push(k) }), openExternal: async () => {}, permissionGate: (id) => granted.gate(id) });
  assert.deepEqual(await ok.run({ action: 'key', id: 'mute' }), { ok: true });
  assert.deepEqual(pressed, ['audio_mute']);
});

test('EL-06: gesture control does not start without Accessibility, and says why', () => {
  const os = require('os');
  const { GestureControl } = require('../../electron/services/gesture-control');
  const { p } = macPermissions({ trusted: false });
  const g = new GestureControl({ userDataDir: os.tmpdir(), loadPage: () => {}, permissionGate: (id, what) => p.gate(id, what) });
  g._broadcast = () => {};
  const s = g.start();
  assert.equal(s.phase, 'off');
  assert.match(s.error, /Gesture control needs the macOS Accessibility permission/);
});

test('EL-13 / EL-11: desktop-screenshot without Screen Recording answers PERMISSION_DENIED, not the wallpaper', async () => {
  electronStub.desktopCapturer = { getSources: async () => { throw new Error('must not be called'); } };
  const permissions = require('../../electron/platform/permissions');
  const { p } = macPermissions({ media: { screen: 'denied' } });
  const real = permissions.permissionGate;
  permissions.permissionGate = (id, what) => p.gate(id, what);
  try {
    require('../../electron/services/desktop-manager').registerDesktopHandlers();
    const r = await invoke('desktop-screenshot', {});
    assert.equal(r.success, false);
    assert.equal(r.code, 'PERMISSION_DENIED');
    assert.match(r.error, /A screen picture needs the macOS Screen Recording permission/);
  } finally {
    permissions.permissionGate = real;
  }
});
