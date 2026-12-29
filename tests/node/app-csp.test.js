'use strict';
// SEC-03: the Content-Security-Policy main.js puts on the app's own pages (setupSession).
// Read from the source, as geo.test.js does: main.js cannot be loaded without Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

function policy() {
  const main = read('electron', 'main.js');
  const block = /const csp = \[([\s\S]*?)\]\.join\('; '\);/.exec(main);
  assert.ok(block, 'the policy is a list joined with "; " in setupSession');
  const lines = [...block[1].matchAll(/^\s*(["'])(.*)\1,\s*$/gm)].map((m) => m[2]);
  const map = new Map();
  for (const line of lines) {
    const [name, ...sources] = line.split(/\s+/);
    assert.equal(map.has(name), false, `${name} is set once`);
    map.set(name, sources);
  }
  return map;
}

test('SEC-03: frames only from the app itself and the two video players the page can embed', () => {
  const frames = policy().get('frame-src');
  assert.deepEqual(frames, ["'self'", 'https://www.youtube-nocookie.com', 'https://player.vimeo.com']);
  // No whole scheme and no wildcard: a page (or an injected one) cannot frame an arbitrary site,
  // a data: document or a blob: document.
  for (const source of frames) assert.doesNotMatch(source, /^(\*|https?:|data:|blob:|filesystem:|wss?:)$/);
});

test('SEC-03: every frame the page makes is covered by frame-src', () => {
  const frames = policy().get('frame-src');
  // The info panel's video block: the only <iframe src>. Its addresses are built in videoEmbed.
  const markdown = read('src', 'renderer', 'features', 'windows', 'markdown.tsx');
  const made = [...markdown.matchAll(/src: `(https:\/\/[^/`$]+)\//g)].map((m) => m[1]);
  assert.deepEqual([...new Set(made)].sort(), ['https://player.vimeo.com', 'https://www.youtube-nocookie.com']);
  for (const origin of made) assert.ok(frames.includes(origin), `${origin} is allowed`);
  // Every other <iframe> in the page is a sandboxed srcdoc one (no address to allow).
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(ROOT, 'src', 'renderer'));
  const withFrames = files.filter((file) => /<iframe\b/.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(ROOT, file).replace(/\\/g, '/'));
  assert.deepEqual(withFrames.sort(), ['src/renderer/features/visual/VisualFrame.tsx', 'src/renderer/features/windows/markdown.tsx']);
  const hub = read('src', 'renderer', 'features', 'visual', 'VisualFrame.tsx');
  const tag = /<iframe\b[^>]*>/.exec(hub)[0];
  assert.match(tag, /srcDoc=\{/);
  assert.doesNotMatch(tag, /\ssrc=/);
  assert.match(tag, /sandbox="allow-scripts"/, 'no allow-same-origin: the page has an opaque origin');
});

test('SEC-03: what was already closed stays closed', () => {
  const csp = policy();
  assert.deepEqual(csp.get('default-src'), ["'self'"]);
  assert.deepEqual(csp.get('object-src'), ["'none'"]);
  assert.deepEqual(csp.get('base-uri'), ["'self'"]);
  assert.deepEqual(csp.get('form-action'), ["'self'"]);
  const scripts = csp.get('script-src');
  // No remote script and no eval. 'unsafe-inline' stays for the Visual Hub's srcdoc pages (see main.js).
  for (const source of scripts) assert.doesNotMatch(source, /^(\*|https?:|data:|'unsafe-eval')$|^https?:\/\//);
  assert.deepEqual(csp.get('worker-src'), ["'self'", 'blob:']);
});
