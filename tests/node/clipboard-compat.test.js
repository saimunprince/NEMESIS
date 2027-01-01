'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createClipboard } = require('../../electron/services/clipboard-compat');

// Fake Electron 45 clipboard: async, W3C-shaped.
function fake() {
  let entries = [];
  const blob = (type, data) => ({ type, text: async () => String(data), arrayBuffer: async () => Buffer.from(data) });
  class ClipboardItem { constructor(parts) { this.parts = parts; this.types = Object.keys(parts); } async getType(t) { return this.parts[t]; } }
  return {
    ClipboardItem,
    clipboard: {
      readText: async () => { const e = entries.find((i) => i.types.includes('text/plain')); return e ? e.parts['text/plain'].text() : ''; },
      writeText: async (t) => { entries = [new ClipboardItem({ 'text/plain': blob('text/plain', t) })]; },
      read: async () => entries,
      write: async (items) => { entries = items.map((i) => new ClipboardItem(Object.fromEntries(Object.entries(i.parts).map(([k, v]) => [k, { text: async () => v.__s, arrayBuffer: async () => Buffer.from(v.__s) }])))); },
    },
    nativeImage: { createEmpty: () => ({ isEmpty: () => true }), createFromBuffer: (b) => ({ isEmpty: () => b.length === 0, size: b.length }) },
  };
}

test('text and html round-trip; no picture reads as an empty image', async () => {
  global.Blob = class { constructor(parts) { this.__s = parts.map(String).join(''); } };
  const e = fake();
  const clip = createClipboard(e);
  await clip.writeRich({ text: 'hi', html: '<b>hi</b>' });
  assert.equal(await clip.readText(), 'hi');
  assert.equal(await clip.readHTML(), '<b>hi</b>');
  assert.equal((await clip.readImage()).isEmpty(), true);
  await clip.writeText('plain');
  assert.equal(await clip.readText(), 'plain');
  assert.equal(await clip.readHTML(), '');
});

test('a failing clipboard never throws to the caller', async () => {
  const clip = createClipboard({ clipboard: { readText: async () => { throw new Error('x'); }, read: async () => { throw new Error('x'); } }, nativeImage: { createEmpty: () => ({ isEmpty: () => true }) } });
  assert.equal(await clip.readText(), '');
  assert.equal(await clip.readHTML(), '');
  assert.equal((await clip.readImage()).isEmpty(), true);
});

test('a password manager\'s text is not handed to a watcher; what comes after it is', async () => {
  const { lastText } = require('../../electron/services/clipboard-compat'); let text = 'hello'; let types = ['text/plain'];
  const read = lastText({ readText: async () => text, read: async () => [{ types }] }); const next = async () => { read(); await new Promise((r) => setImmediate(r)); return read(); };
  assert.equal(await next(), 'hello');
  text = 'my-password'; types = ['text/plain', 'electron application/osclipboard;format="x-kde-passwordManagerHint"']; assert.equal(await next(), '');
  text = 'after'; types = ['text/plain']; assert.equal(await next(), 'after');
  const broken = lastText({ readText: async () => 'secret?', read: async () => { throw new Error('busy'); } }); broken(); await new Promise((r) => setImmediate(r)); assert.equal(broken(), '', 'not known: not handed on');
});
