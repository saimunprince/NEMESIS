import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Words of the web-safety switches (Settings → Safety) and the security log check (Status → Security),
 * English and Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the
 * text comes from here (scratchpad port-web-i18n.tsv has the same rows).
 */
export const WS_EN = {
  'ws.title': 'Web browsing',
  'ws.ask': 'Ask before important web actions',
  'ws.askHint':
    'When Jarvis browses for you, it asks you on screen before a click, typing or Enter that would submit, buy, pay, send, delete or sign in, and says so when several buttons look the same. Purchases, payments and sign-ups are always asked about, even with this off.',
  'ws.redact': 'Hide card numbers and codes from page reads',
  'ws.redactHint':
    'Card numbers, login tokens and one-time codes on a web page are blanked out before the AI reads the page, so they never leave this PC.',
  'ws.failed': 'The web browsing settings could not be read.',
  'log.checking': 'Checking the log…',
  'log.intact': 'Log intact · {n} entries checked',
  'log.intactOld': 'Log intact · {n} entries checked ({old} older entries from before the check are kept as they were)',
  'log.changed': 'Log was changed at entry {n}',
  'log.changedAt': 'Log was changed at entry {n} ({time})',
  'log.cut': 'Entries were removed from the end of the log',
  'log.unavailable': 'The log could not be checked.',
  'log.again': 'Check again',
  'log.hint': 'Each entry carries a fingerprint of the one before it, so a change made outside Jarvis shows here.',
} as const;

export type WsKey = keyof typeof WS_EN;

export const WS_BN: Record<WsKey, string> = {
  'ws.title': 'ওয়েব ব্রাউজিং',
  'ws.ask': 'গুরুত্বপূর্ণ ওয়েব কাজের আগে জিজ্ঞেস করুক',
  'ws.askHint':
    'জার্ভিস আপনার হয়ে ব্রাউজ করার সময় এমন কোনো ক্লিক, লেখা বা এন্টার চাপার আগে স্ক্রিনে আপনাকে জিজ্ঞেস করে, যা জমা দেয়, কেনে, টাকা দেয়, পাঠায়, মুছে ফেলে বা সাইন ইন করে; একই রকম কয়েকটি বোতাম থাকলে সেটাও জানায়। কেনাকাটা, পেমেন্ট ও সাইন আপের আগে এটি বন্ধ থাকলেও সবসময় জিজ্ঞেস করা হয়।',
  'ws.redact': 'পেজ পড়ার সময় কার্ড নম্বর ও কোড লুকাও',
  'ws.redactHint': 'ওয়েব পেজে থাকা কার্ড নম্বর, লগইন টোকেন ও ওয়ান-টাইম কোড এআই পেজটি পড়ার আগেই মুছে দেওয়া হয়, তাই এগুলো কখনো এই পিসির বাইরে যায় না।',
  'ws.failed': 'ওয়েব ব্রাউজিং সেটিংস পড়া যায়নি।',
  'log.checking': 'লগ যাচাই করা হচ্ছে…',
  'log.intact': 'লগ অক্ষত · {n}টি এন্ট্রি যাচাই করা হয়েছে',
  'log.intactOld': 'লগ অক্ষত · {n}টি এন্ট্রি যাচাই করা হয়েছে (যাচাই চালুর আগের {old}টি এন্ট্রি আগের মতোই রাখা আছে)',
  'log.changed': 'লগের {n} নম্বর এন্ট্রিতে পরিবর্তন করা হয়েছে',
  'log.changedAt': 'লগের {n} নম্বর এন্ট্রিতে পরিবর্তন করা হয়েছে ({time})',
  'log.cut': 'লগের শেষ থেকে এন্ট্রি মুছে ফেলা হয়েছে',
  'log.unavailable': 'লগ যাচাই করা যায়নি।',
  'log.again': 'আবার যাচাই করুন',
  'log.hint': 'প্রতিটি এন্ট্রিতে আগের এন্ট্রির একটি ছাপ থাকে, তাই জার্ভিসের বাইরে থেকে কোনো পরিবর্তন করা হলে তা এখানে দেখা যায়।',
};

export function wst(key: WsKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? WS_BN : WS_EN)[key] ?? WS_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
