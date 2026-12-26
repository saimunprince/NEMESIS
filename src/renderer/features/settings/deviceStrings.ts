import { fillVars, language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of Settings > Jarvis Remote > Linked devices (S03 / S04, docs/DEVICE_PROTOCOL.md),
 * English and Bangla. Kept here until the app's own tables (i18n/*.ts) carry them.
 */
export const DEVICES_EN = {
  'dev.title': 'Linked devices',
  'dev.intro': 'Only a phone linked here can call Jarvis on this PC. Each phone is linked once, from this PC, after you compare a 6-digit code on both screens. A new phone may talk and see task progress; turn on more below.',
  'dev.relink': 'Phones linked before 19 Dec 2026 must be linked again: open Jarvis on the phone and tap "Link this phone", then confirm the code here.',
  'dev.none': 'No phone is linked to this PC yet.',
  'dev.unprotected': 'This PC has no protected storage for secrets (on Linux: no keyring), so a phone cannot be linked here.',
  'dev.unreadable': 'The saved list of linked devices could not be read, so no phone is accepted until it can be.',
  'dev.pending.title': 'A phone wants to link',
  'dev.pending.replaces': 'This phone is linked already: confirming gives it a new key and starts its permissions again.',
  'dev.pending.code': 'Code on this PC',
  'dev.pending.ask': 'Link only if your phone shows exactly the same code.',
  'dev.pending.yes': 'Codes match: link',
  'dev.pending.no': 'Not mine: refuse',
  'dev.platform.web': 'phone browser',
  'dev.platform.android': 'Android app',
  'dev.platform.ios': 'iPhone app',
  'dev.lastSeen': 'Last seen {when}',
  'dev.never': 'Not seen since it was linked',
  'dev.live': 'Connected now',
  'dev.perm.talk': 'Talk and call',
  'dev.perm.progress': 'See task progress',
  'dev.perm.send_photo': 'Send photos',
  'dev.perm.approve': 'Approve actions',
  'dev.perm.settings': 'Change the character',
  'dev.perm.computer': 'Ask for computer actions',
  'dev.perm.computerNote': 'Not used yet: kept off.',
  'dev.revoke': 'Revoke',
  'dev.revokeAsk': 'Revoke {name}? Its call ends now and it must be linked again to come back.',
  'dev.revokeYes': 'Revoke',
  'dev.cancel': 'Cancel',
  'dev.notifyTitle': 'Notifications to phones',
  'dev.notifyHint': 'Stopping notifications does not unlink a phone, and revoking a phone does not stop its notifications.',
  'dev.notifyNone': 'No phone gets notifications.',
  'dev.notifyFailed': 'The phones that get notifications could not be read right now.',
  'dev.loadFailed': 'The linked devices could not be read right now.',
  'dev.notifyStop': 'Stop notifications',
  'dev.err.secure_storage_unprotected': 'This PC has no protected storage for secrets, so nothing was saved.',
  'dev.err.write_failed': 'The change could not be saved. Try again.',
  'dev.err.revoked_for_now': 'Revoked for now, but the change could not be saved: revoke it again after a restart.',
  'dev.err.locked': 'Unlock Jarvis first.',
  'dev.err.signed_out': 'Sign in to your account first.',
  'dev.err.expired': 'That request is no longer waiting. Ask again from the phone.',
  'dev.err.registry_unreadable': 'The saved list of linked devices could not be read.',
  'dev.err.failed': 'It did not work. Try again.',
};

export type DeviceKey = keyof typeof DEVICES_EN;

export const DEVICES_BN: Partial<Record<DeviceKey, string>> = {
  'dev.title': 'যুক্ত ডিভাইস',
  'dev.intro': 'শুধু এখানে যুক্ত করা ফোনই এই পিসির জার্ভিসকে কল করতে পারে। প্রতিটি ফোন একবার, এই পিসি থেকে, দুই স্ক্রিনে একই ৬ সংখ্যার কোড মিলিয়ে যুক্ত হয়। নতুন ফোন কথা বলতে ও কাজের অগ্রগতি দেখতে পারে; বাকিগুলো নিচে চালু করুন।',
  'dev.relink': '১৯ ডিসেম্বর ২০২৬-এর আগে যুক্ত ফোন আবার যুক্ত করতে হবে: ফোনে জার্ভিস খুলে "Link this phone" চাপুন, তারপর এখানে কোডটি নিশ্চিত করুন।',
  'dev.none': 'এই পিসিতে এখনো কোনো ফোন যুক্ত নেই।',
  'dev.unprotected': 'এই পিসিতে গোপন তথ্য রাখার সুরক্ষিত জায়গা নেই (লিনাক্সে: কোনো কিরিং নেই), তাই এখানে ফোন যুক্ত করা যাবে না।',
  'dev.unreadable': 'যুক্ত ডিভাইসের তালিকাটি পড়া যায়নি, তাই যতক্ষণ না পড়া যায় কোনো ফোন গ্রহণ করা হবে না।',
  'dev.pending.title': 'একটি ফোন যুক্ত হতে চাইছে',
  'dev.pending.replaces': 'এই ফোনটি আগে থেকেই যুক্ত: নিশ্চিত করলে এটি নতুন চাবি পাবে এবং অনুমতিগুলো আবার শুরু থেকে হবে।',
  'dev.pending.code': 'এই পিসির কোড',
  'dev.pending.ask': 'শুধু তখনই যুক্ত করুন যদি ফোনে হুবহু একই কোড দেখা যায়।',
  'dev.pending.yes': 'কোড মিলেছে: যুক্ত করুন',
  'dev.pending.no': 'আমার নয়: বাতিল',
  'dev.platform.web': 'ফোনের ব্রাউজার',
  'dev.platform.android': 'অ্যান্ড্রয়েড অ্যাপ',
  'dev.platform.ios': 'আইফোন অ্যাপ',
  'dev.lastSeen': 'শেষ দেখা {when}',
  'dev.never': 'যুক্ত হওয়ার পর আর দেখা যায়নি',
  'dev.live': 'এখন সংযুক্ত',
  'dev.perm.talk': 'কথা বলা ও কল',
  'dev.perm.progress': 'কাজের অগ্রগতি দেখা',
  'dev.perm.send_photo': 'ছবি পাঠানো',
  'dev.perm.approve': 'কাজ অনুমোদন করা',
  'dev.perm.settings': 'চরিত্র বদলানো',
  'dev.perm.computer': 'কম্পিউটারের কাজ চাওয়া',
  'dev.perm.computerNote': 'এখনো ব্যবহার হয় না: বন্ধ রাখা আছে।',
  'dev.revoke': 'বাতিল করুন',
  'dev.revokeAsk': '{name} বাতিল করবেন? এর কল এখনই শেষ হবে, ফিরতে হলে আবার যুক্ত করতে হবে।',
  'dev.revokeYes': 'বাতিল করুন',
  'dev.cancel': 'না',
  'dev.notifyTitle': 'ফোনে নোটিফিকেশন',
  'dev.notifyHint': 'নোটিফিকেশন বন্ধ করলে ফোন বিচ্ছিন্ন হয় না, আর ফোন বাতিল করলে তার নোটিফিকেশন বন্ধ হয় না।',
  'dev.notifyNone': 'কোনো ফোন নোটিফিকেশন পায় না।',
  'dev.notifyFailed': 'কোন ফোনগুলো নোটিফিকেশন পায় তা এই মুহূর্তে পড়া গেল না।',
  'dev.loadFailed': 'যুক্ত ডিভাইসগুলো এই মুহূর্তে পড়া গেল না।',
  'dev.notifyStop': 'নোটিফিকেশন বন্ধ করুন',
  'dev.err.secure_storage_unprotected': 'এই পিসিতে সুরক্ষিত জায়গা নেই, তাই কিছুই সংরক্ষণ হয়নি।',
  'dev.err.write_failed': 'পরিবর্তনটি সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন।',
  'dev.err.revoked_for_now': 'এখনকার মতো বাতিল হয়েছে, কিন্তু সংরক্ষণ হয়নি: অ্যাপ আবার চালুর পর আবার বাতিল করুন।',
  'dev.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'dev.err.signed_out': 'আগে অ্যাকাউন্টে সাইন ইন করুন।',
  'dev.err.expired': 'অনুরোধটি আর অপেক্ষায় নেই। ফোন থেকে আবার চান।',
  'dev.err.registry_unreadable': 'যুক্ত ডিভাইসের তালিকাটি পড়া যায়নি।',
  'dev.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
};

export function dx(key: DeviceKey, vars?: Record<string, string | number>): string {
  const text = withName((language() === 'bn' ? DEVICES_BN : DEVICES_EN)[key] ?? DEVICES_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** The plain words for a failure code from main. */
export function deviceError(res: { code?: string; revokedForNow?: boolean } | null | undefined): string {
  if (res?.revokedForNow) return dx('dev.err.revoked_for_now');
  const key = `dev.err.${res?.code ?? ''}`;
  return key in DEVICES_EN ? dx(key as DeviceKey) : dx('dev.err.failed');
}
