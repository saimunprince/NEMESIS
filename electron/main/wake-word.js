'use strict';
/**
 * The wake word: the listener's state, its settings file, which Python runs it, and start / stop with
 * the restart rules (wake-runtime venv → wake_word_bg.py). Moved out of main.js as it stood (version 1
 * split, no behaviour change); main.js makes it once and uses the names it gives back.
 *
 * `ctx` is main.js's own names: the ones read as `ctx.<name>` can change or are set after this is made.
 */

function createWakeWord(ctx) {
  const {
    RES_ROOT, fs, named, path, pythonSpawnEnv, readJson, revealMain, services, settingsFile, spawn, venvLaunch,
  } = ctx;
  const wake = { child: null, restarts: 0, timer: null, enabled: false, name: '', startedAt: 0, lastError: '', gaveUp: null, localOnlyPaused: false, paused: null };
  // T-016: a listener that keeps failing quickly is not restarted for ever. After this many quick
  // failures in a row it stops, says why (self-check, a notification), and waits for the switch.
  const WAKE_MAX_TRIES = 6;
  const WAKE_HEALTHY_MS = 5 * 60 * 1000;
  /** A short fixed word for why the listener failed (never the raw text). */
  function wakeReason(text) {
    const t = String(text || '');
    if (/input device|portaudio|-999[0-9]|microphone|no default input|errno -9/i.test(t)) return 'microphone';
    if (/model|onnx|sherpa|tokens\.txt|keywords/i.test(t)) return 'model';
    if (/modulenotfound|no module named|importerror|dll load failed/i.test(t)) return 'runtime';
    return 'unknown';
  }
  /**
   * The page's wake word line (Settings > Voice) follows a start or a stop it did not ask for: the
   * offline speech pack was installed or removed, Local-only mode was switched. Without this the line
   * stayed on "not listening yet" until Settings was opened again.
   */
  function announceWake() {
    try {
      const s = wakeStatus();
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.send('wake-word:state', { enabled: Boolean(s.enabled), running: Boolean(s.running), paused: s.paused || null });
    } catch { /* no window: Settings reads the state when it opens */ }
  }
  /** For the self-check: on, listening, restarting, or stopped after repeated failures (and why). */
  function wakeStatus() {
    const enabled = Boolean(wakeSettings().enabled);
    return { enabled, running: Boolean(wake.child), restarting: Boolean(wake.timer), gaveUp: wake.gaveUp, localOnlyPaused: Boolean(wake.localOnlyPaused), paused: wake.paused || null };
  }

  // ─── wake word (wake-runtime venv → wake_word_bg.py) ─────────────────────────

  const WAKE_FILE = () => settingsFile('wake_word_settings.json');
  function wakeSettings() { return { enabled: false, name: '', ...readJson(WAKE_FILE(), {}) }; }
  // Offline wake word: the sherpa-onnx keyword spotter in the offline speech models folder. Since the
  // licence clean-up (23 Dec 2026) the installer carries neither sherpa-onnx nor the models: they are the
  // offline speech pack (services/addons/offline-speech.js) in the data folder. A development tree keeps
  // its repo voice-runtime/models/offline.
  const WAKE_KWS_DIR = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
  function wakeModelsDir() {
    if (process.env.JARVIS_OFFLINE_MODELS) return process.env.JARVIS_OFFLINE_MODELS;
    const pack = services.addons?.offlinePaths?.() || {};
    return pack.models || path.join(RES_ROOT, 'voice-runtime', 'models', 'offline');
  }
  /** The wake runtime's site-packages (Windows: venv/Lib/site-packages; elsewhere venv/lib/pythonX.Y/site-packages). */
  function wakeSitePackages() {
    const venv = path.join(RES_ROOT, 'wake-runtime', 'venv');
    if (process.platform === 'win32') return path.join(venv, 'Lib', 'site-packages');
    try {
      const ver = fs.readdirSync(path.join(venv, 'lib')).find((d) => d.startsWith('python'));
      if (ver) return path.join(venv, 'lib', ver, 'site-packages');
    } catch { /* no wake runtime */ }
    return '';
  }
  /**
   * Which Python runs wake_word_bg.py, plus the extra arguments it needs: the voice runtime's Python
   * with the offline speech pack's packages (sherpa-onnx) and the wake runtime's site-packages (PyAudio,
   * the mic) on --extra-site, and the keyword-spotting model on --models-dir, always `--mode offline`.
   *
   * The online path (SpeechRecognition's Google recognizer with the library's built-in key, which is
   * meant for personal testing, and its GPL FLAC programs) has been removed from the script (licence
   * clean-up LIC-12, owner decision W-1, 24 Dec 2026): without the offline speech pack the listener
   * is not started and says why.
   */
  function wakePython() {
    // Same relocation as the other engines: the venv is re-pointed at the bundled interpreter on this PC.
    const models = wakeModelsDir();
    if (!fs.existsSync(path.join(models, WAKE_KWS_DIR))) return { python: null, packMissing: true };
    const voice = venvLaunch(path.join(RES_ROOT, 'voice-runtime'), 'Voice Runtime');
    if (!voice.python) {
      if (voice.problem) console.warn('[WakeWord] voice runtime unavailable for the wake word:', voice.problem);
      return null;
    }
    const sites = [services.addons?.offlinePaths?.().site, wakeSitePackages()].filter((s) => s && fs.existsSync(s));
    return { ...voice, wakeArgs: ['--models-dir', models, ...(sites.length ? ['--extra-site', sites.join(path.delimiter)] : []), '--mode', 'offline'] };
  }
  function stopWakeWord({ sync = false } = {}) {
    // BL-03: the whole tree (the venv launcher and the real interpreter), through the platform layer.
    require('../services/wake-stop').stopWakeChild(wake, { killTree: require('../platform/process-tree').killProcessTree, sync });
  }
  function startWakeWord() {
    stopWakeWord();
    const s = wakeSettings();
    wake.paused = null;
    if (!s.enabled) return;
    const py = wakePython();
    const script = path.join(RES_ROOT, 'wake_word_bg.py');
    if (py && py.packMissing) {
      // Licence clean-up: the wake word runs only offline, from the offline speech pack (Settings > Voice).
      wake.lastError = 'Wake word paused: it needs the offline speech pack, which is not installed. Settings > Voice > Offline speech pack.';
      console.log('[WakeWord] not started: offline speech pack not installed');
      wake.paused = 'no_pack';
      return;
    }
    if (!py || !fs.existsSync(script)) { console.warn('[WakeWord] runtime missing — run "pnpm engines:setup wake"'); wake.paused = 'runtime'; return; }
    // QA-INV-01: with Local-only mode on the listener runs offline only (services/wake-local-only.js);
    // without the offline model it is not started, so no microphone audio goes to the online recognizer.
    const lo = require('../services/wake-local-only').wakeArgsForLocalOnly(py.wakeArgs, require('../services/local-only').enabled());
    if (!lo.ok) {
      wake.localOnlyPaused = true;
      wake.paused = 'local_only';
      wake.lastError = lo.message;
      console.log(`[WakeWord] not started: ${lo.code}`);
      return;
    }
    wake.localOnlyPaused = false;
    const name = String(s.name || '').replace(/[^\p{L}\p{M} ]/gu, '').trim();
    // --parent-pid: the listener holds the microphone, so it ends itself if this process dies without stopping it.
    const args = [script, ...(name ? ['--name', name] : []), ...lo.args, '--parent-pid', String(process.pid)];
    console.log('[WakeWord] starting', py.python, args.join(' '));
    const child = spawn(py.python, args, { windowsHide: true, env: { ...pythonSpawnEnv(process.env, py), PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' } });
    wake.child = child;
    wake.startedAt = Date.now();
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { console.log('[WakeWord]', line); continue; }
        if (msg.type === 'WAKE_WORD') { console.log('[WakeWord] detected'); try { ctx.mainWindow?.webContents.send('wake-word-detected', msg); } catch { /* ignore */ } if (!services.cockpitUi?.status().showing) revealMain(); }
        else {
          console.log('[WakeWord]', msg.type, msg.msg || '');
          if (/error/i.test(String(msg.type))) wake.lastError = String(msg.msg || msg.type).slice(0, 300);
        }
      }
    });
    child.stderr.on('data', (d) => {
      const text = d.toString().trim().slice(0, 500);
      console.log('[WakeWord][stderr]', text);
      if (text) wake.lastError = text.slice(-300);
    });
    // A listener that cannot start at all is treated like one that stopped.
    // spawn itself failed (ENOENT / EACCES): no 'exit' retry follows, so it is a give-up the self-check can show.
    child.on('error', (err) => {
      console.warn('[WakeWord] could not start:', err?.message || err);
      if (wake.child !== child) return;
      wake.child = null;
      if (ctx.quitting || !wakeSettings().enabled) return;
      wake.lastError = String(err?.message || err).slice(0, 300);
      wake.gaveUp = { at: Date.now(), reason: 'runtime', tries: wake.restarts };
      try {
        services.notifyCenter?.notify?.({
          key: 'wake-word-gave-up',
          title: ctx.noticeText('wake.stopped.title'),
          body: ctx.noticeText('wake.stopped.noStart'),
          priority: 'normal',
        });
      } catch { /* the log line above is enough */ }
    });
    child.on('exit', (code) => {
      if (wake.child !== child) return;
      wake.child = null;
      if (!wakeSettings().enabled || ctx.quitting) return;
      // A listener that ran a good while was healthy: its failure starts the count again.
      if (Date.now() - wake.startedAt > WAKE_HEALTHY_MS) wake.restarts = 0;
      if (wake.restarts >= WAKE_MAX_TRIES) {
        const reason = wakeReason(wake.lastError);
        wake.gaveUp = { at: Date.now(), reason, tries: wake.restarts };
        console.warn(`[WakeWord] gave up after ${wake.restarts} quick failures in a row (${reason}); switch it off and on to try again`);
        try {
          services.notifyCenter?.notify?.({
            key: 'wake-word-gave-up',
            // The words are in notice-strings.js ('wake.stopped.*', English and Bangla); the name goes in through named().
            title: ctx.noticeText('wake.stopped.title'),
            body: named(ctx.noticeText(reason === 'microphone' ? 'wake.stopped.microphone' : 'wake.stopped.other')),
            priority: 'normal',
          });
        } catch { /* the log line above is enough */ }
        return;
      }
      const delay = Math.min(60000, 2000 * 2 ** Math.min(wake.restarts++, 5));
      console.warn(`[WakeWord] exited (${code}); restart in ${delay}ms`);
      wake.timer = setTimeout(startWakeWord, delay);
    });
  }

  return {
    wake, announceWake, wakeStatus, WAKE_FILE, wakeSettings, wakeModelsDir, stopWakeWord, startWakeWord,
  };
}

module.exports = { createWakeWord };
