import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Settings → AI brain → Self-awareness (docs/SELF_AWARENESS_PLAN.md; electron/services/self).
 * One switch, off by default. Its words live here, English and Bangla, like the Local-only
 * group's. They name the assistant only as "the assistant": no name is written in.
 */
export const SELF_EN = {
  title: 'Self-awareness',
  label: 'Let the assistant answer about itself from real records',
  hint:
    'Off by default. When on, the assistant can say which model it is using, what it can and cannot do right now, how this PC and its services are doing, what it is working on and what is stored in memory. Every answer comes from a record this app can show; where there is none, it says so. A daily count of finished tasks and tool failures is kept on this PC. It only reads: it cannot change settings, permissions, keys, safety rules or its own code. It is not conscious and has no feelings, and it will not say it has. While People is on, only the Owner and Admins can see this.',
  failed: 'The Self-awareness setting could not be read.',
  locked: 'Unlock the app to see this setting.',
  notAllowed: 'Only the Owner or an Admin can change this.',
  notAllowedSee: 'Only the Owner or an Admin can see this setting.',
  clear: 'Clear records',
  clearHint:
    'What it keeps on this PC: a daily count of finished tasks and tool failures, and a short trail of what it did itself. Deleting memory does not remove these. Clearing them removes nothing else.',
  clearAsk: 'Delete every record self-awareness has kept?',
  clearYes: 'Yes, delete',
  clearNo: 'Cancel',
  cleared: 'Deleted {count} records.',
  clearedNone: 'There were no records to delete.',
  clearFailed: 'The records could not be cleared.',
} as const;

type Key = keyof typeof SELF_EN;

export const SELF_BN: Record<Key, string> = {
  title: 'আত্ম-সচেতনতা',
  label: 'সহকারী নিজের সম্পর্কে আসল রেকর্ড থেকে উত্তর দিক',
  hint:
    'শুরুতে বন্ধ থাকে। চালু করলে সহকারী বলতে পারে সে কোন মডেল ব্যবহার করছে, এখন কী পারে আর কী পারে না, এই পিসি ও তার সার্ভিসগুলো কেমন চলছে, সে কী নিয়ে কাজ করছে আর মেমরিতে কী রাখা আছে। প্রতিটি উত্তর আসে এমন রেকর্ড থেকে যা এই অ্যাপ দেখাতে পারে; রেকর্ড না থাকলে সে সেটাই বলে। শেষ হওয়া কাজ আর টুলের ব্যর্থতার দৈনিক হিসাব এই পিসিতেই রাখা হয়। এটি শুধু পড়ে: সেটিংস, অনুমতি, কী, নিরাপত্তার নিয়ম বা নিজের কোড বদলাতে পারে না। এটি সচেতন নয়, এর কোনো অনুভূতি নেই, আর সে তা দাবিও করবে না। People চালু থাকলে শুধু Owner আর Admin এটি দেখতে পারেন।',
  failed: 'আত্ম-সচেতনতার সেটিং পড়া যায়নি।',
  locked: 'এই সেটিং দেখতে অ্যাপ আনলক করুন।',
  notAllowed: 'শুধু Owner বা Admin এটি বদলাতে পারেন।',
  notAllowedSee: 'শুধু Owner বা Admin এই সেটিং দেখতে পারেন।',
  clear: 'রেকর্ড মুছুন',
  clearHint:
    'এই পিসিতে যা রাখা হয়: শেষ হওয়া কাজ আর টুলের ব্যর্থতার দৈনিক হিসাব, আর সে নিজে কী করেছে তার ছোট একটি তালিকা। মেমরি মুছলে এগুলো মোছে না। এগুলো মুছলে আর কিছু মোছে না।',
  clearAsk: 'আত্ম-সচেতনতার রাখা সব রেকর্ড মুছবেন?',
  clearYes: 'হ্যাঁ, মুছুন',
  clearNo: 'বাতিল',
  cleared: '{count}টি রেকর্ড মোছা হয়েছে।',
  clearedNone: 'মোছার মতো কোনো রেকর্ড ছিল না।',
  clearFailed: 'রেকর্ড মোছা যায়নি।',
};

export function st(key: Key): string {
  return withName((language() === 'bn' ? SELF_BN : SELF_EN)[key] ?? SELF_EN[key]);
}
