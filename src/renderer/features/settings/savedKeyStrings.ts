import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Words of "Show saved key" (savedKey.tsx), English and Bangla. The app's own tables (i18n/*.ts)
 * win as soon as they carry a key; until then the text comes from here.
 */
export const SK_EN = {
  'keys.saved.showAria': 'Show the saved {name} key',
  'keys.saved.confirm': 'Show the full {name} key on screen? Anyone who can see your screen can read it. It hides again after 20 seconds.',
  'keys.saved.confirmYes': 'Show key',
  'keys.saved.cancel': 'Cancel',
  'keys.saved.copy': 'Copy',
  'keys.saved.copyFor': 'Copy the saved {name} key',
  'keys.saved.copied': 'Copied. In 30 seconds Jarvis empties the clipboard if the key is still on it.',
  'keys.saved.copyFailed': 'The key could not be copied.',
  'keys.saved.notSet': 'No key is saved here.',
} as const;

export type SkKey = keyof typeof SK_EN;

export const SK_BN: Record<SkKey, string> = {
  'keys.saved.showAria': 'সেভ করা {name} key দেখান',
  'keys.saved.confirm': 'পুরো {name} key স্ক্রিনে দেখাবেন? আপনার স্ক্রিন যে দেখতে পায় সে-ই এটা পড়তে পারবে। ২০ সেকেন্ড পরে আবার লুকিয়ে যাবে।',
  'keys.saved.confirmYes': 'Key দেখান',
  'keys.saved.cancel': 'বাতিল',
  'keys.saved.copy': 'কপি',
  'keys.saved.copyFor': 'সেভ করা {name} key কপি করুন',
  'keys.saved.copied': 'কপি হয়েছে। ৩০ সেকেন্ড পরে key ক্লিপবোর্ডে থাকলে Jarvis ক্লিপবোর্ড খালি করে দেবে।',
  'keys.saved.copyFailed': 'Key কপি করা গেল না।',
  'keys.saved.notSet': 'এখানে কোনো key সেভ করা নেই।',
};

export function sk(key: SkKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? SK_BN : SK_EN)[key] ?? SK_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
