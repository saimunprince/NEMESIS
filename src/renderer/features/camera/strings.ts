import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of "look through the camera" (one webcam photo on request), English and Bangla.
 * The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text comes from here.
 */
export const LOOK_EN = {
  'look.flag': 'Camera: one photo',
  'look.button': 'Show something through the camera',
  'look.buttonHint': 'Takes one photo with your webcam and sends it with your message to the assistant you use. The photo is not saved.',
  'look.defaultAsk': 'What am I showing you?',
  'look.live': 'Camera on: taking one photo',
  'look.taken': 'Photo taken. Camera off.',
  'look.sentNote': 'Sent only to your assistant. Not saved.',
  'look.failed': 'No photo was taken.',
  'look.close': 'Hide',
  'look.err.locked': 'Jarvis is locked.',
  'look.err.denied': 'Camera permission was refused.',
  'look.err.missing': 'No camera was found.',
  'look.err.busy': 'Another app is using the camera.',
  'look.err.virtual': 'Only a phone or virtual camera is connected. Choose it under Awareness › Camera.',
  'look.err.black': 'The photo was all black. Is the lens covered?',
  'look.err.no_frame': 'The camera gave no picture.',
  'look.err.failed': 'The camera did not work.',
} as const;

export type LookKey = keyof typeof LOOK_EN;

export const LOOK_BN: Record<LookKey, string> = {
  'look.flag': 'ক্যামেরা: একটি ছবি',
  'look.button': 'ক্যামেরায় কিছু দেখান',
  'look.buttonHint': 'আপনার ওয়েবক্যাম দিয়ে একটি ছবি তুলে আপনার বার্তার সঙ্গে আপনার ব্যবহার করা সহকারীর কাছে পাঠায়। ছবিটি সংরক্ষণ করা হয় না।',
  'look.defaultAsk': 'আমি আপনাকে কী দেখাচ্ছি?',
  'look.live': 'ক্যামেরা চালু: একটি ছবি তোলা হচ্ছে',
  'look.taken': 'ছবি তোলা হয়েছে। ক্যামেরা বন্ধ।',
  'look.sentNote': 'শুধু আপনার সহকারীর কাছে পাঠানো হয়েছে। সংরক্ষণ করা হয়নি।',
  'look.failed': 'কোনো ছবি তোলা হয়নি।',
  'look.close': 'লুকান',
  'look.err.locked': 'Jarvis লক করা আছে।',
  'look.err.denied': 'ক্যামেরার অনুমতি দেওয়া হয়নি।',
  'look.err.missing': 'কোনো ক্যামেরা পাওয়া যায়নি।',
  'look.err.busy': 'অন্য একটি অ্যাপ ক্যামেরা ব্যবহার করছে।',
  'look.err.virtual': 'শুধু ফোন বা ভার্চুয়াল ক্যামেরা যুক্ত আছে। সচেতনতা › ক্যামেরা থেকে সেটি বেছে নিন।',
  'look.err.black': 'ছবিটি পুরো কালো এসেছে। লেন্স কি ঢাকা?',
  'look.err.no_frame': 'ক্যামেরা কোনো ছবি দেয়নি।',
  'look.err.failed': 'ক্যামেরা কাজ করেনি।',
};

export function lk(key: LookKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? LOOK_BN : LOOK_EN)[key] ?? LOOK_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
