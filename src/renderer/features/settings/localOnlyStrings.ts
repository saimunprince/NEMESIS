import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Settings → Safety → Local-only mode (remediation L01; electron/services/local-only.js and the engine's
 * jarvis_voice/local_only.py). One switch, off by default. Its words live here, English and Bangla,
 * like the web-safety group's (features/websafety/strings.ts).
 */
export const LOCAL_ONLY_EN = {
  title: 'Local-only mode',
  label: 'Keep everything on this PC and my local network',
  hint:
    'Off by default. When on, Jarvis thinks only with your own Ollama server on this PC or your local network, listens and speaks with the offline voice models installed on this PC, and searches its memory only with a local embedding server. Web search, browsing, Chrome control, pictures, mail, calendar, phone messages and connectors are refused. Sign-in, account sync, update checks and the news and weather cards are blocked while it is on. Nothing falls back to a cloud service: if a local part is missing, Jarvis says what is missing.',
  failed: 'The Local-only setting could not be read.',
} as const;

type Key = keyof typeof LOCAL_ONLY_EN;

export const LOCAL_ONLY_BN: Record<Key, string> = {
  title: 'শুধু-লোকাল মোড',
  label: 'সবকিছু এই পিসি আর আমার লোকাল নেটওয়ার্কের মধ্যে রাখো',
  hint:
    'শুরুতে বন্ধ থাকে। চালু করলে জার্ভিস শুধু এই পিসি বা আপনার লোকাল নেটওয়ার্কে থাকা আপনার নিজের Ollama সার্ভার দিয়ে ভাবে, এই পিসিতে ইনস্টল করা অফলাইন ভয়েস মডেল দিয়ে শোনে ও বলে, আর মেমরি খোঁজে শুধু লোকাল এমবেডিং সার্ভার দিয়ে। ওয়েব সার্চ, ব্রাউজিং, Chrome নিয়ন্ত্রণ, ছবি, মেইল, ক্যালেন্ডার, ফোনে মেসেজ আর কানেক্টর বন্ধ থাকে। চালু থাকা অবস্থায় সাইন ইন, অ্যাকাউন্ট সিঙ্ক, আপডেট চেক আর খবর ও আবহাওয়ার কার্ডও বন্ধ থাকে। কোনো কিছুই ক্লাউডে চলে যায় না: কোনো লোকাল অংশ না থাকলে জার্ভিস জানিয়ে দেয় কী নেই।',
  failed: 'শুধু-লোকাল সেটিং পড়া যায়নি।',
};

export function lot(key: Key): string {
  return withName((language() === 'bn' ? LOCAL_ONLY_BN : LOCAL_ONLY_EN)[key] ?? LOCAL_ONLY_EN[key]);
}
