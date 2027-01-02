'use strict';
// Version 1: electron/main.js was split into modules under electron/main/ with no behaviour change.
// These checks keep the split sound: what main.js hands over to exists, every path in the moved
// code still leads to a file, and the one-file view the source-reading tests use still compiles.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { mainSource, MODULES } = require('./_main-source');

const ELECTRON = path.join(__dirname, '..', '..', 'electron');
const read = (...p) => fs.readFileSync(path.join(ELECTRON, ...p), 'utf8');

test('each module gives what main.js asks of it, and loads without Electron', () => {
  const main = read('main.js');
  for (const [file, gives] of Object.entries(MODULES)) {
    const mod = require(path.join(ELECTRON, 'main', `${file}.js`));
    const names = gives.factory ? [gives.factory] : gives.functions;
    assert.deepEqual(Object.keys(mod).sort(), [...names].sort(), file);
    for (const name of names) {
      assert.equal(typeof mod[name], 'function', `${file}: ${name}`);
      assert.equal(main.split(`require('./main/${file}').${name}(`).length, 2, `main.js hands over to ${name} once`);
    }
  }
});

test('every relative path in the moved code leads to a file', () => {
  let seen = 0;
  for (const file of Object.keys(MODULES)) {
    for (const m of read('main', `${file}.js`).matchAll(/require(?:\.resolve)?\('(\.\.?\/[^']*)'\)/g)) {
      seen += 1;
      assert.doesNotThrow(() => require.resolve(path.join(ELECTRON, 'main', m[1])), `${file}: ${m[1]}`);
    }
  }
  assert.ok(seen > 100, `the moved code loads its services by relative path (${seen} found)`);
});

test('a name of main.js that can change is never copied into a module: it is read through ctx', () => {
  const main = read('main.js');
  const changing = [...main.matchAll(/^let (\w+)/gm)].map((m) => m[1]);
  assert.ok(changing.includes('mainWindow') && changing.includes('quitting') && changing.includes('safeMode'));
  for (const file of Object.keys(MODULES)) {
    const text = read('main', `${file}.js`);
    for (const block of text.matchAll(/const \{\n([\s\S]*?)\n\s*\} = ctx;/g)) {
      const names = block[1].split(',').map((n) => n.trim()).filter(Boolean);
      for (const name of names) assert.ok(!changing.includes(name), `${file}: ${name} is copied from ctx, but main.js can change it`);
    }
  }
});

test('the one-file view is whole: no hand-over and no ctx left, and it compiles', () => {
  const src = mainSource();
  assert.doesNotMatch(src, /\bctx\.|\(ctx\b|= ctx;/); // the word itself is in the comment at the top of main.js
  assert.doesNotMatch(src, /ELECTRON_DIR/);
  for (const file of Object.keys(MODULES)) assert.ok(!src.includes(`require('./main/${file}')`), file);
  for (const name of ['setupSession', 'registerClipboardActions', 'registerMainHandlers', 'buildServices', 'statusProbes', 'diagnosticSources', 'startWakeWord', 'buildNotifyServices']) {
    assert.equal([...src.matchAll(new RegExp(`^(?:async )?function ${name}\\(`, 'gm'))].length, 1, name);
  }
  assert.doesNotThrow(() => new vm.Script(`(function (require, module, exports, __dirname, __filename) {${src}\n})`, { filename: 'main-as-one-file.js' }));
});
