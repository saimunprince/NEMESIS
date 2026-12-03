// Skills editor permissions section (dist/jv-polish.js): the pure helpers. The DOM part needs the
// live app (smoke run).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const polish = require(path.join(__dirname, '..', '..', 'dist', 'jv-polish.js'));
const { checkManifestInput, PERMISSIONS: LIBRARY_PERMISSIONS } = require('../../electron/services/skills/library');

test('same permission list as the library, in the same order', () => {
  assert.deepEqual(polish.PERMISSIONS.map(([id]) => id), LIBRARY_PERMISSIONS);
});

test('versionOk: empty or semver-like', () => {
  for (const ok of ['', '1', '1.2', '1.2.3', 'v2.0.0', '1.0.0-beta.1', ' 3.4.5 ']) assert.equal(polish.versionOk(ok), true, ok);
  for (const bad of ['abc', '1.2.3.4', '1..2', '>=1.0.0', '1.0 beta']) assert.equal(polish.versionOk(bad), false, bad);
});

test('checkManifestForm: bad version and bad app version are refused, ">=" is fine for the app', () => {
  assert.equal(polish.checkManifestForm({ version: '1.0.0', app: '>= 2.1.0' }), '');
  assert.match(polish.checkManifestForm({ version: 'x', app: '' }), /version must look like/);
  assert.match(polish.checkManifestForm({ version: '', app: 'soon' }), /minimum Jarvis version/);
});

test('manifestFromLoad: reads the load result, hides 0.0.0, drops unknown values', () => {
  const m = polish.manifestFromLoad({
    success: true, version: '0.0.0', permissions: ['web', 'shell', 'bogus'],
    requires: { app: '1.4.0', platforms: ['win32', 'amiga'] },
    problems: ['p1'], warnings: ['w1'],
  });
  assert.deepEqual(m, { version: '', permissions: ['web', 'shell'], platforms: ['win32'], app: '1.4.0', problems: ['p1'], warnings: ['w1'] });
});

test('manifestFromLoad: falls back to metadata and copes with nothing', () => {
  const m = polish.manifestFromLoad({ metadata: { version: '2.0.0', permissions: ['memory'], requires: { app: '', platforms: [] } } });
  assert.equal(m.version, '2.0.0');
  assert.deepEqual(m.permissions, ['memory']);
  assert.deepEqual(polish.manifestFromLoad(null), { version: '', permissions: [], platforms: [], app: '', problems: [], warnings: [] });
});

test('needsConfirmation: shell or write_files', () => {
  assert.equal(polish.needsConfirmation(['web']), false);
  assert.equal(polish.needsConfirmation(['web', 'shell']), true);
  assert.equal(polish.needsConfirmation(['write_files']), true);
  assert.equal(polish.needsConfirmation(undefined), false);
});

test('buildManifestSave: stored text unchanged, manifest from the form, accepted by the library check', () => {
  const loaded = { success: true, content: '# Steps\n1. do it', metadata: { description: 'Weekly report', whenToUse: 'friday' } };
  const form = { version: ' 1.2.0 ', app: '>=1.0.0', permissions: ['shell', 'read_files'], platforms: ['linux', 'win32'] };
  const args = polish.buildManifestSave('weekly-report', loaded, form);
  assert.deepEqual(args, {
    name: 'weekly-report', originalName: 'weekly-report',
    description: 'Weekly report', whenToUse: 'friday', content: '# Steps\n1. do it',
    version: '1.2.0',
    permissions: ['read_files', 'shell'],
    requires: { app: '1.0.0', platforms: ['windows', 'linux'] },
  });
  assert.equal(checkManifestInput(args), '');
});

test('buildManifestSave: an empty form clears the manifest (and still passes the library check)', () => {
  const args = polish.buildManifestSave('a', { content: 'x', metadata: { description: 'd' } }, { version: '', app: '', permissions: [], platforms: [] });
  assert.equal(args.version, '');
  assert.deepEqual(args.permissions, []);
  assert.deepEqual(args.requires, { app: '', platforms: [] });
  assert.equal(args.whenToUse, '');
  assert.equal(checkManifestInput(args), '');
});

test('sameForm ignores order and surrounding spaces', () => {
  const a = { version: '1.0.0', app: '', permissions: ['web', 'shell'], platforms: ['linux', 'win32'] };
  const b = { version: ' 1.0.0', app: ' ', permissions: ['shell', 'web'], platforms: ['win32', 'linux'] };
  assert.equal(polish.sameForm(a, b), true);
  assert.equal(polish.sameForm(a, { ...b, permissions: ['web'] }), false);
});
