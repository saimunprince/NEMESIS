import { language } from '../../i18n';
import { withName } from '../../i18n/name';
import { systemKind } from '../../i18n/system';

/**
 * Words of "ask about an area of the screen" (plan R2) and "ask beside the mouse" (plan R8):
 * the selection window, the answer box and their Settings group. English and Bangla, like the
 * Local-only group's (features/settings/localOnlyStrings.ts). `{keys}` is the shortcut.
 */
export const ASK_EN = {
  // The selection window
  'area.hint': 'Drag a box round what you want to ask about. Esc cancels.',
  'area.loading': 'Getting the picture of this screen ready…',
  'area.failed': 'The picture of this screen is not available. Press Esc.',
  'area.placeholder': 'Ask about this area…',
  'area.ask': 'Ask',
  'area.aloud': 'Ask aloud',
  'area.cancel': 'Cancel',
  'area.keys': 'Enter asks · Esc cancels · drag again for a new box',
  'area.tooSmall': 'That box is too small. Drag a bigger one.',
  'area.defaultQuestion': 'What is this? Explain this part of my screen.',
  'area.region': 'The selected area',
  // The answer box
  'ask.placeholder': 'Ask Jarvis…',
  'ask.send': 'Ask',
  'ask.close': 'Close',
  'ask.keys': 'Enter asks · Esc closes',
  'ask.areaTitle': 'About the area you selected',
  'ask.aloud': 'Ask your question aloud now.',
  'ask.waiting': 'Waiting for the answer…',
  'ask.error.no_window': 'Jarvis’s main window is not ready (still starting, or signed out). Try again in a moment.',
  'ask.error.no_answer': 'Jarvis’s main window did not take the question. Try again in a moment.',
  'ask.error.locked': 'Jarvis is locked.',
  'ask.error.timeout': 'No answer came in time. The conversation is in the chat.',
  'ask.error.failed': 'The answer could not be shown here. The conversation is in the chat.',
  'ask.error.lane': 'Asking from anywhere works with Jarvis Voice, not the classic work desk. Switch the voice assistant to Jarvis Voice to use it.',
  // Settings > Interface
  'set.title': 'Ask from anywhere',
  'set.areaLabel': 'Ask about an area of the screen',
  'set.areaHint':
    'Off by default. Press {keys}, drag a box round anything on the screen and ask about it, typed or aloud. Only the box is offered to the brain, under the same rules as any screen picture; Esc cancels and keeps nothing. Works with Jarvis Voice, not the classic work desk.',
  'set.cursorLabel': 'Ask beside the mouse',
  'set.cursorHint':
    'Off by default. Press {keys} to open a small box beside the mouse pointer, type a question and press Enter. The answer shows beside it and the main window stays closed. Esc closes it and gives the keyboard back to your app.',
  'set.keys': 'Shortcut: {keys}',
  'set.conflict.jarvis': 'Another Jarvis shortcut uses {keys}, so this one is not set.',
  'set.conflict.taken': 'Another app holds {keys}, so the keys do not reach Jarvis. Free them in that app, then switch this off and on again.',
  'set.conflict.unsupported': 'This desktop does not let apps take global shortcuts (Wayland), so {keys} does nothing here.',
  'set.failed': 'The setting could not be saved.',
  'set.locked': 'Jarvis is locked or signed out, so this cannot be changed now. Unlock it or sign in first.',
} as const;

export type AskKey = keyof typeof ASK_EN;

export const ASK_BN: Record<AskKey, string> = {
  'area.hint': 'যেটা নিয়ে জিজ্ঞেস করতে চান, তার চারপাশে টেনে একটা বক্স আঁকুন। Esc চাপলে বাতিল।',
  'area.loading': 'এই স্ক্রিনের ছবি তৈরি হচ্ছে…',
  'area.failed': 'এই স্ক্রিনের ছবি পাওয়া যায়নি। Esc চাপুন।',
  'area.placeholder': 'এই অংশ নিয়ে জিজ্ঞেস করুন…',
  'area.ask': 'জিজ্ঞেস করো',
  'area.aloud': 'মুখে বলে জিজ্ঞেস করো',
  'area.cancel': 'বাতিল',
  'area.keys': 'Enter জিজ্ঞেস করে · Esc বাতিল করে · নতুন বক্সের জন্য আবার টানুন',
  'area.tooSmall': 'বক্সটা খুব ছোট। আরেকটু বড় করে টানুন।',
  'area.defaultQuestion': 'এটা কী? স্ক্রিনের এই অংশটা বুঝিয়ে বলো।',
  'area.region': 'বাছাই করা অংশ',
  'ask.placeholder': 'জার্ভিসকে জিজ্ঞেস করুন…',
  'ask.send': 'জিজ্ঞেস করো',
  'ask.close': 'বন্ধ করো',
  'ask.keys': 'Enter জিজ্ঞেস করে · Esc বন্ধ করে',
  'ask.areaTitle': 'আপনার বাছাই করা অংশ নিয়ে',
  'ask.aloud': 'এখন মুখে প্রশ্নটা বলুন।',
  'ask.waiting': 'উত্তরের অপেক্ষা…',
  'ask.error.no_window': 'জার্ভিসের মূল উইন্ডো এখনো তৈরি নয় (চালু হচ্ছে, অথবা সাইন আউট করা)। একটু পরে আবার চেষ্টা করুন।',
  'ask.error.no_answer': 'জার্ভিসের মূল উইন্ডো প্রশ্নটা নেয়নি। একটু পরে আবার চেষ্টা করুন।',
  'ask.error.locked': 'জার্ভিস লক করা আছে।',
  'ask.error.timeout': 'সময়মতো উত্তর আসেনি। কথোপকথনটা চ্যাটে আছে।',
  'ask.error.failed': 'উত্তরটা এখানে দেখানো গেল না। কথোপকথনটা চ্যাটে আছে।',
  'ask.error.lane': 'যেকোনো জায়গা থেকে জিজ্ঞেস করা জার্ভিস ভয়েসে চলে, ক্লাসিক ওয়ার্ক ডেস্কে নয়। এটা ব্যবহার করতে ভয়েস অ্যাসিস্ট্যান্ট জার্ভিস ভয়েসে বদলে নিন।',
  'set.title': 'যেকোনো জায়গা থেকে জিজ্ঞেস',
  'set.areaLabel': 'স্ক্রিনের একটা অংশ নিয়ে জিজ্ঞেস',
  'set.areaHint':
    'শুরুতে বন্ধ থাকে। {keys} চাপুন, স্ক্রিনের যেকোনো কিছুর চারপাশে বক্স টানুন আর লিখে বা মুখে বলে জিজ্ঞেস করুন। শুধু বক্সের অংশটাই মস্তিষ্ককে দেখার জন্য দেওয়া হয়, যেকোনো স্ক্রিনের ছবির মতো একই নিয়মে; Esc বাতিল করে, কিছুই রাখে না। জার্ভিস ভয়েসে চলে, ক্লাসিক ওয়ার্ক ডেস্কে নয়।',
  'set.cursorLabel': 'মাউসের পাশে জিজ্ঞেস',
  'set.cursorHint':
    'শুরুতে বন্ধ থাকে। {keys} চাপলে মাউস পয়েন্টারের পাশে একটা ছোট বক্স খোলে; প্রশ্ন লিখে Enter চাপুন। উত্তর পাশেই দেখায়, মূল উইন্ডো বন্ধই থাকে। Esc বক্সটা বন্ধ করে কিবোর্ড আপনার অ্যাপে ফিরিয়ে দেয়।',
  'set.keys': 'শর্টকাট: {keys}',
  'set.conflict.jarvis': 'জার্ভিসের আরেকটা শর্টকাট {keys} ব্যবহার করছে, তাই এটা সেট হয়নি।',
  'set.conflict.taken': 'অন্য একটা অ্যাপ {keys} ধরে রেখেছে, তাই কী-গুলো জার্ভিসের কাছে আসে না। সেই অ্যাপে কী-গুলো ছেড়ে দিন, তারপর এটা বন্ধ করে আবার চালু করুন।',
  'set.conflict.unsupported': 'এই ডেস্কটপ অ্যাপকে গ্লোবাল শর্টকাট নিতে দেয় না (Wayland), তাই এখানে {keys} কিছু করে না।',
  'set.failed': 'সেটিংটা সেভ করা যায়নি।',
  'set.locked': 'জার্ভিস লক বা সাইন আউট করা আছে, তাই এখন এটা বদলানো যাবে না। আগে আনলক বা সাইন ইন করুন।',
};

/** A word of these features in the interface's language, with the assistant's chosen name. */
export function ax(key: AskKey, keys = ''): string {
  return withName((language() === 'bn' ? ASK_BN : ASK_EN)[key] ?? ASK_EN[key]).replace(/\{keys\}/g, keys);
}

/**
 * "Control+Shift+A" as people read it: "Ctrl + Shift + A". On a Mac (i18n/system.ts) with the Mac's
 * key names: "Control + Option + A", and Command / CommandOrControl as "⌘".
 */
export function keysLabel(accelerator: string, mac = systemKind() === 'macos'): string {
  const name = (part: string): string => {
    if (part === 'Command' || part === 'Cmd' || part === 'CommandOrControl' || part === 'CmdOrCtrl') return mac ? '⌘' : 'Ctrl';
    if (part === 'Control' || part === 'Ctrl') return mac ? 'Control' : 'Ctrl';
    if (part === 'Alt' || part === 'Option') return mac ? 'Option' : 'Alt';
    return part;
  };
  return String(accelerator || '')
    .split('+')
    .filter(Boolean)
    .map(name)
    .join(' + ');
}
