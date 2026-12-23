'use strict';
/**
 * What the installer leaves out of the bundled runtimes for licence reasons, in one list
 * (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md). electron-builder.yml carries the same entries as
 * extraResources filters (`glob`); tools/gen-notices.js skips what they match, tools/check-package.js
 * fails a package that still holds one, and tests/node/licence-packaging.test.js keeps the YAML and
 * this list equal.
 *
 * `re` is tested against a path relative to the runtime folder, with forward slashes.
 */

const VOICE_RUNTIME = [
  {
    glob: '!venv/**/claude_agent_sdk/_bundled/**',
    re: /(^|\/)claude_agent_sdk\/_bundled(\/|$)/,
    why: "Anthropic's proprietary Claude Code CLI (LIC-02): fetched from the npm registry on the user's yes (electron/services/addons/brain-cli.js)",
  },
  {
    glob: '!venv/**/sherpa_onnx/**',
    re: /(^|\/)sherpa_onnx(\/|$)/,
    why: 'sherpa-onnx is built with espeak-ng (GPL-3.0-or-later) linked in (LIC-04): part of the offline speech pack, installed on demand',
  },
  {
    glob: '!venv/**/sherpa_onnx-*.dist-info/**',
    re: /(^|\/)sherpa_onnx-[^/]*\.dist-info(\/|$)/,
    why: 'metadata of the sherpa-onnx package above',
  },
  {
    glob: '!venv/**/sherpa_onnx_core-*.dist-info/**',
    re: /(^|\/)sherpa_onnx_core-[^/]*\.dist-info(\/|$)/,
    why: 'metadata of the sherpa-onnx native libraries above',
  },
  {
    glob: '!venv/**/sherpa-onnx*',
    re: /(^|\/)sherpa-onnx[^/]*$/,
    why: 'copies of the sherpa-onnx libraries and its command-line program in the venv Scripts/bin folder',
  },
  {
    glob: '!venv/Scripts/onnxruntime.dll',
    re: /^venv\/Scripts\/onnxruntime\.dll$/,
    why: "sherpa-onnx's own copy of ONNX Runtime beside its program (the onnxruntime package keeps its own)",
  },
  {
    glob: '!venv/**/av.libs/libx26[45]-*.dll',
    re: /(^|\/)av\.libs\/libx26[45]-[^/]*\.dll$/,
    why: 'x264 and x265 (GPL-2.0-or-later) video encoders inside PyAV (LIC-06): replaced by stand-in DLLs of our own (tools/pe-stub.js, staged by tools/prepare-dist.js)',
    replaced: true,
  },
  {
    glob: '!models/**',
    re: /^models(\/|$)/,
    why: 'offline speech models (Whisper, Piper Lessac with research-only data, Mimic 3 Bengali, the GigaSpeech wake-word model, espeak-ng data): the offline speech pack, downloaded on demand with each licence shown',
  },
];

const WAKE_RUNTIME = [
  {
    glob: '!venv/**/speech_recognition/flac-*',
    re: /(^|\/)speech_recognition\/flac-[^/]*$/,
    why: "the FLAC programs (GPL) inside SpeechRecognition, used only by its Google recognizer, which the shipped app no longer uses (LIC-12)",
  },
];

const RULES = { 'voice-runtime': VOICE_RUNTIME, 'wake-runtime': WAKE_RUNTIME, 'computer-runtime': [] };

/** The rule that leaves `relPath` (relative to `runtime`, any slashes) out of the installer, or null. */
function excludedBy(runtime, relPath) {
  const p = String(relPath).split('\\').join('/');
  return (RULES[runtime] || []).find((r) => r.re.test(p)) || null;
}

/**
 * Python packages that must never be in a shipped runtime (their distribution name, normalised),
 * with the reason. check-package.js fails on a .dist-info of any of them.
 */
const FORBIDDEN_PY = {
  'sherpa-onnx': 'links GPL-3.0 espeak-ng (offline speech pack, installed on demand)',
  'sherpa-onnx-core': 'links GPL-3.0 espeak-ng (offline speech pack, installed on demand)',
  mouseinfo: 'GPL-3.0 (LIC-07)',
  pymsgbox: 'GPL-3.0 (LIC-07)',
};

/** Licence strings that mean GPL or AGPL without a permissive choice (LGPL is allowed). */
function gplOnly(licence) {
  const s = String(licence || '');
  if (!/\b(A?GPL|GNU (Affero )?General Public)/i.test(s)) return false;
  const withoutLesser = s.replace(/\bLGPL[-\w.+]*/gi, '').replace(/GNU (Library or )?Lesser General Public License[^|,;]*/gi, '');
  if (!/\b(A?GPL|GNU (Affero )?General Public)/i.test(withoutLesser)) return false;
  // "MIT OR GPL-3.0-or-later" (jszip): the permissive licence can be chosen.
  if (/\bOR\b/.test(s) && /\b(MIT|BSD|Apache|ISC|MPL)/i.test(s)) return false;
  return true;
}

module.exports = { RULES, VOICE_RUNTIME, WAKE_RUNTIME, excludedBy, FORBIDDEN_PY, gplOnly };
