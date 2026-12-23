import { language } from '../../i18n';
import { assistantName, withName } from '../../i18n/name';

/**
 * Settings → Interface → Numbered controls (FREEFALL_AUDIT.md F11; engine jarvis_voice/element_table.py). One switch,
 * off by default. Its words live here, English and Bangla, like the attached-files group's (attachedStrings.ts).
 * {name} in these strings is the assistant's own name (assistantName), never a fixed one.
 */
export const ELEMENT_TABLE_EN = {
  title: 'Numbered controls',
  label: 'Send a numbered list of on-screen controls with each screenshot',
  hint:
    'Off by default. When on, every screenshot {name} takes during screen control comes with a short numbered list of the buttons, boxes, links and menu items of the window in front (their names, where they are, and a few words of what a text box holds), so {name} can click one by its number. The list is read on this PC and goes to the brain with the picture. Right before a click by number {name} checks that the control is still the same and in the same place, and refuses if it moved, changed its name or is gone; every other check and question of a click stays. Never read: private windows, password boxes, boxes named for a PIN or a code. Works where screen control works (Windows). The list size is a first value, not yet measured.',
  saved: 'Saved. It applies from the next conversation.',
  failed: 'The setting could not be saved.',
} as const;

type Key = keyof typeof ELEMENT_TABLE_EN;

export const ELEMENT_TABLE_BN: Record<Key, string> = {
  title: 'নম্বর দেওয়া কন্ট্রোল',
  label: 'প্রতিটি স্ক্রিনশটের সঙ্গে স্ক্রিনের কন্ট্রোলগুলোর নম্বর দেওয়া তালিকা পাঠাও',
  hint:
    'শুরুতে বন্ধ থাকে। চালু করলে স্ক্রিন নিয়ন্ত্রণের সময় {name} যে স্ক্রিনশট নেয়, তার সঙ্গে সামনের উইন্ডোর বোতাম, বক্স, লিংক আর মেনু আইটেমের একটি ছোট নম্বর দেওয়া তালিকা যায় (নাম, কোথায় আছে, আর লেখার বক্সে কী আছে তার কয়েকটি শব্দ), যাতে {name} নম্বর ধরে ক্লিক করতে পারে। তালিকাটি এই পিসিতেই পড়া হয় এবং ছবির সঙ্গে ব্রেইনের কাছে যায়। নম্বর ধরে ক্লিকের ঠিক আগে {name} দেখে নেয় কন্ট্রোলটি একই আছে আর একই জায়গায় আছে কি না; সরে গেলে, নাম বদলালে বা না থাকলে ক্লিক করে না। ক্লিকের বাকি সব যাচাই আর প্রশ্ন আগের মতোই থাকে। কখনো পড়া হয় না: প্রাইভেট উইন্ডো, পাসওয়ার্ড বক্স, PIN বা কোডের নামে থাকা বক্স। যেখানে স্ক্রিন নিয়ন্ত্রণ চলে (Windows) সেখানেই কাজ করে। তালিকার আকার প্রাথমিক মান, এখনো মাপা হয়নি।',
  saved: 'সংরক্ষিত হয়েছে। পরের কথোপকথন থেকে চালু হবে।',
  failed: 'সেটিংটি সংরক্ষণ করা যায়নি।',
};

export function ett(key: Key): string {
  const text = withName((language() === 'bn' ? ELEMENT_TABLE_BN : ELEMENT_TABLE_EN)[key] ?? ELEMENT_TABLE_EN[key]);
  return text.split('{name}').join(assistantName());
}
