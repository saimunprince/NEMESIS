import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the chat's file card (Word / Excel / PowerPoint files Jarvis made), English and
 * Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text
 * comes from here (scratchpad fb-docs-i18n.tsv has the same rows).
 */
export const DOCS_EN = {
  'docs.kind.docx': 'Word document',
  'docs.kind.xlsx': 'Excel workbook',
  'docs.kind.pptx': 'PowerPoint deck',
  'docs.made': 'Made a file',
  'docs.edited': 'Changed a file',
  'docs.copied': 'Saved a new copy',
  'docs.open': 'Open',
  'docs.openHint': 'Open {name} in its program',
  'docs.reveal': 'Show in folder',
  'docs.revealHint': 'Show {name} in Documents\\Jarvis',
  'docs.cardLabel': '{kind}: {name}',
  'docs.gone': 'This file is no longer there (deleted, moved or undone).',
  'docs.err.locked': 'Unlock Jarvis first.',
  'docs.err.missing': 'This file is no longer there (deleted, moved or undone).',
  'docs.err.outside': 'Only files in Documents\\Jarvis can be opened from here.',
  'docs.err.open_failed': 'Windows could not open it. Is Word, Excel or PowerPoint (or another program for this file) installed?',
  'docs.err.not_allowed': 'Opening files is not connected in this version of the app.',
  'docs.err.failed': 'That did not work. Try again.',
} as const;

export type DocsKey = keyof typeof DOCS_EN;

export const DOCS_BN: Record<DocsKey, string> = {
  'docs.kind.docx': 'ওয়ার্ড ডকুমেন্ট',
  'docs.kind.xlsx': 'এক্সেল ওয়ার্কবুক',
  'docs.kind.pptx': 'পাওয়ারপয়েন্ট ডেক',
  'docs.made': 'একটি ফাইল বানানো হয়েছে',
  'docs.edited': 'একটি ফাইল বদলানো হয়েছে',
  'docs.copied': 'নতুন কপি রাখা হয়েছে',
  'docs.open': 'খুলুন',
  'docs.openHint': '{name} তার প্রোগ্রামে খুলুন',
  'docs.reveal': 'ফোল্ডারে দেখান',
  'docs.revealHint': 'Documents\\Jarvis ফোল্ডারে {name} দেখান',
  'docs.cardLabel': '{kind}: {name}',
  'docs.gone': 'এই ফাইলটি আর নেই (মুছে ফেলা, সরানো বা আনডু করা হয়েছে)।',
  'docs.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'docs.err.missing': 'এই ফাইলটি আর নেই (মুছে ফেলা, সরানো বা আনডু করা হয়েছে)।',
  'docs.err.outside': 'এখান থেকে শুধু Documents\\Jarvis ফোল্ডারের ফাইল খোলা যায়।',
  'docs.err.open_failed': 'উইন্ডোজ এটি খুলতে পারেনি। ওয়ার্ড, এক্সেল বা পাওয়ারপয়েন্ট (বা এই ফাইলের অন্য কোনো প্রোগ্রাম) ইনস্টল করা আছে কি?',
  'docs.err.not_allowed': 'অ্যাপের এই সংস্করণে ফাইল খোলার ব্যবস্থা যুক্ত নেই।',
  'docs.err.failed': 'কাজটি হয়নি। আবার চেষ্টা করুন।',
};

export function docsText(key: DocsKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? DOCS_BN : DOCS_EN)[key] ?? DOCS_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** The error line for a failed open / reveal. */
export function docsError(code: string): string {
  const key = `docs.err.${code}` as DocsKey;
  return docsText(key in DOCS_EN ? key : 'docs.err.failed');
}
