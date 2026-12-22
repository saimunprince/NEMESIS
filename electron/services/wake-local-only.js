'use strict';
/**
 * QA-INV-01: the wake word listener and Local-only mode.
 *
 * wake_word_bg.py has two ways to hear the name: offline (the sherpa-onnx keyword spotter, nothing
 * leaves the PC) and online (Google's speech service: the microphone audio is sent to Google).
 * In "auto" mode it goes online by itself when the offline model cannot start.
 *
 * While Local-only mode is on, the listener may only run offline:
 *   - with the offline model installed it is started with `--mode offline`, so the script fails
 *     loudly instead of falling back to the online service (wake_word_bg.py choose_mode);
 *   - without it (main.js wakePython gave `--mode online`, or no `--models-dir`) it is not started.
 *
 * Pure: no Electron, no files. main.js startWakeWord calls it with the launch arguments.
 */

const CODE = 'local_only_no_offline_wake';

/** The value after `flag` in `args`, or ''. */
function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? String(args[i + 1] ?? '') : '';
}

/**
 * @param {string[]} wakeArgs   the extra arguments main.js wakePython chose
 * @param {boolean} localOnly   Local-only mode is on
 * @returns {{ ok: true, args: string[] } | { ok: false, code: string, message: string }}
 */
function wakeArgsForLocalOnly(wakeArgs, localOnly) {
  const args = Array.isArray(wakeArgs) ? wakeArgs.map(String) : [];
  if (!localOnly) return { ok: true, args };
  const mode = (argValue(args, '--mode') || 'auto').trim().toLowerCase();
  if (mode === 'online' || !argValue(args, '--models-dir')) {
    return {
      ok: false,
      code: CODE,
      message: 'Wake word paused: Local-only mode is on and the offline wake word model is not installed, so the name is not listened for (the online recognizer would send microphone audio off this PC).',
    };
  }
  // Any --mode given is replaced: offline only, never the online fallback.
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--mode') { i += 1; continue; }
    out.push(args[i]);
  }
  out.push('--mode', 'offline');
  return { ok: true, args: out };
}

module.exports = { wakeArgsForLocalOnly, CODE };
