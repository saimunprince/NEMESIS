'use strict';
/** What the cockpit does on this PC (src/cockpit/shell/pc.ts): the clipboard's list, the player that is shown, COSMIC's windows. */
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');

const SRC = path.join(__dirname, '../../src/cockpit/shell'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-pc-'));
fs.symlinkSync(path.join(__dirname, '../../node_modules'), path.join(dir, 'node_modules'), 'junction');
const ready = (async () => {
  const { transformWithOxc } = await import('vite');
  for (const f of fs.readdirSync(SRC).filter((n) => n.endsWith('.ts'))) fs.writeFileSync(path.join(dir, f.replace(/ts$/, 'mjs')), (await transformWithOxc(fs.readFileSync(path.join(SRC, f), 'utf8'), f)).code.replace(/(from |import\()["'](\.\/[\w-]+)["']/g, "$1'$2.mjs'"));
})();
const mod = async () => { await ready; return import(require('node:url').pathToFileURL(path.join(dir, 'pc.mjs')).href); };
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const host = (o) => ({ dir: fs.mkdtempSync(path.join(dir, 'p-')), folder: () => dir, told() {}, stop() {}, ...o });

test('the clipboard: Electron answers later; a password manager\'s text and what comes after "Turn off" are not kept', async () => {
  const { Pc } = await mod(); let text = 'one'; let secret = false; const set = []; const pc = new Pc(host({ clip: { text: async () => text, set: async (t) => { set.push(t); }, secret: async () => secret } }), 'linux');
  const list = async () => (await pc.do('clipboard', 'list')).items?.map((i) => i.text);
  await pc.look(); assert.deepEqual(await pc.do('clipboard', 'list'), { off: true });
  pc.allow('clipboard', true); await pc.look(); assert.deepEqual(await list(), ['one']);
  text = 'my-password'; secret = true; await pc.look(); assert.deepEqual(await list(), ['one']);
  text = 'two'; secret = false; await pc.look(); assert.deepEqual(await list(), ['two', 'one']);
  assert.deepEqual(await pc.do('clipboard', 'copy', 1), { ok: true }); assert.deepEqual([set, await list()], [['one'], ['one', 'two']]);
  text = 'late'; const going = pc.look(); pc.allow('clipboard', false); await going; secret = true; pc.allow('clipboard', true); await pc.look(); assert.deepEqual(await list(), []); pc.allow('clipboard', false);
});

test('the player that plays is shown, not a silent browser before it', async () => {
  const { playing } = await mod(); const a = 'Stopped\tVideo\t\t0\t\tchromium.instance1'; const b = 'Playing\t\t\t5\t9\torg.mpris.MediaPlayer2.cosmic-player.pid2';
  assert.equal(playing(`${a}\n${b}\n`)[5], 'org.mpris.MediaPlayer2.cosmic-player.pid2'); assert.equal(playing(a)[1], 'Video'); assert.deepEqual(playing(''), []);
});

test('COSMIC\'s own list of the windows is used where there is one', async () => {
  const { Pc } = await mod(); const shown = []; const w = (id, app) => ({ id, app, title: 'T', small: false, front: false });
  const pc = new Pc(host({ desk: () => ({ all: () => [w('8', 'chrome-abc-Default'), w('9', 'com.microsoft.VSCode')], show: (i) => { shown.push(i); return true; } }) }), 'linux'); pc.allow('windows', true);
  assert.deepEqual((await pc.do('windows', 'list')).list.map((x) => x.app), ['chrome', 'VSCode']); assert.deepEqual([await pc.do('windows', 'front', '9'), shown], [{ ok: true }, [9]]);
});
