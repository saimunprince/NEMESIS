import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Add-ons the installer does not carry for licence reasons (electron/services/addons,
 * docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md): the brain's program (Claude Code) in Settings > Brain,
 * the offline speech packs in Settings > Voice. English and Bangla; {placeholders} are filled by `adt`.
 */
export const ADDON_EN = {
  'brain-cli.title': "The brain's program",
  'brain-cli.what':
    "The Claude brain and the work desk run on Anthropic's Claude Code program. It is not part of the installer: Jarvis downloads it from Anthropic's official package (npm) when you agree to its terms.",
  'brain-cli.missing': 'The brain is not set up yet. Set it up to use the Claude brain and the work desk; the other brains work without it.',
  'brain-cli.present': 'Found Claude Code already installed on this PC; nothing to download.',
  'offline-speech.title': 'Offline speech pack',
  'offline-speech.what':
    'Listening, speaking and the wake word without the internet (sherpa-onnx, the Whisper ears, the English and Bangla offline voices, the wake-word model). It is not part of the installer: Jarvis downloads it from its publishers when you agree to the terms below.',
  'offline-speech.missing': 'Not installed. Cloud speech works without it; offline speech, Local-only mode and the wake word need it.',
  'offline-speech.present': 'Found in this copy of the app; nothing to download.',
  'offline-ears-small.title': 'More accurate offline ears',
  'offline-ears-small.what': 'The Whisper small model: better offline hearing, about twice as slow. Needs the offline speech pack first.',
  'offline-ears-small.missing': 'Not installed. The offline speech pack hears with the base model without it.',
  'offline-ears-small.present': 'Found in this copy of the app; nothing to download.',
  ready: 'Installed.',
  unsupported: 'There is no build of this part for this system.',
  size: 'Download: about {mb} MB',
  source: 'From: {source}',
  version: 'Version {version}',
  terms: 'Licence and terms',
  readTerms: 'Read the terms',
  agree: 'I have read the terms above and agree to them',
  install: 'Set up',
  cancel: 'Stop',
  remove: 'Remove',
  removeAsk: 'Remove it from this PC? You can set it up again later.',
  keep: 'Keep',
  installing: 'Downloading… {got} of {total} MB',
  installingNoTotal: 'Working… {got} MB',
  unpacking: 'Unpacking and checking…',
  requires: 'Set up the offline speech pack first.',
  restart: 'Done. The voice engine restarts with it at the next conversation.',
  failedLoad: 'The list of downloadable parts could not be read.',
  'err.consent_required': 'Tick the box to agree to the terms first.',
  'err.local_only': 'Local-only mode is on, so nothing is downloaded. Turn it off in Settings > Safety to set this up.',
  'err.busy': 'It is already being set up.',
  'err.locked': 'Unlock the app first.',
  'err.cancelled': 'Stopped. Nothing was installed.',
  'err.integrity': 'The download did not match its published checksum, so it was thrown away. Try again later.',
  'err.network': 'No connection to the download server. Check the internet and try again.',
  'err.timeout': 'The download server stopped answering. Try again.',
  'err.in_use': 'It is in use. End the conversation, then try again.',
  'err.requires': 'Set up the offline speech pack first.',
  'err.unsupported': 'There is no build of this part for this system.',
  'err.failed': 'Setting it up failed: {message}',
} as const;

export type AddonKey = keyof typeof ADDON_EN;

export const ADDON_BN: Record<AddonKey, string> = {
  'brain-cli.title': 'ব্রেইনের প্রোগ্রাম',
  'brain-cli.what':
    'Claude ব্রেইন আর ওয়ার্ক ডেস্ক চলে Anthropic-এর Claude Code প্রোগ্রামে। এটা ইনস্টলারের অংশ নয়: আপনি এর শর্তে রাজি হলে জার্ভিস এটা Anthropic-এর অফিসিয়াল প্যাকেজ (npm) থেকে ডাউনলোড করে।',
  'brain-cli.missing': 'ব্রেইন এখনো সেট আপ হয়নি। Claude ব্রেইন আর ওয়ার্ক ডেস্ক ব্যবহার করতে এটা সেট আপ করুন; অন্য ব্রেইনগুলো এটা ছাড়াই চলে।',
  'brain-cli.present': 'এই পিসিতে Claude Code আগে থেকেই ইনস্টল করা আছে; কিছু ডাউনলোড করতে হবে না।',
  'offline-speech.title': 'অফলাইন স্পিচ প্যাক',
  'offline-speech.what':
    'ইন্টারনেট ছাড়া শোনা, বলা আর ওয়েক ওয়ার্ড (sherpa-onnx, Whisper কান, ইংরেজি আর বাংলা অফলাইন কণ্ঠ, ওয়েক-ওয়ার্ড মডেল)। এটা ইনস্টলারের অংশ নয়: নিচের শর্তে আপনি রাজি হলে জার্ভিস এটা এর প্রকাশকদের কাছ থেকে ডাউনলোড করে।',
  'offline-speech.missing': 'ইনস্টল করা নেই। ক্লাউড স্পিচ এটা ছাড়াই চলে; অফলাইন স্পিচ, শুধু-লোকাল মোড আর ওয়েক ওয়ার্ডের জন্য এটা লাগে।',
  'offline-speech.present': 'অ্যাপের এই কপিতেই আছে; কিছু ডাউনলোড করতে হবে না।',
  'offline-ears-small.title': 'আরও নির্ভুল অফলাইন কান',
  'offline-ears-small.what': 'Whisper small মডেল: অফলাইনে আরও ভালো শোনে, প্রায় দ্বিগুণ ধীর। আগে অফলাইন স্পিচ প্যাক লাগবে।',
  'offline-ears-small.missing': 'ইনস্টল করা নেই। এটা ছাড়া অফলাইন স্পিচ প্যাক base মডেল দিয়ে শোনে।',
  'offline-ears-small.present': 'অ্যাপের এই কপিতেই আছে; কিছু ডাউনলোড করতে হবে না।',
  ready: 'ইনস্টল করা আছে।',
  unsupported: 'এই সিস্টেমের জন্য এই অংশের কোনো বিল্ড নেই।',
  size: 'ডাউনলোড: প্রায় {mb} MB',
  source: 'উৎস: {source}',
  version: 'ভার্সন {version}',
  terms: 'লাইসেন্স আর শর্ত',
  readTerms: 'শর্তগুলো পড়ুন',
  agree: 'উপরের শর্তগুলো পড়েছি এবং এতে রাজি',
  install: 'সেট আপ করুন',
  cancel: 'থামান',
  remove: 'সরান',
  removeAsk: 'এই পিসি থেকে সরাবেন? পরে আবার সেট আপ করা যাবে।',
  keep: 'রাখুন',
  installing: 'ডাউনলোড হচ্ছে… {total} MB-এর মধ্যে {got} MB',
  installingNoTotal: 'কাজ চলছে… {got} MB',
  unpacking: 'খোলা আর যাচাই করা হচ্ছে…',
  requires: 'আগে অফলাইন স্পিচ প্যাক সেট আপ করুন।',
  restart: 'হয়ে গেছে। পরের কথোপকথনে ভয়েস ইঞ্জিন এটা নিয়ে আবার চালু হবে।',
  failedLoad: 'ডাউনলোডযোগ্য অংশের তালিকা পড়া যায়নি।',
  'err.consent_required': 'আগে বাক্সে টিক দিয়ে শর্তে রাজি হোন।',
  'err.local_only': 'শুধু-লোকাল মোড চালু, তাই কিছু ডাউনলোড হয় না। এটা সেট আপ করতে সেটিংস > নিরাপত্তা থেকে মোডটা বন্ধ করুন।',
  'err.busy': 'এটা এখন সেট আপ হচ্ছে।',
  'err.locked': 'আগে অ্যাপ আনলক করুন।',
  'err.cancelled': 'থামানো হয়েছে। কিছু ইনস্টল হয়নি।',
  'err.integrity': 'ডাউনলোড করা ফাইল প্রকাশিত চেকসামের সাথে মেলেনি, তাই ফেলে দেওয়া হয়েছে। পরে আবার চেষ্টা করুন।',
  'err.network': 'ডাউনলোড সার্ভারের সাথে সংযোগ নেই। ইন্টারনেট দেখে আবার চেষ্টা করুন।',
  'err.timeout': 'ডাউনলোড সার্ভার সাড়া দেওয়া বন্ধ করেছে। আবার চেষ্টা করুন।',
  'err.in_use': 'এটা এখন ব্যবহার হচ্ছে। কথোপকথন শেষ করে আবার চেষ্টা করুন।',
  'err.requires': 'আগে অফলাইন স্পিচ প্যাক সেট আপ করুন।',
  'err.unsupported': 'এই সিস্টেমের জন্য এই অংশের কোনো বিল্ড নেই।',
  'err.failed': 'সেট আপ ব্যর্থ হয়েছে: {message}',
};

/** One add-on string in the app language, with the chosen assistant name and {placeholders} filled. */
export function adt(key: AddonKey, vars: Record<string, string | number> = {}): string {
  const fill = (raw: string) => raw.replace(/\{(\w+)\}/g, (_m, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
  return withName(fill((language() === 'bn' ? ADDON_BN : ADDON_EN)[key] ?? ADDON_EN[key]));
}

/** The words for a refusal / failure code from addons:install (unknown codes fall back to "failed"). */
export function addonError(code: string | undefined, message?: string): string {
  const key = `err.${code || 'failed'}` as AddonKey;
  if (key in ADDON_EN && key !== 'err.failed') return adt(key);
  return adt('err.failed', { message: message || code || '' });
}
