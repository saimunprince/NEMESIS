'use strict';
// Plan R9: no user-visible "Jarvis" outside the one setting. The text is written with "Jarvis" and
// a helper puts the chosen name in its place (withName on the page, named() in main, named() on
// the phone page), so this test checks that every way text reaches the screen goes through it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/');
const FILES = sourceFiles(RENDERER).map((file) => ({ file: rel(file), lines: fs.readFileSync(file, 'utf8').split(/\r?\n/) }));

test('every English/Bangla string table lookup puts the chosen name in', () => {
  const bare = [];
  for (const { file, lines } of FILES) {
    lines.forEach((line, i) => {
      if (/\(language\(\) === 'bn' \? \w+ : \w+\)\[key\]/.test(line) && !line.includes('withName(')) bare.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(bare, [], 'a string table read without withName shows "Jarvis" after a rename');
});

test('t() puts the chosen name in', () => {
  const index = fs.readFileSync(path.join(RENDERER, 'i18n', 'index.ts'), 'utf8');
  assert.match(index, /withName\(/);
});

test('no interface component writes "Jarvis" as text without the helper', () => {
  // Allowed: the Settings hint that names the factory name on purpose.
  const allowed = new Set(['src/renderer/features/settings/InterfaceSection.tsx']);
  const bare = [];
  for (const { file, lines } of FILES) {
    if (!file.endsWith('.tsx') || allowed.has(file)) continue;
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '').replace(/\{\/\*.*?\*\/\}/g, '');
      if (/^\s*(\*|\/\*|import )/.test(code)) return;
      // A literal: inside quotes or backticks, or JSX text between > and <.
      if (/(['"`][^'"`]*\bJarvis\b)|(>[^<{]*\bJarvis\b)/.test(code) && !code.includes('withName(')) bare.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(bare, [], 'put the text in a string table, or pass it through withName');
});

test('main-process notices, dialogs and tray go through named()', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  for (const line of main.split(/\r?\n/)) {
    if (/new Notification\(\{|setToolTip\(|showErrorBox\(|label: '[^']*Jarvis/.test(line)) assert.match(line, /named\(/, line.trim());
  }
  const notify = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'notify-center.js'), 'utf8');
  assert.match(notify, /const title = named\(/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'services', 'phone-push.js'), 'utf8'), /named\(title\)/);
});

test('the phone page shows the name the PC sends', () => {
  const phone = fs.readFileSync(path.join(ROOT, 'phone', 'app.js'), 'utf8');
  assert.match(phone, /useAppName\(pc\.app\)/);
  assert.match(phone, /const say = [^\n]*named\(/);
  const presence = fs.readFileSync(path.join(RENDERER, 'features', 'remote', 'useRemoteLink.ts'), 'utf8');
  assert.match(presence, /app: assistantName\(\)/);
});

test('the engine gets the name for its prompts', () => {
  // The agent payload is in the manager's settings part (voice-beta/config.js).
  const manager = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'voice-beta', 'config.js'), 'utf8');
  assert.match(manager, /app_name: this\._appName\(\)/);
  const config = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'config.py'), 'utf8');
  assert.match(config, /def app_named\(/);
});

test('the installer names come from productName', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  for (const key of ['shortcutName', 'uninstallDisplayName']) assert.match(yml, new RegExp(`${key}: \\$\\{productName\\}`));
  for (const line of yml.split(/\r?\n/).filter((l) => /artifactName:/.test(l))) assert.match(line, /\$\{productName\}/);
});
