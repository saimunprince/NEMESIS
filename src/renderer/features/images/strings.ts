import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of feature B6 (pictures Jarvis makes): the chat's picture card, the privacy flag and
 * Settings → AI brain → Pictures, English and Bangla. The app's own tables (i18n/*.ts) win as soon
 * as they carry a key; until then the text comes from here (scratchpad b6-image-i18n.tsv has the same rows).
 */
export const IMAGES_EN = {
  'images.kind': 'Picture',
  'images.made': 'Made a picture',
  'images.copied': 'Saved an edited copy',
  'images.ai': 'AI-generated',
  'images.aiHint': 'Made by an AI model (Google Gemini). The file is labelled AI-generated too.',
  'images.cardLabel': 'AI-generated picture: {name}',
  'images.previewAlt': 'AI-generated picture: {name}',
  'images.previewOff': 'Preview unavailable',
  'images.copy': 'Copy',
  'images.copyHint': 'Copy {name} to the clipboard',
  'images.copied.ok': 'Copied to the clipboard.',
  'images.revealHint': 'Show {name} in Documents\\Jarvis\\Images',
  'images.err.copy_failed': 'The picture could not be copied.',
  'images.err.not_picture': 'This is not a picture Jarvis can show.',
  'images.err.too_large': 'This picture is too large to preview.',
  'images.flag': 'Sending a picture request to Google',
  'images.flagHint': 'Jarvis is making a picture: your description (and a picture you asked to change) is being sent to Google on your Gemini key. Off as soon as it is done.',
  'images.set.title': 'Pictures',
  'images.set.intro': 'Jarvis can draw pictures (a logo idea, an illustration) and change a picture you attach. Your description, and a picture you ask to change, are sent to Google on your own Gemini key, and each picture uses that key\'s image quota. Pictures are saved in Documents\\Jarvis\\Images, labelled AI-generated.',
  'images.set.noKey': 'Not connected: pictures need your own Gemini key (Settings → AI keys).',
  'images.set.cloud': 'Not connected: pictures run on your own Gemini key, not on Jarvis Cloud.',
  'images.set.model': 'Picture model',
  'images.set.default': 'Default (Jarvis chooses)',
  'images.set.defaultHint': 'The first model in Jarvis\'s list.',
  'images.set.current': 'Now: {model}',
  'images.set.load': 'Show the models on my key',
  'images.set.loading': 'Asking Google which picture models your key offers…',
  'images.set.notOffered': 'not on your key',
  'images.set.other': 'Another model id',
  'images.set.otherHint': 'Only if Google offers an image model that is not listed here.',
  'images.set.use': 'Use',
  'images.set.saved': 'Saved. It is used from the next conversation.',
  'images.set.bad': 'That is not a model id (letters, digits, dots and dashes only).',
  'images.set.loadFailed': 'Could not read the models on your key: {why}',
  'images.set.none': 'Your key offers no picture models that Jarvis knows.',
} as const;

export type ImagesKey = keyof typeof IMAGES_EN;

export const IMAGES_BN: Record<ImagesKey, string> = {
  'images.kind': 'ছবি',
  'images.made': 'একটি ছবি বানানো হয়েছে',
  'images.copied': 'বদলানো ছবির নতুন কপি রাখা হয়েছে',
  'images.ai': 'এআই-তৈরি',
  'images.aiHint': 'একটি এআই মডেল (গুগল জেমিনি) এটি বানিয়েছে। ফাইলেও এআই-তৈরি লেখা আছে।',
  'images.cardLabel': 'এআই-তৈরি ছবি: {name}',
  'images.previewAlt': 'এআই-তৈরি ছবি: {name}',
  'images.previewOff': 'প্রিভিউ পাওয়া যাচ্ছে না',
  'images.copy': 'কপি',
  'images.copyHint': '{name} ক্লিপবোর্ডে কপি করুন',
  'images.copied.ok': 'ক্লিপবোর্ডে কপি হয়েছে।',
  'images.revealHint': 'Documents\\Jarvis\\Images ফোল্ডারে {name} দেখান',
  'images.err.copy_failed': 'ছবিটি কপি করা যায়নি।',
  'images.err.not_picture': 'এটি এমন ছবি নয় যা জার্ভিস দেখাতে পারে।',
  'images.err.too_large': 'ছবিটি প্রিভিউ দেখানোর জন্য অনেক বড়।',
  'images.flag': 'ছবির অনুরোধ গুগলে যাচ্ছে',
  'images.flagHint': 'জার্ভিস একটি ছবি বানাচ্ছে: আপনার বর্ণনা (আর যে ছবি বদলাতে বলেছেন) আপনার জেমিনি কী দিয়ে গুগলে পাঠানো হচ্ছে। কাজ শেষ হলেই এটি বন্ধ হয়।',
  'images.set.title': 'ছবি',
  'images.set.intro': 'জার্ভিস ছবি আঁকতে পারে (লোগোর আইডিয়া, ইলাস্ট্রেশন) আর আপনার সংযুক্ত ছবি বদলাতে পারে। আপনার বর্ণনা, আর যে ছবি বদলাতে বলেন, আপনার নিজের জেমিনি কী দিয়ে গুগলে পাঠানো হয়, আর প্রতিটি ছবি সেই কী-এর ছবির কোটা খরচ করে। ছবিগুলো Documents\\Jarvis\\Images ফোল্ডারে এআই-তৈরি লেবেলসহ রাখা হয়।',
  'images.set.noKey': 'যুক্ত নেই: ছবির জন্য আপনার নিজের জেমিনি কী লাগবে (সেটিংস → এআই কী)।',
  'images.set.cloud': 'যুক্ত নেই: ছবি আপনার নিজের জেমিনি কী-তে চলে, জার্ভিস ক্লাউডে নয়।',
  'images.set.model': 'ছবির মডেল',
  'images.set.default': 'ডিফল্ট (জার্ভিস বেছে নেয়)',
  'images.set.defaultHint': 'জার্ভিসের তালিকার প্রথম মডেল।',
  'images.set.current': 'এখন: {model}',
  'images.set.load': 'আমার কী-তে থাকা মডেলগুলো দেখান',
  'images.set.loading': 'আপনার কী-তে কোন ছবির মডেল আছে, গুগলকে জিজ্ঞেস করা হচ্ছে…',
  'images.set.notOffered': 'আপনার কী-তে নেই',
  'images.set.other': 'অন্য মডেল আইডি',
  'images.set.otherHint': 'শুধু যদি গুগল এমন কোনো ছবির মডেল দেয় যা এখানে নেই।',
  'images.set.use': 'ব্যবহার করুন',
  'images.set.saved': 'সংরক্ষিত। পরের কথোপকথন থেকে এটি ব্যবহার হবে।',
  'images.set.bad': 'এটি মডেল আইডি নয় (শুধু অক্ষর, সংখ্যা, ডট আর ড্যাশ)।',
  'images.set.loadFailed': 'আপনার কী-এর মডেলগুলো পড়া যায়নি: {why}',
  'images.set.none': 'আপনার কী-তে জার্ভিসের চেনা কোনো ছবির মডেল নেই।',
};

export function imagesText(key: ImagesKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? IMAGES_BN : IMAGES_EN)[key] ?? IMAGES_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The error line for a failed preview / copy / open / reveal (picture codes first, then the file card's). */
export function imagesError(code: string): string | null {
  const key = `images.err.${code}` as ImagesKey;
  return key in IMAGES_EN ? imagesText(key) : null;
}
