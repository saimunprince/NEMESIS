import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the mail reminders, VIP senders and working hours (Settings → Mail & calendar),
 * English and Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then
 * the text comes from here (scratchpad fb-mail2-i18n.tsv has the same rows).
 */
export const MAILX_EN = {
  'mailx.work.title': 'Working hours',
  'mailx.work.hint': 'When you ask for free time, Jarvis only looks inside these hours and days, in this PC’s time zone ({zone}).',
  'mailx.work.start': 'From',
  'mailx.work.end': 'To',
  'mailx.work.days': 'Working days',
  'mailx.work.save': 'Save hours',
  'mailx.work.saved': 'Working hours saved.',
  'mailx.day.0': 'Sun',
  'mailx.day.1': 'Mon',
  'mailx.day.2': 'Tue',
  'mailx.day.3': 'Wed',
  'mailx.day.4': 'Thu',
  'mailx.day.5': 'Fri',
  'mailx.day.6': 'Sat',
  'mailx.vip.title': 'Mail from VIP senders',
  'mailx.vip.toggle': 'Tell me when a VIP writes',
  'mailx.vip.hint':
    'When on, Jarvis looks at your newest inbox mail every {minutes} minutes while an account is connected and Jarvis is unlocked, and shows "New mail from …" with the subject only, never the text; it stays silent while you asked for quiet.',
  'mailx.vip.every': 'Look every',
  'mailx.vip.minutes': '{n} minutes',
  'mailx.vip.add': 'Add',
  'mailx.vip.addLabel': 'Address or name',
  'mailx.vip.placeholder': 'boss@company.com or Rahim',
  'mailx.vip.remove': 'Remove {who}',
  'mailx.vip.none': 'No VIP senders yet. Add an address or a name as it appears on their mail.',
  'mailx.vip.lastCheck': 'Last look: {time}.',
  'mailx.vip.held.quiet': 'Waiting: you asked Jarvis to be quiet.',
  'mailx.vip.held.silenced': 'Waiting: you told Jarvis to stop these alerts for a while (Settings → Notifications can allow them again).',
  'mailx.vip.held.no_senders': 'Add at least one sender to start.',
  'mailx.vip.held.not_connected': 'Connect an account first.',
  'mailx.vip.saved': 'Saved.',
  'mailx.rem.title': 'Mail reminders',
  'mailx.rem.none': 'No reminders. Ask Jarvis, for example: “remind me if Rahim doesn’t reply in 3 days”, or “show me this mail again tomorrow at 9”.',
  'mailx.rem.fu': 'Reply from {who}',
  'mailx.rem.fuAbout': 'Reply from {who} about “{subject}”',
  'mailx.rem.fu.waiting': 'checks {time}',
  'mailx.rem.fu.replied': 'they replied',
  'mailx.rem.fu.reminded': 'no reply, you were told',
  'mailx.rem.fu.unchecked': 'could not be checked',
  'mailx.rem.sn': '“{subject}” from {from}',
  'mailx.rem.sn.waiting': 'back {time}',
  'mailx.rem.sn.back': 'came back {time}',
  'mailx.rem.cancel': 'Cancel',
  'mailx.rem.cancelHint': 'Cancel this reminder',
  'mailx.rem.local': 'Kept on this PC only; nothing changes in your mailbox. Disconnecting an account deletes its reminders.',
  'mailx.err.locked': 'Unlock Jarvis first.',
  'mailx.err.sender_invalid': 'That does not look like an address or a name (3 to 120 characters).',
  'mailx.err.senders_invalid': 'At most 30 senders.',
  'mailx.err.interval_invalid': 'Choose between 10 and 120 minutes.',
  'mailx.err.work_invalid': 'The end must be after the start.',
  'mailx.err.work_days_invalid': 'Pick at least one day.',
  'mailx.err.not_saved': 'It could not be saved. Try again.',
  'mailx.err.not_found': 'That reminder is already gone.',
  'mailx.err.unavailable': 'Mail reminders are not available in this version of the app.',
  'mailx.err.failed': 'It did not work. Try again.',
} as const;

export type MailxKey = keyof typeof MAILX_EN;

export const MAILX_BN: Record<MailxKey, string> = {
  'mailx.work.title': 'কাজের সময়',
  'mailx.work.hint': 'আপনি ফাঁকা সময় খুঁজতে বললে জার্ভিস শুধু এই সময় ও দিনগুলোর মধ্যেই খোঁজে, এই পিসির সময় অঞ্চল অনুযায়ী ({zone})।',
  'mailx.work.start': 'থেকে',
  'mailx.work.end': 'পর্যন্ত',
  'mailx.work.days': 'কাজের দিন',
  'mailx.work.save': 'সময় সংরক্ষণ',
  'mailx.work.saved': 'কাজের সময় সংরক্ষিত হয়েছে।',
  'mailx.day.0': 'রবি',
  'mailx.day.1': 'সোম',
  'mailx.day.2': 'মঙ্গল',
  'mailx.day.3': 'বুধ',
  'mailx.day.4': 'বৃহস্পতি',
  'mailx.day.5': 'শুক্র',
  'mailx.day.6': 'শনি',
  'mailx.vip.title': 'ভিআইপি প্রেরকদের মেইল',
  'mailx.vip.toggle': 'কোনো ভিআইপি লিখলে আমাকে জানাও',
  'mailx.vip.hint':
    'চালু থাকলে, অ্যাকাউন্ট যুক্ত ও জার্ভিস আনলক থাকা অবস্থায় জার্ভিস প্রতি {minutes} মিনিটে আপনার ইনবক্সের নতুন মেইল দেখে, আর শুধু বিষয়সহ "… থেকে নতুন মেইল" দেখায়, মেইলের লেখা কখনো নয়; আপনি চুপ থাকতে বললে সে চুপ থাকে।',
  'mailx.vip.every': 'দেখবে প্রতি',
  'mailx.vip.minutes': '{n} মিনিটে',
  'mailx.vip.add': 'যোগ করুন',
  'mailx.vip.addLabel': 'ঠিকানা বা নাম',
  'mailx.vip.placeholder': 'boss@company.com বা রহিম',
  'mailx.vip.remove': '{who} সরান',
  'mailx.vip.none': 'এখনো কোনো ভিআইপি প্রেরক নেই। তাদের মেইলে যেমন দেখা যায় তেমন একটি ঠিকানা বা নাম যোগ করুন।',
  'mailx.vip.lastCheck': 'শেষবার দেখা: {time}।',
  'mailx.vip.held.quiet': 'অপেক্ষায়: আপনি জার্ভিসকে চুপ থাকতে বলেছেন।',
  'mailx.vip.held.silenced': 'অপেক্ষায়: আপনি কিছুদিনের জন্য এই সতর্কবার্তা বন্ধ রাখতে বলেছেন (সেটিংস → নোটিফিকেশন থেকে আবার চালু করা যায়)।',
  'mailx.vip.held.no_senders': 'শুরু করতে অন্তত একজন প্রেরক যোগ করুন।',
  'mailx.vip.held.not_connected': 'আগে একটি অ্যাকাউন্ট যুক্ত করুন।',
  'mailx.vip.saved': 'সংরক্ষিত হয়েছে।',
  'mailx.rem.title': 'মেইল রিমাইন্ডার',
  'mailx.rem.none': 'কোনো রিমাইন্ডার নেই। জার্ভিসকে বলুন, যেমন: “রহিম ৩ দিনের মধ্যে উত্তর না দিলে মনে করিয়ে দিও”, বা “এই মেইলটা কাল ৯টায় আবার দেখিও”।',
  'mailx.rem.fu': '{who}-এর উত্তর',
  'mailx.rem.fuAbout': '“{subject}” নিয়ে {who}-এর উত্তর',
  'mailx.rem.fu.waiting': '{time}-এ দেখবে',
  'mailx.rem.fu.replied': 'উত্তর এসেছে',
  'mailx.rem.fu.reminded': 'উত্তর আসেনি, আপনাকে জানানো হয়েছে',
  'mailx.rem.fu.unchecked': 'দেখা যায়নি',
  'mailx.rem.sn': '{from}-এর “{subject}”',
  'mailx.rem.sn.waiting': '{time}-এ ফিরবে',
  'mailx.rem.sn.back': '{time}-এ ফিরেছে',
  'mailx.rem.cancel': 'বাতিল',
  'mailx.rem.cancelHint': 'এই রিমাইন্ডারটি বাতিল করুন',
  'mailx.rem.local': 'শুধু এই পিসিতে রাখা হয়; আপনার মেইলবক্সে কিছুই বদলায় না। অ্যাকাউন্ট বিচ্ছিন্ন করলে তার রিমাইন্ডারগুলো মুছে যায়।',
  'mailx.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'mailx.err.sender_invalid': 'এটি ঠিকানা বা নাম বলে মনে হচ্ছে না (৩ থেকে ১২০ অক্ষর)।',
  'mailx.err.senders_invalid': 'সর্বোচ্চ ৩০ জন প্রেরক।',
  'mailx.err.interval_invalid': '১০ থেকে ১২০ মিনিটের মধ্যে বেছে নিন।',
  'mailx.err.work_invalid': 'শেষের সময় শুরুর পরে হতে হবে।',
  'mailx.err.work_days_invalid': 'অন্তত একটি দিন বেছে নিন।',
  'mailx.err.not_saved': 'সংরক্ষণ করা গেল না। আবার চেষ্টা করুন।',
  'mailx.err.not_found': 'রিমাইন্ডারটি আগেই নেই।',
  'mailx.err.unavailable': 'অ্যাপের এই সংস্করণে মেইল রিমাইন্ডার নেই।',
  'mailx.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
};

export function mailxText(key: MailxKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? MAILX_BN : MAILX_EN)[key] ?? MAILX_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export const mxx = mailxText;

/** The plain text for a failure code from main. */
export function mailxError(res: { code?: string; message?: string } | null | undefined): string {
  if (res?.code === 'not_allowed' || res?.code === 'no_bridge') return mxx('mailx.err.unavailable');
  const key = `mailx.err.${res?.code ?? ''}`;
  if (key in MAILX_EN) return mxx(key as MailxKey);
  return res?.message || mxx('mailx.err.failed');
}
