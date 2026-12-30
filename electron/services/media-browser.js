'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// "Play a song / video": find it (media-finder), open the video's own page in the user's default
// browser, and steer whatever is playing (pause, play, next, previous) through the system's media
// sessions: the Windows media transport controls, or MPRIS through playerctl on Linux.
// Jarvis has no player of its own.

const { execFile, spawn } = require('child_process');
const path = require('path');
const finder = require('./media-finder');
const { openOutsideUrlOrThrow } = require('./outside-url');
const { osName } = require('../platform');

const ACTIONS = ['pause', 'resume', 'next', 'previous', 'quiet'];
const HINT_MAX = 200;
const WIN_TIMEOUT_MS = 9000;
const PLAYERCTL_TIMEOUT_MS = 4000;

// The OS, read each time it is asked (tests switch it between calls).
const osNow = () => osName(process.platform);

const unknownAction = (action) => `Unknown media action "${action}"`;

// Answers of the media-control layer.
const miss = (action, reason, error) => (error === undefined ? { ok: false, action, reason } : { ok: false, action, reason, error });
const broke = (action, error) => miss(action, 'error', error);
// Answers of the service, as the tool layer sees them.
const nope = (code, error) => ({ ok: false, code, error });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- Windows ----

// PowerShell 5.1 over the WinRT GlobalSystemMediaTransportControlsSessionManager. The two values
// that change per call are put in as fixed literals: the action (from ACTIONS only) and the hint
// (base64 of its UTF-8 bytes), so no outside text ever becomes script code.
const SMTC_BODY = [
  '$reply = [ordered]@{ ok = $false; action = $action }',
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  "$ErrorActionPreference = 'Stop'",
  'function Send-Reply { Write-Output (ConvertTo-Json -InputObject $reply -Compress) }',
  'try {',
  '  Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  "  $ns = 'Windows.Media.Control.GlobalSystemMediaTransportControlsSession'",
  "  $winrt = ', Windows.Media.Control, ContentType=WindowsRuntime'",
  "  $mgrClass = [Type]::GetType($ns + 'Manager' + $winrt)",
  "  $propClass = [Type]::GetType($ns + 'MediaProperties' + $winrt)",
  '  # The one AsTask overload that takes an IAsyncOperation<T>.',
  '  $extensions = [System.WindowsRuntimeSystemExtensions]',
  '  $toTask = $null',
  '  foreach ($candidate in $extensions.GetMethods()) {',
  '    $params = $candidate.GetParameters()',
  "    if ($params.Count -ne 1 -or $candidate.Name -ne 'AsTask' -or -not $candidate.IsGenericMethodDefinition) { continue }",
  "    if ($params[0].ParameterType.ToString() -like 'Windows.Foundation.IAsyncOperation*') { $toTask = $candidate; break }",
  '  }',
  '  function Wait-Result($pending, $kind) {',
  '    $job = $toTask.MakeGenericMethod(@($kind)).Invoke($null, @($pending))',
  "    if (-not $job.Wait(4000)) { throw 'media API timeout' }",
  '    $job.Result',
  '  }',
  '  function Get-Letters([string]$s) { if ([string]::IsNullOrEmpty($s)) { return \'\' }; $s.ToLowerInvariant() -replace \'[^\\p{L}\\p{Nd}]\', \'\' }',
  '  function Get-Title($one) {',
  "    $name = ''",
  '    try { $info = Wait-Result $one.TryGetMediaPropertiesAsync() $propClass; if ($info -and $info.Title) { $name = [string]$info.Title } } catch { }',
  '    $name',
  '  }',
  '  $hub = Wait-Result $mgrClass::RequestAsync() $mgrClass',
  '  $focus = $hub.GetCurrentSession()',
  '  $needle = Get-Letters $hint',
  '  $rows = New-Object System.Collections.ArrayList',
  '  foreach ($one in $hub.GetSessions()) {',
  '    $heading = Get-Title $one',
  '    $letters = Get-Letters $heading',
  '    $near = $false',
  '    if ($needle.Length -ge 4 -and $letters.Length -ge 4) { $near = $letters.Contains($needle) -or $needle.Contains($letters) }',
  '    $state = $one.GetPlaybackInfo().PlaybackStatus.ToString()',
  '    $isFocus = ($null -ne $focus) -and ($focus.SourceAppUserModelId -eq $one.SourceAppUserModelId)',
  '    [void]$rows.Add(@{ s = $one; app = [string]$one.SourceAppUserModelId; title = $heading; state = $state; focus = $isFocus; near = $near })',
  '  }',
  "  $live = @($rows | Where-Object { $_.state -eq 'Playing' })",
  "  $held = @($rows | Where-Object { $_.state -eq 'Paused' })",
  '  function First-Of($pool, [string]$flag) { foreach ($r in $pool) { if ($r[$flag]) { return $r } }; return $null }',
  '  function Pick-From($pool) {',
  "    $r = First-Of $pool 'near'; if ($r) { return $r }",
  "    $r = First-Of $pool 'focus'; if ($r) { return $r }",
  '    if ($pool.Count -gt 0) { return $pool[0] }',
  '    return $null',
  '  }',
  '  $chosen = $null',
  '  $worked = $false',
  '  switch ($action) {',
  "    'quiet' {",
  '      $n = 0',
  '      foreach ($r in $live) { if (Wait-Result $r.s.TryPauseAsync() ([bool])) { $n++ } }',
  '      $reply.ok = $true; $reply.paused = $n; Send-Reply; return',
  '    }',
  '  }',
  "  if ($rows.Count -eq 0) { $reply.reason = 'none'; Send-Reply; return }",
  '  switch ($action) {',
  "    'pause' {",
  '      $chosen = Pick-From $live',
  "      if ($null -eq $chosen) { $reply.ok = $true; $reply.already = 'paused'; Send-Reply; return }",
  '      $worked = Wait-Result $chosen.s.TryPauseAsync() ([bool])',
  '    }',
  "    'resume' {",
  '      if ($live.Count -gt 0) {',
  "        $reply.ok = $true; $reply.already = 'playing'; $reply.title = $live[0].title; $reply.app = $live[0].app",
  '        Send-Reply; return',
  '      }',
  '      $chosen = Pick-From $held',
  "      if ($null -eq $chosen) { $reply.reason = 'none'; Send-Reply; return }",
  '      $worked = Wait-Result $chosen.s.TryPlayAsync() ([bool])',
  '    }',
  '    default {',
  "      $chosen = First-Of $rows 'near'",
  '      if ($null -eq $chosen -and $live.Count -gt 0) { $chosen = $live[0] }',
  "      if ($null -eq $chosen) { $chosen = First-Of $rows 'focus' }",
  '      if ($null -eq $chosen) { $chosen = $rows[0] }',
  "      if ($action -eq 'next') { $op = $chosen.s.TrySkipNextAsync() } else { $op = $chosen.s.TrySkipPreviousAsync() }",
  '      $worked = Wait-Result $op ([bool])',
  '      $tries = 0',
  '      while ($tries -lt 12) {',
  '        $tries++',
  '        Start-Sleep -Milliseconds 250',
  '        $now = Get-Title $chosen.s',
  "        if ($now -and $now -ne $chosen.title) { $chosen.title = $now; break }",
  '      }',
  '    }',
  '  }',
  '  $reply.ok = [bool]$worked; $reply.title = $chosen.title; $reply.app = $chosen.app',
  '  Send-Reply',
  '} catch {',
  "  $reply = [ordered]@{ ok = $false; action = $action; reason = 'error'; error = [string]$_.Exception.Message }",
  '  Send-Reply',
  '}',
];

function buildSmtcScript(action, hint = '') {
  if (!ACTIONS.includes(action)) throw new Error(unknownAction(action));
  const hint64 = Buffer.from(String(hint || '').slice(0, HINT_MAX), 'utf8').toString('base64');
  return [
    `$action = '${action}'`,
    `$hint = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${hint64}'))`,
    ...SMTC_BODY,
  ].join('\r\n');
}

function powershellExe() {
  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function runWindows(action, hint) {
  let script;
  try {
    script = buildSmtcScript(action, hint);
  } catch (err) {
    return Promise.resolve(broke(action, err.message));
  }
  const encoded = Buffer.from(script, 'utf16le').toString('base64');

  return new Promise((resolve) => {
    let finished = false;
    let watchdog = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      resolve(result);
    };

    let ps;
    try {
      const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
      psArgs.push('-EncodedCommand', encoded);
      ps = spawn(powershellExe(), psArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      finish(broke(action, err.message));
      return;
    }

    const pieces = [];
    ps.stdout.on('data', (piece) => pieces.push(piece));
    ps.on('error', (err) => finish(broke(action, err.message)));
    ps.on('close', () => {
      // The answer is the last line with text on it (a BOM is dropped).
      const rows = Buffer.concat(pieces).toString('utf8').split('\n');
      let lastRow = '';
      for (let i = rows.length - 1; i >= 0 && !lastRow; i -= 1) lastRow = rows[i].replace(/^\uFEFF/, '').trim();
      let parsed = null;
      try { parsed = JSON.parse(lastRow); } catch { parsed = null; }
      finish(parsed || broke(action, 'no answer from media control'));
    });
    watchdog = setTimeout(() => {
      try { ps.kill(); } catch { /* already gone */ }
      finish(miss(action, 'timeout'));
    }, WIN_TIMEOUT_MS);
  });
}

// ------------------------------------------------------------------ Linux ----

function playerctl(run, args) {
  return new Promise((resolve) => {
    run('playerctl', args, { timeout: PLAYERCTL_TIMEOUT_MS }, (err, stdout) => {
      const out = stdout == null ? '' : String(stdout);
      if (!err) { resolve({ code: 0, missing: false, out }); return; }
      resolve({ code: typeof err.code === 'number' ? err.code : 1, missing: err.code === 'ENOENT', out });
    });
  });
}

async function runMediaControlLinux(action, hint = '', run = execFile) {
  if (!ACTIONS.includes(action)) return broke(action, unknownAction(action));

  const listing = await playerctl(run, ['--list-all']);
  if (listing.missing) return miss(action, 'unsupported', 'playerctl is not installed');
  const names = listing.out.split('\n').map((l) => l.trim()).filter(Boolean);

  const ask = async (name, ...rest) => playerctl(run, ['-p', name, ...rest]);
  const statusOf = async (name) => (await ask(name, 'status')).out.trim();
  const titleOf = async (name) => (await ask(name, 'metadata', 'title')).out.trim();

  if (action === 'quiet') {
    let paused = 0;
    for (const name of names) {
      if (await statusOf(name) !== 'Playing') continue;
      if ((await ask(name, 'pause')).code === 0) paused += 1;
    }
    return { ok: true, action, paused };
  }
  if (!names.length) return miss(action, 'none');

  const players = [];
  for (const name of names) players.push({ name, status: await statusOf(name), title: await titleOf(name) });

  const wanted = String(hint || '').toLowerCase().slice(0, HINT_MAX);
  const matches = (p) => {
    if (!wanted || !p.title) return false;
    const t = p.title.toLowerCase();
    return t.includes(wanted) || wanted.includes(t);
  };
  const target = players.find(matches)
    || players.find((p) => p.status === 'Playing')
    || players.find((p) => p.status === 'Paused')
    || players[0];

  const isPlaying = target.status === 'Playing';
  const nothingToDo = (action === 'pause' && !isPlaying) || (action === 'resume' && isPlaying);
  if (nothingToDo) {
    const already = isPlaying ? 'playing' : 'paused';
    return { ok: true, action, already, title: target.title, app: target.name };
  }

  const verb = action === 'resume' ? 'play' : action; // playerctl says "play"; the rest match
  if ((await ask(target.name, verb)).code !== 0) {
    return broke(action, 'the player did not take the command');
  }

  let { title } = target;
  if (action === 'next' || action === 'previous') {
    for (let i = 0; i < 8; i += 1) {
      await delay(250);
      const now = await titleOf(target.name);
      if (now && now !== target.title) { title = now; break; }
    }
  }
  return { ok: true, action, title, app: target.name };
}

/** Steer the system's media sessions. Never rejects. */
async function runMediaControl(action, hint = '') {
  const system = osNow();
  if (system === 'linux') {
    try {
      return await runMediaControlLinux(action, hint);
    } catch (err) {
      return broke(action, err && err.message);
    }
  }
  if (system !== 'windows') return miss(action, 'unsupported');
  return runWindows(action, hint);
}

// ----------------------------------------------------------- the service ----

const DONE_TEXT = {
  pause: 'Paused.',
  resume: 'Playing again.',
  next: 'Skipped to the next video.',
  previous: 'Went back.',
};

function createMediaBrowser(opts = {}) {
  const search = finder.createMediaFinder({ fetchImpl: opts.fetchImpl });
  const control_ = opts.mediaControl || runMediaControl;
  const openUrl = opts.openExternal || ((url) => openOutsideUrlOrThrow(require('electron').shell, url));
  const logger = opts.log || console;
  const warn = (msg) => { if (logger && typeof logger.warn === 'function') logger.warn(msg); };
  const locked = () => typeof opts.isFaceLocked === 'function' && Boolean(opts.isFaceLocked());

  let last = null; // { mode, query, items, title }

  const LOCKED = nope('LOCKED', 'Jarvis is locked right now.');

  // What the model is told about one video.
  function brief({ title, channel, platform: site, duration, published, live }) {
    const named = finder.PLATFORM_NAMES[site] || site;
    return { live, published, duration, platform: named, channel, title };
  }

  async function openItem(item) {
    const url = item && item.pageUrl;
    if (!url || !finder.isAllowedExternal(url)) {
      return nope('UNSUPPORTED_LINK', 'This video link cannot be opened.');
    }
    // Never two sounds at once: pause whatever plays before the new page opens.
    try {
      const hush = await control_('quiet');
      if (hush && !hush.ok && hush.reason !== 'unsupported') warn(`[MediaBrowser] quiet: ${hush.reason || 'failed'}`);
    } catch (err) {
      warn(`[MediaBrowser] quiet: ${err && err.message}`);
    }
    try {
      await openUrl(url);
    } catch (err) {
      const why = err && err.message;
      warn(`[MediaBrowser] browser did not open: ${why}`);
      return nope('BROWSER_FAILED', `The browser did not open (${why}).`);
    }
    return { ok: true };
  }

  async function play(args = {}) {
    if (locked()) return LOCKED;
    const text = (v) => (typeof v === 'string' ? v : '');
    const request = { query: text(args.query), mode: args.mode, url: text(args.url) };
    request.platform = args.platform;
    request.related = false;

    let found;
    try {
      found = await search.find(request);
    } catch (err) {
      const why = err && err.message;
      warn(`[MediaBrowser] search failed: ${why}`);
      if (err && err.code) return nope(err.code, why);
      return nope('SEARCH_FAILED', `Could not reach YouTube right now (${why}). Check the internet connection.`);
    }

    const items = (found && found.items) || [];
    const item = items[0];
    const opened = await openItem(item);
    if (!opened.ok) return opened;

    const { mode } = found;
    last = { mode, items, title: item.title, query: request.query || item.title };
    const list = mode !== 'latest' ? [] : items.slice(0, 7).map((it, i) => Object.assign({ n: i + 1 }, brief(it)));
    return { ok: true, mode, query: last.query, notice: found.notice || '', playing: brief(item), list };
  }

  async function pick(number) {
    if (locked()) return LOCKED;
    const n = Math.floor(Number(number));
    const item = last && last.items ? last.items[n - 1] : undefined;
    if (!item) {
      const error = last ? `There is no number ${n} in the last list.` : 'Nothing was searched yet.';
      return nope('NO_LIST', error);
    }
    const opened = await openItem(item);
    if (!opened.ok) return opened;
    last.title = item.title;
    return { ok: true, result: 'Opened it in their browser.', playing: brief(item) };
  }

  async function control(args = {}) {
    let action = String((args && args.action) || '').toLowerCase();
    if (action === 'close' || action === 'stop') action = 'pause';
    if (action === 'pick') return pick(args.number);
    if (!Object.prototype.hasOwnProperty.call(DONE_TEXT, action)) {
      return nope('BAD_ACTION', `Unknown action "${action}".`);
    }

    const answer = (await control_(action, (last && last.title) || '')) || {};
    if (!answer.ok) {
      if (answer.reason === 'none') {
        return nope('NOTHING_PLAYING', 'Nothing is playing in the browser right now.');
      }
      if (answer.reason === 'unsupported') {
        const error = osNow() === 'linux'
          ? 'Media control needs the `playerctl` program, which is not installed on this PC.'
          : 'Media control works on Windows and Linux only.';
        return nope('UNSUPPORTED', error);
      }
      return nope('CONTROL_FAILED', 'The browser did not take the command. They can use the play/pause button there.');
    }

    if ((action === 'next' || action === 'previous') && answer.title) {
      if (!last) last = { items: [] };
      last.title = answer.title;
    }

    let result = DONE_TEXT[action];
    if (answer.already === 'paused') result = 'It was already paused.';
    else if (answer.already === 'playing') result = 'It is already playing.';

    const reply = { ok: true, result };
    if (answer.title && action !== 'pause') reply.playing = { title: String(answer.title).slice(0, HINT_MAX) };
    return reply;
  }

  function register() {
    const ipc = require('electron').ipcMain;
    // A missing argument is read as {}.
    ipc.handle('media:control', (_evt, payload) => control(payload || {}));
    ipc.handle('media:play', (_evt, payload) => play(payload || {}));
  }

  return { register, play, control };
}

module.exports = { buildSmtcScript, runMediaControlLinux, runMediaControl, createMediaBrowser };
