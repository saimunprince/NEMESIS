'use strict';
// INS-03 (final QA): a real uninstall removes the \Jarvis\reminder-* scheduled tasks and the
// start-with-Windows value; an update (the old uninstaller run with --updated) keeps them.
// Reads build/installer.nsh, electron-builder.yml and the code the names come from. When the
// NSIS compiler that electron-builder downloads is on this PC, the macro is also compiled into a
// throwaway uninstaller (compiled only, never run). No installer of the app is built.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const builder = yaml.load(read('electron-builder.yml'));
const NSH = 'build/installer.nsh';

function nsh() { return read(NSH); }
function define(name) {
  const m = new RegExp(`^!define ${name} "([^"]*)"$`, 'm').exec(nsh());
  assert.ok(m, `${NSH} defines ${name}`);
  return m[1];
}
function constIn(rel, name) {
  const m = new RegExp(`^const ${name} = '([^']*)';`, 'm').exec(read(rel));
  assert.ok(m, `${rel} has ${name}`);
  return m[1];
}
/** The body of the customUnInstall macro. */
function macro() {
  const m = /^!macro customUnInstall\n([\s\S]*?)^!macroend$/m.exec(nsh());
  assert.ok(m, 'customUnInstall macro');
  return m[1];
}

test('INS-03: electron-builder includes build/installer.nsh in the Windows installer', () => {
  assert.equal(builder.nsis.include, NSH);
  assert.ok(fs.existsSync(path.join(ROOT, NSH)));
  assert.equal(builder.nsis.deleteAppDataOnUninstall, false, 'the customer data is still kept');
});

test('INS-03: the names in the uninstall step are the ones the app writes', () => {
  assert.equal(define('JARVIS_TASK_FOLDER'), constIn('electron/services/os-reminders.js', 'FOLDER'));
  assert.equal(define('JARVIS_TASK_PREFIX'), constIn('electron/services/os-reminders.js', 'PREFIX'));
  // Electron's setLoginItemSettings names the Run value after the AppUserModelId by default.
  assert.equal(define('JARVIS_RUN_VALUE'), constIn('electron/main.js', 'APP_ID'));
  assert.match(read('electron/main.js'), /app\.setAppUserModelId\(APP_ID\)/);
  assert.doesNotMatch(read('electron/services/launch-at-login.js'), /\bname\s*:/, 'no other Run value name is passed');
});

test('INS-03: a real uninstall deletes only reminder-* tasks and the Run value; an update deletes nothing', () => {
  const body = macro();
  // Guarded by the --updated flag electron-builder passes to the old uninstaller during an update.
  const guard = body.indexOf('${GetOptions} $R0 "--updated" $R1');
  const open = body.indexOf('${if} ${Errors}');
  const close = body.lastIndexOf('${endIf}');
  assert.ok(guard >= 0 && open > guard && close > open, 'the cleanup sits inside the not-an-update branch');
  const inner = body.slice(open, close);
  for (const line of [
    'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "${JARVIS_RUN_VALUE}"',
    'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" "${JARVIS_RUN_VALUE}"',
  ]) assert.ok(inner.includes(line), line);
  const ps = /nsExec::Exec `([^`]*)`/.exec(inner);
  assert.ok(ps, 'the task cleanup runs through nsExec (hidden, no window)');
  const cmd = ps[1].replace(/\$\$/g, '$');
  assert.match(cmd, /^"\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe" -NoProfile -NonInteractive /);
  assert.match(cmd, /GetFolder\('\\\$\{JARVIS_TASK_FOLDER\}'\)/);
  assert.match(cmd, /Where-Object \{ \$_ -like '\$\{JARVIS_TASK_PREFIX\}\*' \}/, 'only reminder-* names');
  assert.match(cmd, /foreach \(\$n in \$names\) \{ try \{ \$f\.DeleteTask\(\$n, 0\)/);
  assert.equal((cmd.match(/DeleteTask\(/g) || []).length, 1, 'no other task is deleted');
  assert.match(cmd, /if \(@\(\$f\.GetTasks\(1\)\)\.Count -eq 0 -and @\(\$f\.GetFolders\(0\)\)\.Count -eq 0\) \{ try \{ \$s\.GetFolder\('\\'\)\.DeleteFolder\('\$\{JARVIS_TASK_FOLDER\}', 0\)/,
    'the folder goes only when it is empty');
  assert.match(cmd, /exit 0"$/, 'a leftover task never fails the uninstall');
  // Nothing else: no data folders, no other registry keys.
  assert.doesNotMatch(body, /\$APPDATA|\$LOCALAPPDATA|\$DOCUMENTS|RMDir|Delete "|DeleteRegKey/);
  assert.doesNotMatch(cmd, /Remove-Item|Unregister-ScheduledTask|schtasks/);
  // Registers are saved and restored for the template code that runs after the macro.
  assert.match(body, /^ {2}Push \$R0\n {2}Push \$R1\n {2}Push \$R2\n/);
  assert.match(body, /\n {2}Pop \$R2\n {2}Pop \$R1\n {2}Pop \$R0\n$/);
});

test('INS-03: the customer docs say how to clean up on Linux, with the names the code uses', () => {
  const readme = read('README.md');
  const at = readme.indexOf('## Uninstall');
  assert.ok(at > 0, 'README.md has an Uninstall section');
  const section = readme.slice(at, readme.indexOf('\n## ', at + 5));
  const unit = constIn('electron/services/os-reminders.js', 'UNIT_PREFIX');
  assert.ok(section.includes(`~/.config/systemd/user/${unit}*.timer`), 'timer units');
  assert.ok(section.includes(`~/.config/systemd/user/timers.target.wants/${unit}*.timer`), 'the enable links');
  assert.ok(section.includes(`~/.config/systemd/user/${unit}*.service`), 'service units');
  assert.match(read('electron/services/launch-at-login.js'), /'autostart'\), 'jarvis\.desktop'\)/);
  assert.ok(section.includes('~/.config/autostart/jarvis.desktop'), 'autostart file');
  assert.match(section, /\\Jarvis/, 'the Windows part names the task folder');
});

function makensis() {
  const base = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache', 'nsis');
  if (process.platform !== 'win32' || !base || !fs.existsSync(base)) return null;
  for (const d of fs.readdirSync(base)) {
    const exe = path.join(base, d, 'Bin', 'makensis.exe');
    if (/^nsis-\d/.test(d) && fs.existsSync(exe)) return exe;
  }
  return null;
}

test('INS-03: the macro compiles with the NSIS that electron-builder uses (compiled, never run)', { skip: makensis() ? false : 'makensis not on this PC' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins03-'));
  try {
    const script = [
      'Unicode true', 'RequestExecutionLevel user', '!include LogicLib.nsh', '!include FileFunc.nsh',
      '!define PRODUCT_NAME "Jarvis"', `!include "${path.join(ROOT, NSH)}"`,
      `OutFile "${path.join(dir, 'never-run.exe')}"`, `InstallDir "${dir}"`,
      'Section "x"', '  WriteUninstaller "$INSTDIR\\u.exe"', 'SectionEnd',
      'Section "un.x"', '  !insertmacro customUnInstall', 'SectionEnd', '',
    ].join('\r\n');
    const nsi = path.join(dir, 't.nsi');
    fs.writeFileSync(nsi, script);
    const r = spawnSync(makensis(), ['/V2', '/WX', nsi], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
