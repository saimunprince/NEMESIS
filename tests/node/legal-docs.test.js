'use strict';
// REL-PRIVACY: the privacy policy, terms and EULA exist, their public pages and the installer's licence
// text are current with the Markdown, they ship with the app, and the installer shows the EULA.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { outputs, toHtml, toText } = require('../../tools/build-legal');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the three documents exist and keep the company details as visible placeholders', () => {
  for (const f of ['PRIVACY_POLICY.md', 'TERMS_OF_USE.md', 'EULA.md']) {
    const text = read(path.join('docs', 'legal', f));
    assert.match(text, /\[Company name\]/, f);
    assert.match(text, /\[contact email\]/, f);
  }
});

test('the privacy policy names what the code actually does', () => {
  const p = read('docs/legal/PRIVACY_POLICY.md');
  for (const must of [/Delete all my data/, /usage records/i, /Supabase/, /api\.met\.no/, /Local-only mode/, /scheduled_tasks\.json/, /DPAPI/, /not encrypted/]) assert.match(p, must);
});

test('site/legal and build/eula.txt are current (node tools/build-legal.js --check)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-legal.js'), '--check'], { stdio: 'pipe' });
  for (const file of outputs().keys()) assert.ok(fs.existsSync(file), file);
});

test('the pages carry no script and load nothing from elsewhere; the installer text is ASCII', () => {
  for (const name of ['privacy.html', 'terms.html', 'eula.html', 'index.html']) {
    const html = read(path.join('site', 'legal', name));
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /src=["']https?:/i);
    assert.match(html, /default-src 'none'/);
  }
  assert.match(read('build/eula.txt'), /^[\x09\x0a\x0d\x20-\x7e]*$/);
});

test('the Markdown subset converts as expected', () => {
  const { title, body } = toHtml('# T\n\nA **b** `c<d>` [x](https://e.example/f).\n\n- one\n  more\n- two\n');
  assert.equal(title, 'T');
  assert.match(body, /<p>A <strong>b<\/strong> <code>c&lt;d&gt;<\/code> <a href="https:\/\/e.example\/f">x<\/a>.<\/p>/);
  assert.match(body, /<li>one more<\/li>/);
  assert.doesNotMatch(toHtml('[x](javascript:alert(1))').body, /href=/);
  assert.match(toText('# Title\n\nHello “world” — ok\n'), /^TITLE\r\n\r\nHello "world" - ok\r\n$/);
});

test('electron-builder: the installer shows the EULA and the pages ship as resources/legal', () => {
  const yml = read('electron-builder.yml').replace(/\r\n/g, '\n'); // a Windows checkout may have CRLF
  assert.match(yml, /^nsis:[\s\S]*^\s+license: build\/eula\.txt$/m);
  assert.match(yml, /- from: site\/legal\n\s+to: legal/);
});
