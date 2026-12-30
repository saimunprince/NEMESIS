'use strict';
// Phase F, app side (docs/JARVIS_WORKSPACE_PLAN.md): services/workspaces/engine-bridge.js runs the engine's
// workspace_* / browser_* / map_* actions on the real Workspace Controller (node:sqlite) with fakes for the
// Electron side (_workspace-fake-app.js: a local test HTTP server stands in for the web and the map
// provider). Also the wiring: the voice-beta event, /workspace/result, the env flags, the audit kind.
// Run: node --test tests/node/workspace-engine-bridge.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createFakeApp, startTestSite } = require('./_workspace-fake-app');
const { createWorkspaceEngineBridge } = require('../../electron/services/workspaces/engine-bridge');

const ROOT = path.join(__dirname, '..', '..');
let site;
test.before(async () => { site = await startTestSite(); });
test.after(() => { site?.server.close(); });

function app() {
  const a = createFakeApp(site.base);
  test.after(() => { try { a.workspaces.shutdown(); fs.rmSync(a.dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  return a;
}

test('research workspace about electric vehicles, end to end on the app side', async () => {
  const a = app();
  const events = [];
  a.workspaces.on((e) => events.push(e));
  const run = (action, args = {}) => a.bridge.run(action, args);

  const made = await run('workspace.create', { title: 'EV research', template: 'research' });
  assert.equal(made.ok, true);
  const wsId = made.workspace.id;
  assert.equal((await run('workspace.list')).activeId, wsId);

  const found = await run('browser.search', { query: 'electric vehicles' });
  assert.equal(found.ok, true);
  assert.equal(found.panelOpened, true, 'a browser panel is opened in the active workspace');
  assert.match(found.url, /search\?q=electric%20vehicles$/);
  const read = await run('browser.read_page');
  assert.equal(read.ok, true);
  assert.match(read.text, /Results for electric vehicles/);
  const battery = read.links.find((l) => /Battery/.test(l.text));
  const clicked = await run('browser.click', { index: battery.index });
  assert.equal(clicked.ok, true);
  assert.equal(clicked.title, 'EV battery basics');
  assert.equal((await run('browser.bookmark', { title: 'Battery' })).ok, true);
  const second = await run('browser.new_tab', { url: 'https://ev-research.test/ev/charging' });
  assert.equal(second.ok, true);
  assert.equal((await run('browser.get_tabs')).tabs.length, 2);
  assert.equal((await run('browser.switch_tab', { tab_id: found.tabId })).activeId, found.tabId);
  assert.ok((await run('browser.get_history', { query: 'battery' })).entries.length >= 1);
  const missing = await run('browser.open', { url: 'https://ev-research.test/nope' });
  assert.equal(missing.ok, false, 'a page that did not load is a failure, never a success');
  assert.equal(missing.code, 'load_failed');
  const refused = await run('browser.open', { url: 'https://elsewhere.example/' });
  assert.equal(refused.code, 'address_refused');

  const opened = await run('map.open');
  assert.deepEqual([opened.ok, opened.configured, opened.panelOpened], [true, true, true]);
  const places = await run('map.search_location', { query: 'EV charging Dhaka' });
  assert.equal(places.results.length, 2);
  const marker = await run('map.add_marker', { lat: places.results[0].lat, lng: places.results[0].lng, label: 'Gulshan hub' });
  assert.equal(marker.ok, true);
  assert.ok(events.some((e) => e.type === 'map-saved' && e.origin === 'jarvis' && e.workspaceId === wsId), 'an open map panel hears the change');
  const area = await run('map.draw_area', { points: [[23.79, 90.40], [23.80, 90.41], [23.78, 90.42]], label: 'Study area' });
  assert.equal(area.ok, true);
  assert.equal((await run('map.set_view', { lat: 23.79, lng: 90.41, zoom: 13 })).zoom, 13);
  const route = await run('map.find_route', { points: [[23.79, 90.40], [23.80, 90.41]] });
  assert.deepEqual([route.ok, route.code], [false, 'not_supported'], 'no routing: said honestly');
  assert.equal((await run('map.save_location', { name: 'Gulshan EV Hub', lat: 23.7925, lng: 90.4078 })).ok, true);
  const state = await run('map.get_state');
  assert.equal(state.map.layers.markers.length, 1);
  assert.equal(state.map.layers.areas.length, 1);
  assert.equal(state.locations.length, 1);
  assert.equal((await run('map.remove_marker', { marker_id: marker.marker.id })).removed, marker.marker.id);
  assert.equal((await run('map.remove_marker', { marker_id: marker.marker.id })).code, 'not_found');

  const ws = await run('workspace.get_state');
  const types = ws.workspace.panels.map((p) => p.type);
  assert.ok(types.includes('browser') && types.includes('map'));
  assert.ok(ws.workspace.panels.every((p) => !('state' in p)), 'panel state (saved pages) is not sent to the engine');
  // The map panel is not opened twice.
  assert.equal((await run('map.open')).panelOpened, false);
});

test('workspace lifecycle through the bridge', async () => {
  const a = app();
  const run = (action, args = {}) => a.bridge.run(action, args);
  const one = (await run('workspace.create', { title: 'One' })).workspace.id;
  const two = (await run('workspace.duplicate', { workspace_id: one, title: 'Two' })).workspace.id;
  assert.equal((await run('workspace.rename', { workspace_id: two, title: 'Second' })).workspace.title, 'Second');
  const order = (await run('workspace.list')).workspaces.map((w) => w.id);
  assert.equal((await run('workspace.reorder', { ids: [...order].reverse() })).ok, true);
  assert.equal((await run('workspace.switch', { workspace_id: one })).activeId, one);
  const panel = await run('workspace.open_panel', { type: 'browser', url: 'https://ev-research.test/ev/battery' });
  assert.equal(panel.ok, true);
  assert.equal(JSON.parse(JSON.stringify(a.workspaces.get({ id: one }).workspace.panels[0].state)).initialUrl, 'https://ev-research.test/ev/battery');
  assert.equal((await run('workspace.close_panel', { panel_id: panel.panel.id })).ok, true);
  assert.equal((await run('workspace.close', { workspace_id: two })).ok, true);
  assert.equal((await run('workspace.restore', { workspace_id: two })).workspace.id, two);
});

test('resolve_active names the real active workspace and tab (for the engine\'s task locks)', async () => {
  const a = app();
  const run = (action, args = {}) => a.bridge.run(action, args);
  assert.deepEqual(await run('workspace.resolve_active'), { ok: true, activeId: (await run('workspace.list')).activeId, activeTabId: null });
  const wsId = (await run('workspace.create', { title: 'One' })).workspace.id;
  assert.deepEqual(await run('workspace.resolve_active'), { ok: true, activeId: wsId, activeTabId: null }, 'no tab yet');
  const tab = (await run('browser.search', { query: 'ev' })).tabId;
  assert.deepEqual(await run('workspace.resolve_active'), { ok: true, activeId: wsId, activeTabId: tab });
  const noBrowser = createWorkspaceEngineBridge({ getWorkspaces: () => a.workspaces });
  assert.deepEqual(await noBrowser.run('workspace.resolve_active', {}), { ok: true, activeId: wsId, activeTabId: null });
  const lockedBridge = createWorkspaceEngineBridge({ getWorkspaces: () => a.workspaces, isLocked: () => true });
  assert.equal((await lockedBridge.run('workspace.resolve_active', {})).code, 'locked');
});

test('invalid input, unknown actions, approval and lock are refused', async () => {
  const a = app();
  const run = (action, args = {}) => a.bridge.run(action, args);
  assert.equal((await run('workspace.switch', { workspace_id: 'nope' })).ok, false);
  assert.equal((await run('workspace.open_panel', { type: 'shell' })).code, 'invalid_input');
  assert.equal((await run('workspace.open_panel', { type: 'browser', url: 'file:///etc/passwd' })).code, 'invalid_input');
  // R4-URL-13: the same reading as browser_open: a host hidden behind '@', a backslash, an invisible character, a number that hides its address.
  for (const url of ['https://good.example@evil.example/', 'https://good.example\\@evil.example/', 'https://exam\u200bple.org/', 'http://0x7f.1/', 'http://2130706433/']) {
    assert.equal((await run('workspace.open_panel', { type: 'browser', url })).code, 'invalid_input', url);
  }
  assert.equal((await run('browser.click', { index: -1 })).code, 'invalid_input');
  assert.equal((await run('browser.press', { key: 'F5' })).code, 'invalid_input');
  assert.equal((await run('browser.read_page', { tab_id: '../x' })).code, 'invalid_input');
  assert.equal((await run('browser.read_page')).code, 'no_tab');
  assert.equal((await run('map.add_marker', { lat: 91, lng: 0 })).code, 'invalid_input');
  assert.equal((await run('map.draw_area', { points: [[1, 1], [2, 2]] })).code, 'invalid_input');
  assert.equal((await run('nothing.here')).code, 'bad_action');
  assert.equal((await run('browser.explode')).code, 'bad_action');
  // The engine's `approved` never reaches the automation (the fake fails the call if it does).
  await run('browser.search', { query: 'ev' });
  const clicked = await run('browser.click', { index: 0, approved: true });
  assert.equal(clicked.ok, true);
  assert.ok(a.automation.actions.every((x) => x.args.approved === undefined));
  const lockedBridge = createWorkspaceEngineBridge({ getWorkspaces: () => a.workspaces, isLocked: () => true });
  assert.equal((await lockedBridge.run('workspace.list', {})).code, 'locked');
  const none = createWorkspaceEngineBridge({ getWorkspaces: () => a.workspaces });
  assert.equal((await none.run('browser.get_tabs', {})).code, 'unavailable');
  assert.equal((await none.run('map.search_location', { query: 'x' })).code, 'unavailable');
});

test('the voice-beta wiring: event, result endpoint, env flags, audit kind', async () => {
  const { BridgesPart } = require('../../electron/services/voice-beta/bridges');
  const posted = [];
  const self = { _workspaceBridge: { run: async (action, args) => ({ ok: true, action, args }) }, _request: async (m, p, body) => { posted.push([m, p, body]); } };
  await BridgesPart.prototype._onWorkspace.call(self, { id: 'abc123', action: 'workspace.list', args: { x: 1 } });
  assert.deepEqual(posted[0], ['POST', '/workspace/result', { id: 'abc123', result: { ok: true, action: 'workspace.list', args: { x: 1 } } }]);
  await BridgesPart.prototype._onWorkspace.call({ _request: async (m, p, body) => { posted.push([m, p, body]); } }, { id: 'z', action: 'workspace.list' });
  assert.equal(posted[1][2].result.code, 'unavailable');
  await BridgesPart.prototype._onWorkspace.call(self, { id: 'bad id!', action: 'workspace.list' });
  assert.equal(posted.length, 2, 'a bad id is dropped');

  const manager = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'voice-beta-manager.js'), 'utf8');
  assert.match(manager, /message\.event === 'workspace'/);
  for (const flag of ['JARVIS_VOICE_WORKSPACES', 'JARVIS_VOICE_JBROWSER', 'JARVIS_VOICE_GEOMAP']) assert.ok(manager.includes(flag), flag);
  assert.match(manager, /'workspace_tool'\]\.includes\(message\.kind\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'services', 'security-log.js'), 'utf8'), /'workspace_tool'/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8'), /setWorkspaceBridge/);
  assert.match(fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'server.py'), 'utf8'), /@app\.post\("\/workspace\/result"\)/);
});
