/**
 * More speech languages (B8): the same list as electron/services/speech-languages.js and the engine's
 * jarvis_voice/speech_languages.py (tests check all three match). Only what Jarvis hears and speaks;
 * the interface stays English / Bangla.
 *
 * speak: Google's status for the language in Gemini TTS ('ga' or 'preview'). None of these has an
 * offline voice on this PC (offline voices: English and Bangla).
 */
export interface SpeechLanguage {
  code: string;
  name: string;
  native: string;
  speak: 'ga' | 'preview';
}

export const MAX_SPEECH_LANGUAGES = 3;

export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = [
  { code: 'hi-IN', name: 'Hindi', native: 'हिन्दी', speak: 'ga' },
  { code: 'ur-PK', name: 'Urdu', native: 'اردو', speak: 'preview' },
  { code: 'ar-EG', name: 'Arabic', native: 'العربية', speak: 'ga' },
  { code: 'mr-IN', name: 'Marathi', native: 'मराठी', speak: 'ga' },
  { code: 'ta-IN', name: 'Tamil', native: 'தமிழ்', speak: 'ga' },
  { code: 'te-IN', name: 'Telugu', native: 'తెలుగు', speak: 'ga' },
  { code: 'gu-IN', name: 'Gujarati', native: 'ગુજરાતી', speak: 'preview' },
  { code: 'pa-IN', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', speak: 'preview' },
  { code: 'ne-NP', name: 'Nepali', native: 'नेपाली', speak: 'preview' },
];

export function speechLanguage(code: string): SpeechLanguage | undefined {
  return SPEECH_LANGUAGES.find((l) => l.code === code);
}
