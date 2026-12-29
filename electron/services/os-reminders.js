// Reminders that fire even when Jarvis is closed (Windows: Task Scheduler; Linux: systemd user timers;
// macOS: launchd user agents, electron/platform/adapters/macos/launchd-reminders.js).
//
// Linux: one pair of user units per reminder in ~/.config/systemd/user,
//   jarvis-reminder-<id>.timer    OnCalendar=<its next slot>, Persistent=true
//   jarvis-reminder-<id>.service  ExecStart=<Jarvis> --reminder=<id>
// written by this file and enabled with `systemctl --user` (argument arrays, no shell). Only files
// with that name pattern are ever written or removed. The rest of this note describes Windows; the
// rules are the same on both.
//
// Reminders live in the voice brain's harness file (~/.claude/scheduled_tasks.json,
// read through voice-reminders.js). While Jarvis runs, reminder-watch.js shows
// them. When Jarvis is closed nothing watches the file, so this service mirrors
// every reminder due in the next 7 days into Windows Task Scheduler:
//
//   \Jarvis\reminder-<id>   one task per reminder, one time trigger at its next slot
//
// At that time Windows starts Jarvis with `--reminder=<id>`:
//   - Jarvis not running: it starts quietly and reminder-watch shows the reminder
//     (main.js calls reminderWatch.fireNow(id));
//   - Jarvis running: the single-instance lock routes the argv to the running app,
//     which only runs a normal reminder-watch tick. The watch remembers every slot
//     it handled, so a reminder is never shown twice.
//
// Rules:
//   - only the reminder ID goes on the command line (checked: [A-Za-z0-9_-]); the
//     text is read from the store by the app, never passed to Windows;
//   - schtasks.exe is always spawned with an argument array (no shell); the task
//     definition is an XML file built from a fixed template with every value
//     XML-escaped;
//   - only tasks named \Jarvis\reminder-* are ever created, changed or deleted;
//   - recurring reminders: only the next slot is registered; each sync (and each
//     app launch the task causes) moves it on. They end 7 days after creation,
//     as in the harness;
//   - a task whose reminder is gone, already past or beyond 7 days is deleted.
//
// Note: command-policy.js blocks schtasks for MODEL-issued commands. This is
// the app's own code with fixed arguments, so that rule does not apply here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const cron = require('./cron');
const { osName } = require('../platform');
const { schedulerKind, launchdBackend } = require('../platform/reminders');

const MINUTE_MS = 60 * 1000;
const HORIZON_MS = 7 * 24 * 60 * MINUTE_MS;
const RECURRING_LIFE_MS = 7 * 24 * 60 * MINUTE_MS;
// The in-app watch skips slots missed by more than 2 h; the task ends then too.
const LATE_WINDOW_MS = 2 * 60 * MINUTE_MS;
// A slot this close (or already past) is left to the running app.
const MIN_LEAD_MS = 30 * 1000;
const MAX_TASKS = 50;
const FOLDER = 'Jarvis';
const PREFIX = 'reminder-';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REMINDER_ARG = '--reminder=';

const xmlEscape = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const pad = (n) => String(n).padStart(2, '0');
/** Local wall-clock time as Task Scheduler wants it (no offset = local time). */
function localStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const taskName = (id) => `\\${FOLDER}\\${PREFIX}${id}`;

/** The reminder id passed as `--reminder=<id>` in argv, or null. */
function reminderIdFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(REMINDER_ARG)) continue;
    const id = arg.slice(REMINDER_ARG.length);
    return ID_RE.test(id) ? id : null;
  }
  return null;
}

/** Next slot (epoch ms) of `reminder` strictly after `nowMs` within the horizon, or null. */
function nextSlot(reminder, nowMs, horizonMs = HORIZON_MS) {
  if (!reminder || typeof reminder.cron !== 'string') return null;
  const createdAt = Number.isFinite(reminder.createdAt) && reminder.createdAt > 0 ? reminder.createdAt : 0;
  const after = nowMs + MIN_LEAD_MS;
  let at = null;
  if (!reminder.recurring) {
    at = cron.oneShotTime(reminder.cron, createdAt, nowMs);
    if (at === null) at = cron.nextAfter(reminder.cron, new Date((createdAt > 0 ? createdAt : nowMs) - MINUTE_MS))?.getTime() ?? null;
    // A one-shot whose slot is past is done (or the app's to show): no task.
  } else {
    at = cron.nextAfter(reminder.cron, new Date(after))?.getTime() ?? null;
    if (at !== null && createdAt > 0 && at > createdAt + RECURRING_LIFE_MS) at = null;
  }
  if (at === null || at <= after || at > nowMs + horizonMs) return null;
  return at;
}

/** id → slot for every reminder that should have a task now. */
function plan(items, nowMs, horizonMs = HORIZON_MS) {
  const wanted = new Map();
  for (const reminder of Array.isArray(items) ? items : []) {
    if (!reminder || typeof reminder.id !== 'string' || !ID_RE.test(reminder.id)) continue;
    const slot = nextSlot(reminder, nowMs, horizonMs);
    if (slot !== null && !wanted.has(reminder.id)) wanted.set(reminder.id, slot);
    if (wanted.size >= MAX_TASKS) break;
  }
  return wanted;
}

/** Task definition XML. `launch` = { command, args: string[] } of the Jarvis exe. */
function taskXml({ id, slot, launch }) {
  if (!ID_RE.test(id)) throw new TypeError('bad reminder id');
  const quoteArg = (arg) => {
    const s = String(arg);
    if (/["\r\n]/.test(s)) throw new TypeError('argument with a quote or line break');
    return /[\s]/.test(s) || s === '' ? `"${s}"` : s;
  };
  const args = [...(launch.args || []), `${REMINDER_ARG}${id}`].map(quoteArg).join(' ');
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <Description>Jarvis reminder. Created and removed by the Jarvis app.</Description>',
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <TimeTrigger>',
    `      <StartBoundary>${localStamp(slot)}</StartBoundary>`,
    `      <EndBoundary>${localStamp(slot + LATE_WINDOW_MS)}</EndBoundary>`,
    '      <Enabled>true</Enabled>',
    '    </TimeTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <WakeToRun>false</WakeToRun>',
    // Jarvis keeps running after it is started: never stop it after a time limit.
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <DeleteExpiredTaskAfter>PT1H</DeleteExpiredTaskAfter>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xmlEscape(launch.command)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** Default runner: schtasks.exe with an argument array, never a shell. */
function defaultRunner(args, { timeoutMs = 15000 } = {}) {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: timeoutMs, shell: false, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

// ── Linux: systemd user timers ──────────────────────────────────────────────

const UNIT_PREFIX = 'jarvis-reminder-';
const unitName = (id, kind) => `${UNIT_PREFIX}${id}.${kind}`;

/** One ExecStart word: quoted, with systemd's specifier and escape characters made literal. */
function systemdWord(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
}

/** OnCalendar wants local wall-clock time as `YYYY-MM-DD HH:MM:SS`. */
const calendarStamp = (ms) => localStamp(ms).replace('T', ' ');

function linuxUnits({ id, slot, launch }) {
  if (!ID_RE.test(id)) throw new Error('bad reminder id');
  const words = [launch.command, ...(launch.args || []), `${REMINDER_ARG}${id}`].map(systemdWord).join(' ');
  const service = ['[Unit]', `Description=Jarvis reminder ${id}`, '', '[Service]', 'Type=simple', `ExecStart=${words}`, ''].join('\n');
  const timer = [
    '[Unit]', `Description=Jarvis reminder ${id}`, '',
    '[Timer]', `OnCalendar=${calendarStamp(slot)}`, 'AccuracySec=1s', 'Persistent=true', `Unit=${unitName(id, 'service')}`, '',
    '[Install]', 'WantedBy=timers.target', '',
  ].join('\n');
  return { service, timer };
}

/** Default Linux runner: systemctl --user with an argument array, never a shell. */
function defaultSystemctl(args, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    execFile('systemctl', ['--user', ...args], { timeout: timeoutMs, shell: false, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

function linuxBackend({ launch, unitDir, systemctl = defaultSystemctl, fsImpl = fs }) {
  const run = async (args) => {
    const res = await systemctl(args);
    if (res.code !== 0) throw new Error((res.stderr || res.stdout || '').trim() || `systemctl exit ${res.code}`);
  };
  return {
    async list() {
      let names = [];
      try { names = fsImpl.readdirSync(unitDir); } catch { return []; }
      const ids = [];
      for (const name of names) {
        if (!name.startsWith(UNIT_PREFIX) || !name.endsWith('.timer')) continue;
        const id = name.slice(UNIT_PREFIX.length, -'.timer'.length);
        if (ID_RE.test(id)) ids.push(id);
      }
      return ids;
    },
    async create(id, slot) {
      const units = linuxUnits({ id, slot, launch });
      fsImpl.mkdirSync(unitDir, { recursive: true });
      fsImpl.writeFileSync(path.join(unitDir, unitName(id, 'service')), units.service, 'utf8');
      fsImpl.writeFileSync(path.join(unitDir, unitName(id, 'timer')), units.timer, 'utf8');
      await run(['daemon-reload']);
      // restart, not start: an already-loaded timer must pick up its new time.
      await run(['enable', unitName(id, 'timer')]);
      await run(['restart', unitName(id, 'timer')]);
    },
    async remove(id) {
      if (!ID_RE.test(id)) return;
      try { await run(['disable', '--now', unitName(id, 'timer')]); } catch { /* not loaded: the files are still removed */ }
      for (const kind of ['timer', 'service']) {
        try { fsImpl.unlinkSync(path.join(unitDir, unitName(id, kind))); } catch { /* already gone */ }
      }
      await run(['daemon-reload']);
    },
  };
}

/** Names of our tasks from `schtasks /Query /FO CSV /NH` output: id list. */
function parseTaskList(csv) {
  const ids = new Set();
  const prefix = `\\${FOLDER}\\${PREFIX}`.toLowerCase();
  for (const line of String(csv || '').split(/\r?\n/)) {
    const match = /^"([^"]*)"/.exec(line.trim());
    if (!match) continue;
    const name = match[1];
    if (!name.toLowerCase().startsWith(prefix)) continue;
    const id = name.slice(prefix.length);
    if (ID_RE.test(id)) ids.add(id);
  }
  return [...ids];
}

function createOsReminders({
  readReminders,
  launch,
  stateFile,
  runner = defaultRunner,
  platform = process.platform,
  tmpDir = os.tmpdir(),
  now = () => Date.now(),
  log = console,
  horizonMs = HORIZON_MS,
  watchFile = null,
  intervalMs = 10 * 60 * 1000,
  debounceMs = 3000,
  unitDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user'),
  systemctl = undefined,
  agentDir = undefined,
  launchctl = undefined,
  uid = undefined,
} = {}) {
  if (typeof readReminders !== 'function') throw new TypeError('readReminders is required');
  if (!launch || typeof launch.command !== 'string' || !launch.command) throw new TypeError('launch.command is required');
  if (!stateFile) throw new TypeError('stateFile is required');
  // Which scheduler: platform/reminders.js. Windows uses schtasks below; Linux and macOS a backend.
  const kind = schedulerKind({ os: osName(platform) });
  const supported = kind !== null;
  const backend = kind === 'systemd-user'
    ? linuxBackend({ launch, unitDir, systemctl })
    : kind === 'launchd'
      ? launchdBackend({ launch, ...(agentDir ? { agentDir } : {}), ...(launchctl ? { launchctl } : {}), ...(uid !== undefined ? { uid } : {}) })
      : null;

  let running = null;
  let again = false;
  let erased = false;       // "Delete all my data" ran: nothing is scheduled again in this run
  let timer = null;
  let debounce = null;
  let watcher = null;

  // id → slot we registered last time (so an unchanged task is not rewritten each sync).
  function loadState() {
    try {
      const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (data && typeof data.tasks === 'object' && data.tasks) return data;
    } catch { /* fresh */ }
    return { version: 1, tasks: {} };
  }
  function saveState(state) {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (err) {
      log?.warn?.('[OsReminders] could not save state:', err?.message || err);
    }
  }

  async function listTasks() {
    if (backend) return backend.list();
    const res = await runner(['/Query', '/FO', 'CSV', '/NH']);
    if (res.code !== 0) throw new Error(`schtasks query failed: ${(res.stderr || '').trim() || res.code}`);
    return parseTaskList(res.stdout);
  }

  async function createTask(id, slot) {
    if (backend) return backend.create(id, slot);
    const file = path.join(tmpDir, `jarvis-reminder-${process.pid}-${id}.xml`);
    // schtasks reads UTF-16 LE with a byte order mark.
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml({ id, slot, launch }), 'utf16le')]));
    try {
      const res = await runner(['/Create', '/TN', taskName(id), '/XML', file, '/F']);
      if (res.code !== 0) throw new Error((res.stderr || res.stdout || '').trim() || `exit ${res.code}`);
    } finally {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }

  async function deleteTask(id) {
    if (!ID_RE.test(id)) return;
    if (backend) return backend.remove(id);
    const res = await runner(['/Delete', '/TN', taskName(id), '/F']);
    if (res.code !== 0) throw new Error((res.stderr || res.stdout || '').trim() || `exit ${res.code}`);
  }

  async function runSync() {
    const result = { ok: true, supported, created: [], kept: [], removed: [], errors: [] };
    if (!supported) return result;
    let raw;
    try {
      raw = await readReminders();
    } catch (err) {
      return { ...result, ok: false, errors: [`read: ${err?.message || err}`] };
    }
    // A failed read is not an empty list: every task would be deleted.
    if (raw && raw.ok === false) return { ...result, ok: false, errors: [`read: ${raw.code || 'failed'}`] };
    const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    const wanted = plan(items, now(), horizonMs);

    let existing;
    try {
      existing = new Set(await listTasks());
    } catch (err) {
      return { ...result, ok: false, errors: [err?.message || String(err)] };
    }
    const state = loadState();
    const next = { version: 1, tasks: {} };

    for (const id of existing) {
      if (wanted.has(id)) continue;
      try {
        await deleteTask(id);
        result.removed.push(id);
      } catch (err) {
        result.errors.push(`delete ${id}: ${err?.message || err}`);
      }
    }
    for (const [id, slot] of wanted) {
      if (existing.has(id) && Number(state.tasks[id]) === slot) {
        next.tasks[id] = slot;
        result.kept.push(id);
        continue;
      }
      try {
        await createTask(id, slot);
        next.tasks[id] = slot;
        result.created.push(id);
      } catch (err) {
        result.errors.push(`create ${id}: ${err?.message || err}`);
      }
    }
    saveState(next);
    result.ok = result.errors.length === 0;
    if (result.created.length || result.removed.length || result.errors.length) {
      log?.log?.(`[OsReminders] sync: ${result.created.length} set, ${result.kept.length} kept, ${result.removed.length} removed, ${result.errors.length} failed`);
    }
    for (const e of result.errors) log?.warn?.('[OsReminders]', e);
    return result;
  }

  /** Make the \Jarvis\ tasks match the store. Calls during a sync queue one more. */
  function sync() {
    // After "Delete all my data" nothing is scheduled again in this run (the sync on quit would
    // otherwise put back every task removeAll just removed: the reminders file is emptied only
    // by the next start).
    if (erased) return Promise.resolve({ ok: true, supported, created: [], kept: [], removed: [], errors: [], erased: true });
    if (running) {
      again = true;
      return running;
    }
    running = runSync().finally(() => {
      running = null;
      if (again) {
        again = false;
        sync().catch(() => {});
      }
    });
    return running;
  }

  /** Sync a moment later (many file changes in a row → one sync). */
  function syncSoon() {
    if (!supported || erased) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => { debounce = null; sync().catch(() => {}); }, debounceMs);
    if (typeof debounce.unref === 'function') debounce.unref();
  }

  function start() {
    if (!supported || timer || erased) return;
    sync().catch(() => {});
    timer = setInterval(() => { sync().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    if (watchFile) {
      try {
        // Watch the folder: the harness replaces the file, which ends a file watch.
        const dir = path.dirname(watchFile);
        const base = path.basename(watchFile).toLowerCase();
        watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
          if (!name || String(name).toLowerCase() === base) syncSoon();
        });
        watcher.on('error', () => { try { watcher?.close(); } catch { /* ignore */ } watcher = null; });
      } catch (err) {
        log?.warn?.('[OsReminders] cannot watch the reminders file:', err?.message || err);
      }
    }
  }

  /** Stop timers; the final sync on quit is the caller's (await sync()). */
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (debounce) clearTimeout(debounce);
    debounce = null;
    try { watcher?.close(); } catch { /* ignore */ }
    watcher = null;
  }

  /** "Delete all my data": stop, then remove every \\Jarvis\\reminder-* task (or Linux unit) and the state. */
  async function removeAll() {
    erased = true;
    again = false;
    stop();
    const result = { ok: true, removed: [], errors: [] };
    if (!supported) return result;
    if (running) { try { await running; } catch { /* ignore */ } }
    let existing = [];
    try { existing = await listTasks(); } catch (err) { return { ...result, ok: false, errors: [err?.message || String(err)] }; }
    for (const id of existing) {
      try { await deleteTask(id); result.removed.push(id); } catch (err) { result.errors.push(`delete ${id}: ${err?.message || err}`); }
    }
    saveState({ version: 1, tasks: {} });
    result.ok = result.errors.length === 0;
    return result;
  }

  return { start, stop, sync, syncSoon, removeAll, supported };
}

module.exports = {
  createOsReminders,
  UNIT_PREFIX,
  reminderIdFromArgv,
  nextSlot,
  plan,
  taskXml,
  parseTaskList,
  taskName,
  linuxUnits,
  REMINDER_ARG,
};
