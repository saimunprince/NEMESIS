'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { checkAppName, resolveWindowsLaunch, WIN_APP_MAP } = require('../../electron/services/desktop-manager');

// Fake Windows file system + registry.
function deps(files = [], reg = {}, shortcuts = {}) {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    env: { PATH: 'C:\\Windows\\system32;C:\\Windows;C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\bin', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', ProgramData: 'C:\\ProgramData' },
    isFile: (p) => set.has(p.toLowerCase()),
    readdir: (d) => (shortcuts[d] || []).map((name) => ({ name, isDirectory: () => false })),
    regDefault: async (key) => reg[key] || null,
  };
}

test('checkAppName rejects cmd metacharacters and UNC paths', () => {
  for (const bad of ['x" & calc & "', 'a|b', 'a<b', 'a>b', 'a^b', '%COMSPEC%', 'a"b', 'a`b', '$(id)', 'a;b', 'a\nb', 'a\rb', '!x!', '\\\\server\\share\\a.exe', '//server/share/a.exe', '', '   ', 'x'.repeat(300)]) {
    assert.notEqual(checkAppName(bad), null, JSON.stringify(bad));
  }
  for (const ok of ['notepad', 'vs code', 'Google Chrome', 'C:\\Program Files\\App\\app.exe', "Assassin's Creed"]) {
    assert.equal(checkAppName(ok), null, ok);
  }
});

test('common requests resolve without a shell', async () => {
  const d = deps([
    'C:\\Windows\\system32\\notepad.exe',
    'C:\\Windows\\system32\\calc.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
  ]);
  assert.deepEqual(await resolveWindowsLaunch('notepad', d), { file: 'C:\\Windows\\system32\\notepad.exe' });
  assert.deepEqual(await resolveWindowsLaunch('Calculator', d), { file: 'C:\\Windows\\system32\\calc.exe' });
  assert.deepEqual(await resolveWindowsLaunch('chrome', d), { file: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
  assert.deepEqual(await resolveWindowsLaunch('spotify', d), { uri: 'spotify:' });
  assert.deepEqual(await resolveWindowsLaunch('vs code', d), { file: 'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe' });
  assert.deepEqual(await resolveWindowsLaunch('snip & sketch', d), { uri: 'ms-screenclip:' });
});

test('VS Code found through code.cmd on PATH; Word through App Paths', async () => {
  const d = deps(
    ['C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd', 'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE'],
    { 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\winword.exe': 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE' },
  );
  delete d.env.LOCALAPPDATA; // force the PATH route for VS Code
  const code = await resolveWindowsLaunch('vscode', d);
  assert.match(code.file, /Microsoft VS Code\\Code\.exe$/);
  assert.deepEqual(await resolveWindowsLaunch('word', d), { file: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE' });
});

test('unknown names: Start Menu shortcut, else null', async () => {
  const menu = 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs';
  const d = deps([], {}, { [menu]: ['Blender 4.2.lnk', 'Some Game.lnk'] });
  assert.deepEqual(await resolveWindowsLaunch('blender', d), { file: `${menu}\\Blender 4.2.lnk` });
  assert.deepEqual(await resolveWindowsLaunch('some game', d), { file: `${menu}\\Some Game.lnk` });
  assert.equal(await resolveWindowsLaunch('does not exist', d), null);
});

test('injection, UNC and non-launchable paths never resolve', async () => {
  const d = deps(['C:\\Tools\\app.exe', 'C:\\Tools\\run.bat']);
  for (const bad of ['x" & calc & "', 'calc & powershell', '\\\\evil\\share\\a.exe', '//evil/share/a.exe', 'C:\\Tools\\run.bat', 'C:\\Tools\\missing.exe', '..\\..\\x', 'notepad%20x']) {
    assert.equal(await resolveWindowsLaunch(bad, d), null, bad);
  }
  assert.deepEqual(await resolveWindowsLaunch('C:\\Tools\\app.exe', d), { file: 'C:\\Tools\\app.exe' });
});

test('map has the commonly asked apps', () => {
  for (const k of ['notepad', 'calculator', 'chrome', 'spotify', 'vs code']) assert.ok(WIN_APP_MAP[k], k);
});
