import { language } from '../../i18n';
import { assistantName, withName } from '../../i18n/name';

/**
 * Settings → Interface → Screen work for a local model (FREEFALL_AUDIT.md F17; engine
 * jarvis_voice/vision/text_lane.py). One switch, off by default. Its words live here, English and Bangla, like the
 * numbered-controls group's (elementTableStrings.ts). {name} in these strings is the assistant's own name
 * (assistantName), never a fixed one.
 */
export const TEXT_LANE_EN = {
  title: 'Screen work for a local model',
  label: 'Let a local model work the screen by plain commands',
  hint:
    'Off by default. Only for a brain on your own Ollama (for example a small model that cannot see pictures). When on, {name} can hand a screen job to a plain-text lane: it reads the buttons, boxes and menus of the window in front as a numbered list, and the local model answers one short command per line ("click 3", "type 2 hello", "key ctrl+s", "done"). Each line runs as soon as it is written, with every check and question a screen action always has: what {name} may do for whom, the key and typing questions, the password rule, the emergency stop, and the stop when you take the mouse or keyboard. A line it cannot read is refused and the model is told; a control that moved is checked again and refused. The list goes only to your Ollama server, which can be this PC or another computer on your network that you set up. A cloud brain your settings fall back to gets no screen control from this switch. Works where screen control works (Windows). The step limit is a first value, not yet tried with a real model.',
  saved: 'Saved. It applies from the next conversation.',
  failed: 'The setting could not be saved.',
} as const;

type Key = keyof typeof TEXT_LANE_EN;

export const TEXT_LANE_BN: Record<Key, string> = {
  title: 'লোকাল মডেলের জন্য স্ক্রিনের কাজ',
  label: 'লোকাল মডেলকে সহজ নির্দেশ দিয়ে স্ক্রিনে কাজ করতে দাও',
  hint:
    'শুরুতে বন্ধ থাকে। শুধু আপনার নিজের Ollama-র ব্রেইনের জন্য (যেমন এমন ছোট মডেল যে ছবি দেখতে পারে না)। চালু করলে {name} স্ক্রিনের কোনো কাজ একটি সহজ লেখার পথে দিতে পারে: সামনের উইন্ডোর বোতাম, বক্স আর মেনু একটি নম্বর দেওয়া তালিকা হিসেবে পড়া হয়, আর লোকাল মডেলটি প্রতি লাইনে একটি ছোট নির্দেশ লেখে ("click 3", "type 2 hello", "key ctrl+s", "done")। প্রতিটি লাইন লেখা হওয়া মাত্র চলে, স্ক্রিনের কাজের সব যাচাই আর প্রশ্ন সহ: {name} কার জন্য কী করতে পারে, কী চাপা আর টাইপ করার প্রশ্ন, পাসওয়ার্ডের নিয়ম, জরুরি থামা, আর আপনি মাউস বা কিবোর্ড ধরলে থেমে যাওয়া। যে লাইন পড়া যায় না তা চলে না, আর মডেলকে জানানো হয়; কোনো কন্ট্রোল সরে গেলে আবার যাচাই করে থামানো হয়। তালিকাটি শুধু আপনার Ollama সার্ভারে যায়, যা এই পিসি বা আপনার নেটওয়ার্কের অন্য কোনো কম্পিউটার হতে পারে যা আপনি সেট করেছেন। সেটিংসে কোনো ক্লাউড ব্রেইনে চলে গেলে এই সুইচ থেকে সে স্ক্রিন নিয়ন্ত্রণ পায় না। যেখানে স্ক্রিন নিয়ন্ত্রণ চলে (Windows) সেখানেই কাজ করে। ধাপের সীমা প্রাথমিক মান, আসল মডেলে এখনো পরখ করা হয়নি।',
  saved: 'সংরক্ষিত হয়েছে। পরের কথোপকথন থেকে চালু হবে।',
  failed: 'সেটিংটি সংরক্ষণ করা যায়নি।',
};

export function tlt(key: Key): string {
  const text = withName((language() === 'bn' ? TEXT_LANE_BN : TEXT_LANE_EN)[key] ?? TEXT_LANE_EN[key]);
  return text.split('{name}').join(assistantName());
}
