import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Settings → Brain → Attached files (intelligence plan I11; engine jarvis_voice/attached.py). One switch,
 * off by default. Its words live here, English and Bangla, like the local-only group's (localOnlyStrings.ts).
 */
export const ATTACHED_EN = {
  title: 'Attached files',
  label: 'Read sound files, tables, workbooks and slides attached in the chat box',
  hint:
    'Off by default. When on, the chat box also takes .csv, .tsv, .xlsx and .pptx files and .m4a and .ogg recordings. A recording is turned into text on this PC with the offline speech models; it is never sent to a cloud service, and without those models it is refused. Tables, workbooks and slides are read on this PC. A PDF is handed to a Gemini brain as the file itself. An attached file counts as outside content: after it, commands and file changes in the same turn ask you first.',
} as const;

type Key = keyof typeof ATTACHED_EN;

export const ATTACHED_BN: Record<Key, string> = {
  title: 'সংযুক্ত ফাইল',
  label: 'চ্যাট বক্সে সংযুক্ত করা অডিও, টেবিল, ওয়ার্কবুক আর স্লাইড পড়ো',
  hint:
    'শুরুতে বন্ধ থাকে। চালু করলে চ্যাট বক্স .csv, .tsv, .xlsx আর .pptx ফাইল এবং .m4a ও .ogg রেকর্ডিংও নেয়। রেকর্ডিং এই পিসিতেই অফলাইন স্পিচ মডেল দিয়ে লেখায় বদলানো হয়; কখনো ক্লাউড সেবায় পাঠানো হয় না, আর সেই মডেলগুলো না থাকলে ফাইলটি নেওয়া হয় না। টেবিল, ওয়ার্কবুক আর স্লাইড এই পিসিতেই পড়া হয়। Gemini ব্রেইনকে PDF ফাইলটাই দেওয়া হয়। সংযুক্ত ফাইল বাইরের লেখা হিসেবে গণ্য হয়: এর পরে একই পালায় কোনো কমান্ড বা ফাইল বদলের আগে আপনাকে জিজ্ঞেস করা হয়।',
};

export function att(key: Key): string {
  return withName((language() === 'bn' ? ATTACHED_BN : ATTACHED_EN)[key] ?? ATTACHED_EN[key]);
}
