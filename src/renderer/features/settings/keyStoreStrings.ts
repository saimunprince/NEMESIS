import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Words for what the key store says about itself (remediation S01 and S02): the AI keys page's
 * notice about files written without a keyring (`keys:store-status`), and the account card's note
 * when a sign-in could not be saved (`sessionSaved: false`). English and Bangla, like the
 * local-only group's (localOnlyStrings.ts).
 */
export const KEY_STORE_EN = {
  weakTitle: 'Saved without a keyring',
  weak: 'These saved items hold keys or sign-ins but were written without a keyring (with Chromium’s fixed built-in password), so anyone who copies the files can read them: {files}.',
  weakFix:
    'To fix it: install and start a keyring (GNOME Keyring or KWallet), restart Jarvis, then save these keys again (and sign in again if your account is listed). Each file is encrypted with the keyring at its next save.',
  sessionOnly: 'Kept only until Jarvis closes, because this PC has no keyring to save them: {files}.',
  sessionNotSaved:
    'Signed in for now, but the sign-in could not be saved on this PC: after Jarvis restarts you will need to sign in again. Sign out and sign in again to try once more.',
  sessionNotSavedKeyring:
    'Signed in for now, but this PC has no protected key store (keyring), so the sign-in is not saved: after Jarvis restarts you will need to sign in again. Set up GNOME Keyring or KWallet, restart Jarvis and sign in again to stay signed in.',
  'file.secret_key.json': 'Gemini key',
  'file.openrouter_key.json': 'OpenRouter key',
  'file.voice_beta.json': 'voice and AI provider keys',
  'file.account.json': 'account sign-in',
  'file.face_lock.json': 'Face Lock',
  'file.identity_keys.json': 'People keys',
  'file.trusted-devices.json': 'linked phones',
  'file.chrome-control-secret.json': 'Chrome pairing code',
  'file.connectors-secrets.json': 'connector tokens',
  'file.home-assistant.json': 'smart home token',
  'file.mail-google.json': 'Google mail sign-in',
  'file.mail-microsoft.json': 'Microsoft mail sign-in',
  'file.mail-ics.json': 'calendar links',
} as const;

export type KeyStoreKey = keyof typeof KEY_STORE_EN;

export const KEY_STORE_BN: Record<KeyStoreKey, string> = {
  weakTitle: 'কিরিং ছাড়া সংরক্ষিত',
  weak: 'এই সংরক্ষিত জিনিসগুলোতে কি বা সাইন-ইন আছে, কিন্তু এগুলো কিরিং ছাড়া (Chromium-এর নির্দিষ্ট বিল্ট-ইন পাসওয়ার্ড দিয়ে) লেখা হয়েছে, তাই ফাইলগুলো কেউ কপি করলে পড়তে পারবে: {files}।',
  weakFix:
    'ঠিক করতে: একটি কিরিং (GNOME Keyring বা KWallet) ইনস্টল করে চালু করুন, Jarvis আবার খুলুন, তারপর এই কি-গুলো আবার সেভ করুন (আর তালিকায় আপনার অ্যাকাউন্ট থাকলে আবার সাইন ইন করুন)। পরের সেভে প্রতিটি ফাইল কিরিং দিয়ে আবার এনক্রিপ্ট হবে।',
  sessionOnly: 'শুধু Jarvis বন্ধ হওয়া পর্যন্ত রাখা আছে, কারণ এই পিসিতে সেভ করার মতো কোনো কিরিং নেই: {files}।',
  sessionNotSaved:
    'এখনকার জন্য সাইন ইন হয়েছে, কিন্তু সাইন-ইন এই পিসিতে সেভ করা যায়নি: Jarvis আবার চালু হলে আবার সাইন ইন করতে হবে। আরেকবার চেষ্টা করতে সাইন আউট করে আবার সাইন ইন করুন।',
  sessionNotSavedKeyring:
    'এখনকার জন্য সাইন ইন হয়েছে, কিন্তু এই পিসিতে সুরক্ষিত কি স্টোর (কিরিং) নেই, তাই সাইন-ইন সেভ হয়নি: Jarvis আবার চালু হলে আবার সাইন ইন করতে হবে। সাইন ইন ধরে রাখতে GNOME Keyring বা KWallet চালু করুন, Jarvis আবার খুলুন আর আবার সাইন ইন করুন।',
  'file.secret_key.json': 'Gemini কি',
  'file.openrouter_key.json': 'OpenRouter কি',
  'file.voice_beta.json': 'ভয়েস ও AI প্রোভাইডারের কি',
  'file.account.json': 'অ্যাকাউন্ট সাইন-ইন',
  'file.face_lock.json': 'Face Lock',
  'file.identity_keys.json': 'People-এর কি',
  'file.trusted-devices.json': 'যুক্ত ফোন',
  'file.chrome-control-secret.json': 'Chrome জোড়া লাগানোর কোড',
  'file.connectors-secrets.json': 'কানেক্টরের টোকেন',
  'file.home-assistant.json': 'স্মার্ট হোমের টোকেন',
  'file.mail-google.json': 'Google মেইল সাইন-ইন',
  'file.mail-microsoft.json': 'Microsoft মেইল সাইন-ইন',
  'file.mail-ics.json': 'ক্যালেন্ডার লিংক',
};

export function kst(key: KeyStoreKey, vars?: Record<string, string | number>): string {
  const text = withName((language() === 'bn' ? KEY_STORE_BN : KEY_STORE_EN)[key] ?? KEY_STORE_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** A key file's name as the page says it: the item it holds, or the file name when it is not a known one. */
export function fileLabel(name: string): string {
  const key = `file.${name}`;
  return key in KEY_STORE_EN ? kst(key as KeyStoreKey) : name;
}
