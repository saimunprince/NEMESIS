'use strict';
// FREEFALL_AUDIT.md item F4: freefall's adversarial inputs found that the command-position prefix
// (`powershell ... ["']?\s*` right after `\s+`) put two whitespace runs side by side, so a long run of
// spaces after "powershell" made every rule using it quadratic (about 4 s at 2,000 characters in the
// engine's Python check). The prefix now needs the quote before its second run: the same commands match.
// Both copies are checked here: electron/services/command-policy.js and the shared command_rules.json.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { checkCommand } = require('../../electron/services/command-policy');

const REPO = path.resolve(__dirname, '..', '..');
const SLOW = '(?:-\\w+\\s+)*["\']?\\s*';
const SLOW_JSON = '(?:-\\w+\\s+)*[\\"\']?\\s*';

test('the command-position prefix has no two whitespace runs side by side', () => {
  const js = fs.readFileSync(path.join(REPO, 'electron', 'services', 'command-policy.js'), 'utf8');
  assert.ok(!js.includes(SLOW), 'command-policy.js AT_COMMAND');
  const rules = JSON.parse(fs.readFileSync(path.join(REPO, 'jarvis-voice', 'jarvis_voice', 'command_rules.json'), 'utf8')).rules;
  for (const rule of rules) assert.ok(!rule.pattern.includes(SLOW_JSON), `command_rules.json ${rule.id}`);
});

test('a launcher with a quote and spaces before the command is still read as one', () => {
  const system = process.platform === 'win32' ? 'C:\\Windows' : '/usr';
  for (const command of [
    `powershell "  Remove-Item -Recurse -Force ${system}"`,
    `powershell -noprofile   Remove-Item -Recurse ${system}`,
    "pwsh -c ' format c:'",
    'cmd /c "  format c:"',
  ]) assert.strictEqual(checkCommand(command).allowed, false, command);
  assert.strictEqual(checkCommand(`powershell${' '.repeat(1990)}Get-Date`).allowed, true);
});
