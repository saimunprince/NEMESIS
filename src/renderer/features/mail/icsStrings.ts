import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the .ics calendar links (Settings → Mail & calendar), English and Bangla. The app's
 * own tables (i18n/*.ts) win as soon as they carry a key; until then the text comes from here
 * (scratchpad b3b10-i18n.tsv has the same rows).
 */
export const ICS_EN = {
  'ics.title': 'Calendar links (.ics)',
  'ics.hint':
    'Add a calendar by its private link (for example Google Calendar’s “Secret address in iCal format”, or an Outlook published calendar) or as an .ics file. Jarvis only reads it: it is used when you ask about your calendar, look for free time, get ready for a meeting, and in the daily brief. A private link works like a password: it is kept encrypted on this PC and only its site name is shown here.',
  'ics.refreshNote': 'A link is read again at most every {minutes} minutes; “Refresh” reads it now.',
  'ics.none': 'No calendar links or files yet.',
  'ics.name': 'Name (optional)',
  'ics.namePlaceholder': 'Work, Family…',
  'ics.link': 'Private calendar link',
  'ics.linkPlaceholder': 'https://… or webcal://…',
  'ics.addLink': 'Add link',
  'ics.addFile': 'Add an .ics file…',
  'ics.added': 'Calendar added.',
  'ics.removed': 'Calendar removed.',
  'ics.refreshed': 'Read again.',
  'ics.refresh': 'Refresh',
  'ics.refreshAll': 'Refresh all',
  'ics.remove': 'Remove',
  'ics.removeLabel': 'Remove {name}',
  'ics.refreshLabel': 'Read {name} again now',
  'ics.kind.url': 'Link',
  'ics.kind.file': 'File',
  'ics.read': 'Read {time}, {count} events in the file.',
  'ics.notRead': 'Not read yet.',
  'ics.stale': 'The last read did not work: {text} The copy read {time} is still used.',
  'ics.failed': 'Could not be read: {text}',
  'ics.locked': 'Unlock Jarvis to see or change the calendar links.',
  'ics.full': 'The list is full ({max}). Remove one to add another.',
  'ics.err.failed': 'It did not work. Try again.',
  'ics.err.unavailable': 'Calendar links are not available in this version of the app.',
} as const;

export type IcsKey = keyof typeof ICS_EN;

export const ICS_BN: Record<IcsKey, string> = {
  'ics.title': 'ক্যালেন্ডার লিংক (.ics)',
  'ics.hint':
    'একটি ক্যালেন্ডার তার ব্যক্তিগত লিংক দিয়ে যোগ করুন (যেমন Google Calendar-এর “Secret address in iCal format”, বা Outlook-এর প্রকাশিত ক্যালেন্ডার), অথবা একটি .ics ফাইল হিসেবে। Jarvis শুধু এটি পড়ে: আপনি ক্যালেন্ডার নিয়ে জানতে চাইলে, ফাঁকা সময় খুঁজলে, মিটিংয়ের প্রস্তুতি নিলে এবং দৈনিক ব্রিফে এটি ব্যবহার হয়। ব্যক্তিগত লিংক পাসওয়ার্ডের মতো: এটি এই পিসিতে এনক্রিপ্ট করে রাখা হয়, আর এখানে শুধু সাইটের নাম দেখানো হয়।',
  'ics.refreshNote': 'একটি লিংক সর্বোচ্চ প্রতি {minutes} মিনিটে একবার আবার পড়া হয়; “রিফ্রেশ” চাপলে এখনই পড়া হয়।',
  'ics.none': 'এখনো কোনো ক্যালেন্ডার লিংক বা ফাইল নেই।',
  'ics.name': 'নাম (ঐচ্ছিক)',
  'ics.namePlaceholder': 'অফিস, পরিবার…',
  'ics.link': 'ব্যক্তিগত ক্যালেন্ডার লিংক',
  'ics.linkPlaceholder': 'https://… বা webcal://…',
  'ics.addLink': 'লিংক যোগ করুন',
  'ics.addFile': 'একটি .ics ফাইল যোগ করুন…',
  'ics.added': 'ক্যালেন্ডার যোগ হয়েছে।',
  'ics.removed': 'ক্যালেন্ডার সরানো হয়েছে।',
  'ics.refreshed': 'আবার পড়া হয়েছে।',
  'ics.refresh': 'রিফ্রেশ',
  'ics.refreshAll': 'সব রিফ্রেশ করুন',
  'ics.remove': 'সরান',
  'ics.removeLabel': '{name} সরান',
  'ics.refreshLabel': '{name} এখনই আবার পড়ুন',
  'ics.kind.url': 'লিংক',
  'ics.kind.file': 'ফাইল',
  'ics.read': '{time}-এ পড়া হয়েছে, ফাইলে {count}টি ইভেন্ট।',
  'ics.notRead': 'এখনো পড়া হয়নি।',
  'ics.stale': 'শেষবার পড়া যায়নি: {text} {time}-এ পড়া কপিটি এখনো ব্যবহার হচ্ছে।',
  'ics.failed': 'পড়া যায়নি: {text}',
  'ics.locked': 'ক্যালেন্ডার লিংক দেখতে বা বদলাতে Jarvis আনলক করুন।',
  'ics.full': 'তালিকা পূর্ণ ({max})। আরেকটি যোগ করতে একটি সরান।',
  'ics.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
  'ics.err.unavailable': 'অ্যাপের এই সংস্করণে ক্যালেন্ডার লিংক নেই।',
};

export function icsText(key: IcsKey, vars?: Record<string, string | number>): string {
  const text = key in english ? t(key as unknown as MessageKey, vars) : withName((language() === 'bn' ? ICS_BN : ICS_EN)[key] ?? ICS_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The plain text for a failure from main (main's own message is already plain English). */
export function icsError(res: { code?: string; message?: string } | null | undefined): string {
  if (res?.code === 'not_allowed' || res?.code === 'no_bridge') return icsText('ics.err.unavailable');
  if (res?.code === 'locked') return icsText('ics.locked');
  return res?.message || icsText('ics.err.failed');
}
