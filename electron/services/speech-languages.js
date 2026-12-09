'use strict';
/**
 * More speech languages (B8): the languages the user may add for hearing and speaking, beside Bangla
 * and English (Settings > Voice > Speech languages). The engine keeps the same list
 * (jarvis-voice/jarvis_voice/speech_languages.py; a test checks both match).
 *
 *   speak    Google's status for the language in Gemini TTS: 'ga' or 'preview' (the installed
 *            Pipecat's verified map, source docs.cloud.google.com/text-to-speech/docs/gemini-tts).
 *   offline  the offline voices on this PC are English and Bangla only, so none of these can be spoken
 *            offline; offline Whisper may hear them while the Language switch is Auto.
 *
 * The interface language stays English / Bangla: this list changes only what Jarvis hears and speaks.
 */

const MAX_EXTRA = 3;

const SPEECH_LANGUAGES = Object.freeze([
  { code: 'hi-IN', name: 'Hindi', native: 'हिन्दी', speak: 'ga' },
  { code: 'ur-PK', name: 'Urdu', native: 'اردو', speak: 'preview' },
  { code: 'ar-EG', name: 'Arabic', native: 'العربية', speak: 'ga' },
  { code: 'mr-IN', name: 'Marathi', native: 'मराठी', speak: 'ga' },
  { code: 'ta-IN', name: 'Tamil', native: 'தமிழ்', speak: 'ga' },
  { code: 'te-IN', name: 'Telugu', native: 'తెలుగు', speak: 'ga' },
  { code: 'gu-IN', name: 'Gujarati', native: 'ગુજરાતી', speak: 'preview' },
  { code: 'pa-IN', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', speak: 'preview' },
  { code: 'ne-NP', name: 'Nepali', native: 'नेपाली', speak: 'preview' },
].map(Object.freeze));

const CODES = new Set(SPEECH_LANGUAGES.map((l) => l.code));

/** A stored / sent list -> known codes only, no repeats, at most MAX_EXTRA. Anything else -> null. */
function cleanSpeechLanguages(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const item of raw) {
    const code = String(item || '');
    if (CODES.has(code) && !out.includes(code)) out.push(code);
  }
  return out.slice(0, MAX_EXTRA);
}

/** Is this patch value acceptable as it is (every code known, no repeats, not too many)? */
function validSpeechLanguages(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_EXTRA) return false;
  return raw.every((code, i) => typeof code === 'string' && CODES.has(code) && raw.indexOf(code) === i);
}

module.exports = { MAX_EXTRA, SPEECH_LANGUAGES, cleanSpeechLanguages, validSpeechLanguages };
