import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the live interpreter, the "Used N memories" chip and the reminders that wait for a
 * situation, English and Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key;
 * until then the text comes from here (scratchpad fb-assist-i18n.tsv has the same rows).
 */
export const ASSIST_EN = {
  'interp.startHint': 'Interpreter: Jarvis says everything it hears in the other language (Bangla ↔ English) until you switch it off. The microphone stays on the whole time.',
  'interp.stopHint': 'Stop the interpreter',
  'interp.busy': 'Switching the interpreter…',
  'interp.flag': 'Interpreter on',
  'interp.flagHint': 'Jarvis is translating everything the microphone hears between Bangla and English. Nothing of it is saved as a memory. Say "stop translating" or press Stop.',
  'interp.label': 'Interpreter',
  'interp.toBn': 'in Bangla',
  'interp.toEn': 'in English',
  'interp.heard': 'heard',
  'interp.ended': 'Interpreter switched off.',
  'interp.failedLine': 'This line could not be translated.',
  'interp.behind': 'People spoke faster than Jarvis could translate; one line was skipped.',
  'interp.err.locked': 'Unlock Jarvis first.',
  'interp.err.mic': 'The microphone could not be opened, so the interpreter did not start.',
  'interp.err.offline': 'Jarvis Voice could not start, so the interpreter did not start.',
  'interp.err.ptt': 'The interpreter needs open-mic listening. Switch push-to-talk off in Settings → Voice.',
  'interp.err.no_translator': 'This AI brain cannot run the interpreter. Choose another brain in Settings → AI brain.',
  'interp.err.classic': 'The interpreter works with Jarvis Voice (new), not in the classic lane.',
  'interp.err.failed': 'The interpreter could not start. Try again.',
  'mem.used': 'Used {n} memories',
  'mem.usedOne': 'Used 1 memory',
  'mem.listTitle': 'Saved memories this reply used',
  'mem.open': 'Open in Memory',
  'mem.close': 'Close',
  'cr.title': 'Reminders for a situation',
  'cr.hint': 'These come up when something happens on this PC instead of at a time. They work only while Jarvis is running. Say, for example, "remind me to send the invoice when I open Excel".',
  'cr.none': 'None set.',
  'cr.what': 'reminders for a situation',
  'cr.failed': 'These reminders could not be read.',
  'cr.app': 'When you open {app}',
  'cr.back': 'When you are back at the PC',
  'cr.callEnd': 'When your call ends',
  'cr.needsAwareness': 'Waits for Awareness: Jarvis sees which app is in front, or that a call ends, only while Awareness is on. Awareness is off now.',
  'cr.delete': 'Delete',
  'cr.deleteHint': 'Delete this reminder',
  'cr.deleteFailed': 'This reminder could not be deleted.',
} as const;

export type AssistKey = keyof typeof ASSIST_EN;

export const ASSIST_BN: Record<AssistKey, string> = {
  'interp.startHint': 'দোভাষী: আপনি বন্ধ না করা পর্যন্ত জার্ভিস যা শোনে তা অন্য ভাষায় বলে (বাংলা ↔ ইংরেজি)। পুরো সময় মাইক্রোফোন চালু থাকে।',
  'interp.stopHint': 'দোভাষী বন্ধ করুন',
  'interp.busy': 'দোভাষী বদলানো হচ্ছে…',
  'interp.flag': 'দোভাষী চালু',
  'interp.flagHint': 'মাইক্রোফোনে যা শোনা যাচ্ছে জার্ভিস তা বাংলা ও ইংরেজির মধ্যে অনুবাদ করছে। এর কিছুই স্মৃতি হিসেবে রাখা হয় না। "অনুবাদ বন্ধ করো" বলুন বা থামান চাপুন।',
  'interp.label': 'দোভাষী',
  'interp.toBn': 'বাংলায়',
  'interp.toEn': 'ইংরেজিতে',
  'interp.heard': 'শোনা',
  'interp.ended': 'দোভাষী বন্ধ হয়েছে।',
  'interp.failedLine': 'এই লাইনটি অনুবাদ করা যায়নি।',
  'interp.behind': 'জার্ভিস যত দ্রুত অনুবাদ করতে পারে তার চেয়ে দ্রুত কথা বলা হয়েছে; একটি লাইন বাদ পড়েছে।',
  'interp.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'interp.err.mic': 'মাইক্রোফোন খোলা যায়নি, তাই দোভাষী চালু হয়নি।',
  'interp.err.offline': 'জার্ভিস ভয়েস চালু হয়নি, তাই দোভাষী চালু হয়নি।',
  'interp.err.ptt': 'দোভাষীর জন্য খোলা মাইক্রোফোনে শোনা দরকার। সেটিংস → ভয়েস থেকে পুশ-টু-টক বন্ধ করুন।',
  'interp.err.no_translator': 'এই এআই ব্রেইন দোভাষী চালাতে পারে না। সেটিংস → এআই ব্রেইন থেকে অন্য ব্রেইন বেছে নিন।',
  'interp.err.classic': 'দোভাষী জার্ভিস ভয়েস (নতুন)-এর সাথে কাজ করে, ক্লাসিক লেনে নয়।',
  'interp.err.failed': 'দোভাষী চালু করা যায়নি। আবার চেষ্টা করুন।',
  'mem.used': '{n}টি স্মৃতি ব্যবহার করেছে',
  'mem.usedOne': '১টি স্মৃতি ব্যবহার করেছে',
  'mem.listTitle': 'এই উত্তরে ব্যবহৃত সংরক্ষিত স্মৃতি',
  'mem.open': 'মেমরিতে খুলুন',
  'mem.close': 'বন্ধ করুন',
  'cr.title': 'পরিস্থিতির রিমাইন্ডার',
  'cr.hint': 'এগুলো কোনো সময়ে নয়, এই পিসিতে কিছু ঘটলে আসে। জার্ভিস চালু থাকলেই কেবল কাজ করে। যেমন বলুন, "এক্সেল খুললে আমাকে ইনভয়েস পাঠাতে মনে করিয়ে দিও"।',
  'cr.none': 'কিছু রাখা নেই।',
  'cr.what': 'পরিস্থিতির রিমাইন্ডার',
  'cr.failed': 'এই রিমাইন্ডারগুলো পড়া যায়নি।',
  'cr.app': 'যখন আপনি {app} খুলবেন',
  'cr.back': 'যখন আপনি পিসিতে ফিরবেন',
  'cr.callEnd': 'যখন আপনার কল শেষ হবে',
  'cr.needsAwareness': 'অ্যাওয়ারনেসের অপেক্ষায়: সামনে কোন অ্যাপ আছে বা কল শেষ হলো কিনা, জার্ভিস কেবল অ্যাওয়ারনেস চালু থাকলেই দেখে। অ্যাওয়ারনেস এখন বন্ধ।',
  'cr.delete': 'মুছুন',
  'cr.deleteHint': 'এই রিমাইন্ডার মুছুন',
  'cr.deleteFailed': 'এই রিমাইন্ডার মোছা যায়নি।',
};

export function interpText(key: AssistKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? ASSIST_BN : ASSIST_EN)[key] ?? ASSIST_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Same lookup, shorter name for the pages. */
export const ax = interpText;
