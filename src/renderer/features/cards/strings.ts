import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of answer cards (plan R5): the card window and its Settings switch, English and
 * Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text
 * comes from here.
 */
export const CARDS_EN = {
  'cards.settingsTitle': 'Answer cards',
  'cards.settingsOn': 'Show answers as cards on the desktop',
  'cards.settingsHint':
    'When an answer reads better as a table or a chart, Jarvis shows it in a small card beside the floating Jarvis or the mouse. Pin a card to keep it, enlarge it, or copy it as text or CSV. Cards never take the keyboard from the app you are in. Jarvis sends only the data; the card is drawn by the app itself.',
  'cards.settingsFailed': 'The setting could not be saved.',
  'cards.label': 'Answer card: {title}',
  'cards.pin': 'Pin',
  'cards.unpin': 'Unpin',
  'cards.pinFull': 'Three cards are pinned already',
  'cards.enlarge': 'Enlarge',
  'cards.shrink': 'Make smaller',
  'cards.copyText': 'Copy as text',
  'cards.copyCsv': 'Copy as CSV',
  'cards.close': 'Close',
  'cards.copied': 'Copied',
  'cards.copyFailed': 'Could not copy',
  'cards.closedAlready': 'This card is closed.',
  'cards.unreadable': 'This card could not be shown.',
  'cards.loading': 'Opening the card',
  'cards.chart': 'Bar chart',
  'cards.step': 'Step {n}',
  'cards.question': 'Question {n} of {total}',
  'cards.right': 'Right',
  'cards.wrong': 'Not quite. The answer is: {answer}',
  'cards.next': 'Next question',
  'cards.score': 'You got {right} of {total}.',
  'cards.again': 'Try again',
} as const;

export type CardsKey = keyof typeof CARDS_EN;

export const CARDS_BN: Record<CardsKey, string> = {
  'cards.settingsTitle': 'উত্তর কার্ড',
  'cards.settingsOn': 'উত্তর ডেস্কটপে কার্ড হিসেবে দেখান',
  'cards.settingsHint':
    'কোনো উত্তর টেবিল বা চার্টে ভালো বোঝা গেলে Jarvis সেটি ভাসমান Jarvis বা মাউসের পাশে একটি ছোট কার্ডে দেখায়। কার্ড পিন করে রাখুন, বড় করুন, বা টেক্সট বা CSV হিসেবে কপি করুন। কার্ড কখনো আপনার চালু অ্যাপ থেকে কিবোর্ড কেড়ে নেয় না। Jarvis শুধু তথ্য পাঠায়; কার্ডটি অ্যাপ নিজেই আঁকে।',
  'cards.settingsFailed': 'সেটিংটি সংরক্ষণ করা যায়নি।',
  'cards.label': 'উত্তর কার্ড: {title}',
  'cards.pin': 'পিন করুন',
  'cards.unpin': 'পিন সরান',
  'cards.pinFull': 'তিনটি কার্ড আগেই পিন করা আছে',
  'cards.enlarge': 'বড় করুন',
  'cards.shrink': 'ছোট করুন',
  'cards.copyText': 'টেক্সট হিসেবে কপি',
  'cards.copyCsv': 'CSV হিসেবে কপি',
  'cards.close': 'বন্ধ করুন',
  'cards.copied': 'কপি হয়েছে',
  'cards.copyFailed': 'কপি করা যায়নি',
  'cards.closedAlready': 'এই কার্ডটি বন্ধ হয়ে গেছে।',
  'cards.unreadable': 'এই কার্ডটি দেখানো যায়নি।',
  'cards.loading': 'কার্ড খুলছে',
  'cards.chart': 'বার চার্ট',
  'cards.step': 'ধাপ {n}',
  'cards.question': 'প্রশ্ন {n} / {total}',
  'cards.right': 'ঠিক',
  'cards.wrong': 'হয়নি। উত্তর: {answer}',
  'cards.next': 'পরের প্রশ্ন',
  'cards.score': '{total}টির মধ্যে {right}টি ঠিক।',
  'cards.again': 'আবার চেষ্টা করুন',
};

export function cardsText(key: CardsKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? CARDS_BN : CARDS_EN)[key] ?? CARDS_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Same lookup, shorter name. */
export const kx = cardsText;
