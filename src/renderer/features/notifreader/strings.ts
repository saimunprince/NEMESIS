import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the Windows notification reader (Settings → Notifications, the privacy strip),
 * English and Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then
 * the text comes from here (scratchpad b3b10-i18n.tsv has the same rows).
 */
export const NR_EN = {
  'nr.title': 'Windows notifications',
  'nr.toggle': 'Let Jarvis read my Windows notifications',
  'nr.toggleHint':
    'When on, Jarvis reads the notifications still in the Windows notification centre (messages, mail, reminders) only when you ask “what did I miss?” or press the button below. It only reads, the summary stays on this PC, and it goes to the AI brain only when you ask the brain about it.',
  'nr.flag': 'Reading notifications',
  'nr.flagHint': 'Jarvis is reading the notifications from your other apps (read-only, on this PC).',
  'nr.locked': 'Unlock Jarvis to change this.',
  'nr.avail.not_windows': 'This works on Windows only.',
  'nr.avail.no_database': 'Windows has no notification list for you yet (no notification was ever shown).',
  'nr.err.unsupported':
    'This version of Windows keeps notifications in a way Jarvis does not know, so nothing is read. Nothing for you to do; a later Jarvis update may read it again.',
  'nr.err.unreadable': 'Windows’ notification list could not be opened just now. Try again in a moment.',
  'nr.err.no_sqlite': 'This build of the app cannot open the notification list.',
  'nr.err.off': 'Switch it on first.',
  'nr.err.failed': 'It did not work. Try again.',
  'nr.err.unavailable': 'Reading notifications is not available in this version of the app.',
  'nr.filter': 'Which apps',
  'nr.mode.all': 'All apps',
  'nr.mode.only': 'Only these',
  'nr.mode.except': 'All except these',
  'nr.apps.hint': 'Apps that have notifications in the list now. Tick the ones this filter is about.',
  'nr.apps.none': 'No app has notifications in the list right now.',
  'nr.apps.count': '{n} now',
  'nr.apps.load': 'Show apps',
  'nr.saved': 'Saved.',
  'nr.show': 'Show what I missed',
  'nr.since': 'Since {time}: {count} notifications.',
  'nr.hidden': '{n} more from apps you filtered out.',
  'nr.empty': 'Nothing new since {time}.',
  'nr.local': 'Shown here only; nothing was sent anywhere.',
  'nr.how': 'How Jarvis reads them',
  'nr.how1':
    'Windows keeps its notification centre in a file in your user folder. Jarvis opens that file read-only for a moment, reads what is still there (a notification you dismissed is already gone) and closes it. Jarvis never stores the text.',
  'nr.how2':
    'Windows also has an official “notification listener” for apps. It only works for apps installed as a signed Windows package, which this version of Jarvis is not, so it is not used.',
  'nr.avail.no_tool': 'This needs busctl (part of systemd), which was not found on this computer.',
  'nr.live.title': 'Notifications from other apps',
  'nr.live.toggle': 'Let Jarvis see my notifications',
  'nr.live.toggleHint':
    'When on, Jarvis notes the notifications other apps show while it is running (messages, mail, reminders) and tells you about them when you ask “what did I miss?” or press the button below. They are kept in memory only, stay on this computer, and go to the AI brain only when you ask the brain about them.',
  'nr.live.how1':
    'Linux keeps no list of past notifications, so Jarvis watches them as apps send them to the desktop (with busctl, on your own session only). It sees only what arrives while it is running with this switch on. Nothing is written to disk; switching this off or closing Jarvis forgets them.',
  'nr.live.how2': 'Notifications an app marks as passing (such as “now playing”) are left out.',
} as const;

export type NrKey = keyof typeof NR_EN;

export const NR_BN: Record<NrKey, string> = {
  'nr.title': 'উইন্ডোজ নোটিফিকেশন',
  'nr.toggle': 'Jarvis-কে আমার উইন্ডোজ নোটিফিকেশন পড়তে দিন',
  'nr.toggleHint':
    'চালু থাকলে, আপনি “আমি কী মিস করেছি?” জিজ্ঞেস করলে বা নিচের বোতাম চাপলেই কেবল Jarvis উইন্ডোজ নোটিফিকেশন সেন্টারে থাকা নোটিফিকেশন (মেসেজ, মেইল, রিমাইন্ডার) পড়ে। এটি শুধু পড়ে, সারাংশ এই পিসিতেই থাকে, আর আপনি AI ব্রেইনকে জিজ্ঞেস করলেই কেবল সেটি ব্রেইনের কাছে যায়।',
  'nr.flag': 'নোটিফিকেশন পড়া হচ্ছে',
  'nr.flagHint': 'Jarvis আপনার অন্য অ্যাপের নোটিফিকেশন পড়ছে (শুধু পড়া, এই পিসিতেই)।',
  'nr.locked': 'এটি বদলাতে Jarvis আনলক করুন।',
  'nr.avail.not_windows': 'এটি শুধু উইন্ডোজে কাজ করে।',
  'nr.avail.no_database': 'উইন্ডোজে আপনার জন্য এখনো কোনো নোটিফিকেশন তালিকা নেই (কখনো কোনো নোটিফিকেশন দেখানো হয়নি)।',
  'nr.err.unsupported':
    'উইন্ডোজের এই সংস্করণ নোটিফিকেশন এমনভাবে রাখে যা Jarvis চেনে না, তাই কিছুই পড়া হয়নি। আপনার কিছু করার নেই; Jarvis-এর পরের আপডেটে আবার পড়া যেতে পারে।',
  'nr.err.unreadable': 'এই মুহূর্তে উইন্ডোজের নোটিফিকেশন তালিকা খোলা গেল না। একটু পরে আবার চেষ্টা করুন।',
  'nr.err.no_sqlite': 'অ্যাপের এই বিল্ড নোটিফিকেশন তালিকা খুলতে পারে না।',
  'nr.err.off': 'আগে এটি চালু করুন।',
  'nr.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
  'nr.err.unavailable': 'অ্যাপের এই সংস্করণে নোটিফিকেশন পড়া নেই।',
  'nr.filter': 'কোন অ্যাপগুলো',
  'nr.mode.all': 'সব অ্যাপ',
  'nr.mode.only': 'শুধু এগুলো',
  'nr.mode.except': 'এগুলো ছাড়া সব',
  'nr.apps.hint': 'যেসব অ্যাপের নোটিফিকেশন এখন তালিকায় আছে। এই ফিল্টার যেগুলোর জন্য, সেগুলোতে টিক দিন।',
  'nr.apps.none': 'এই মুহূর্তে কোনো অ্যাপের নোটিফিকেশন তালিকায় নেই।',
  'nr.apps.count': 'এখন {n}টি',
  'nr.apps.load': 'অ্যাপগুলো দেখান',
  'nr.saved': 'সংরক্ষিত হয়েছে।',
  'nr.show': 'আমি কী মিস করেছি দেখান',
  'nr.since': '{time} থেকে: {count}টি নোটিফিকেশন।',
  'nr.hidden': 'যেসব অ্যাপ বাদ দিয়েছেন সেগুলো থেকে আরও {n}টি।',
  'nr.empty': '{time} থেকে নতুন কিছু নেই।',
  'nr.local': 'শুধু এখানে দেখানো হয়েছে; কোথাও কিছু পাঠানো হয়নি।',
  'nr.how': 'Jarvis এগুলো কীভাবে পড়ে',
  'nr.how1':
    'উইন্ডোজ তার নোটিফিকেশন সেন্টার আপনার ইউজার ফোল্ডারের একটি ফাইলে রাখে। Jarvis সেই ফাইলটি অল্প সময়ের জন্য শুধু-পড়ার মোডে খোলে, যা এখনো আছে তা পড়ে (যে নোটিফিকেশন আপনি সরিয়ে দিয়েছেন তা আগেই নেই) এবং বন্ধ করে দেয়। Jarvis লেখাগুলো কখনো জমা রাখে না।',
  'nr.how2':
    'অ্যাপগুলোর জন্য উইন্ডোজের একটি অফিসিয়াল “নোটিফিকেশন লিসেনার”-ও আছে। সেটি শুধু সাইন করা উইন্ডোজ প্যাকেজ হিসেবে ইনস্টল করা অ্যাপে কাজ করে, Jarvis-এর এই সংস্করণ তা নয়, তাই সেটি ব্যবহার হয় না।',
  'nr.avail.no_tool': 'এর জন্য busctl (systemd-এর অংশ) দরকার, যা এই কম্পিউটারে পাওয়া যায়নি।',
  'nr.live.title': 'অন্য অ্যাপের নোটিফিকেশন',
  'nr.live.toggle': 'Jarvis-কে আমার নোটিফিকেশন দেখতে দিন',
  'nr.live.toggleHint':
    'চালু থাকলে, Jarvis চলার সময় অন্য অ্যাপ যে নোটিফিকেশন দেখায় (মেসেজ, মেইল, রিমাইন্ডার) তা মনে রাখে, আর আপনি “আমি কী মিস করেছি?” জিজ্ঞেস করলে বা নিচের বোতাম চাপলে জানায়। এগুলো শুধু মেমোরিতে থাকে, এই কম্পিউটারেই থাকে, আর আপনি AI-কে জিজ্ঞেস করলেই কেবল তার কাছে যায়।',
  'nr.live.how1':
    'লিনাক্স পুরনো নোটিফিকেশনের কোনো তালিকা রাখে না, তাই অ্যাপগুলো ডেস্কটপে পাঠানোর সময় Jarvis সেগুলো দেখে (busctl দিয়ে, শুধু আপনার নিজের সেশনে)। এই সুইচ চালু রেখে Jarvis চলার সময় যা আসে শুধু তা-ই দেখে। ডিস্কে কিছু লেখা হয় না; এটি বন্ধ করলে বা Jarvis বন্ধ করলে সব ভুলে যায়।',
  'nr.live.how2': 'যে নোটিফিকেশনকে অ্যাপ ক্ষণস্থায়ী বলে চিহ্নিত করে (যেমন “এখন বাজছে”) সেগুলো বাদ থাকে।',
};

export function nrText(key: NrKey, vars?: Record<string, string | number>): string {
  const text = key in english ? t(key as unknown as MessageKey, vars) : withName((language() === 'bn' ? NR_BN : NR_EN)[key] ?? NR_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The plain text for a failure from main. */
export function nrError(res: { code?: string; message?: string } | null | undefined): string {
  if (res?.code === 'not_allowed' || res?.code === 'no_bridge') return nrText('nr.err.unavailable');
  if (res?.code === 'locked') return nrText('nr.locked');
  const key = `nr.err.${res?.code ?? ''}`;
  if (key in NR_EN) return nrText(key as NrKey);
  const avail = `nr.avail.${res?.code ?? ''}`;
  if (avail in NR_EN) return nrText(avail as NrKey);
  return res?.message || nrText('nr.err.failed');
}
