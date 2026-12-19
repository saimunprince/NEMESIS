import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of Mail & calendar (Settings section, privacy flag, daily brief part), English and
 * Bangla. The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text
 * comes from here (scratchpad fb-mail-i18n.tsv has the same rows).
 */
export const MAIL_EN = {
  'mail.nav': 'Mail & calendar',
  'mail.navNote': 'Gmail, Outlook, your calendar',
  'mail.title': 'Mail & calendar',
  'mail.intro':
    'Connect your own Google or Microsoft account, and Jarvis can read your calendar and mail when you ask, save drafts in your mailbox, and send an email or add an event only after you press Approve, every time. What Jarvis reads is passed to the AI brain you chose, so it can answer you. Nothing is read until you connect.',
  'mail.insecure': 'Secure storage is not available on this PC, so a sign-in cannot be saved here.',
  'mail.locked': 'Unlock Jarvis to change these settings.',
  'mail.google': 'Google (Gmail and Google Calendar)',
  'mail.microsoft': 'Microsoft (Outlook and Microsoft 365)',
  'mail.status': 'Status',
  'mail.notConnected': 'Not connected',
  'mail.connectedAs': 'Connected as {address}',
  'mail.connected': 'Connected',
  'mail.waiting': 'Waiting for you to sign in in the browser…',
  'mail.error': 'Error: {text}',
  'mail.clientId': 'Client ID',
  'mail.clientSecret': 'Client secret',
  'mail.secretSaved': 'Saved (type a new one to replace it)',
  'mail.save': 'Save',
  'mail.connect': 'Connect',
  'mail.disconnect': 'Disconnect',
  'mail.cancel': 'Cancel sign-in',
  'mail.saved': 'Saved.',
  'mail.connectedNote': 'Connected.',
  'mail.disconnectedNote': 'Disconnected. The sign-in was deleted from this PC.',
  'mail.revokedNote': 'Disconnected. The sign-in was deleted from this PC, and Google cancelled Jarvis’s access.',
  'mail.revokeFailedNote':
    'Disconnected and deleted from this PC, but Google could not be reached to cancel the access. You can remove it at myaccount.google.com → Security → Third-party connections.',
  'mail.disconnectHintGoogle': 'Disconnect deletes the sign-in from this PC and asks Google to cancel Jarvis’s access.',
  'mail.disconnectHintMs':
    'Disconnect deletes the sign-in from this PC only; it does not cancel the access at Microsoft. To do that too, remove the app at account.microsoft.com → Privacy → Apps and services.',
  'mail.how': 'How to make your client (one time)',
  'mail.google.step1': 'Open console.cloud.google.com, create a project (or pick one), and turn on the Gmail API and the Google Calendar API.',
  'mail.google.step2': 'Set up the OAuth consent screen as External, and add your own Google address as a test user.',
  'mail.google.step3': 'Under Credentials, create an OAuth client ID of type "Desktop app".',
  'mail.google.step4': 'Copy its client ID and client secret here, press Save, then Connect.',
  'mail.google.redirect': 'Nothing else to register: a Desktop app client accepts Jarvis’s sign-in page on this PC (http://127.0.0.1) by itself.',
  'mail.ms.step1': 'Open portal.azure.com → Microsoft Entra ID → App registrations → New registration.',
  'mail.ms.step2': 'Supported account types: pick the one that includes personal Microsoft accounts if you use Outlook.com.',
  'mail.ms.step3': 'Redirect URI: platform "Public client/native (mobile & desktop)", with the address below.',
  'mail.ms.step4': 'Copy the Application (client) ID here, press Save, then Connect. No secret is needed.',
  'mail.ms.redirect': 'Redirect URI to register:',
  'mail.scopes': 'Permissions asked for: {list}.',
  'mail.scopes.google': 'read your mail, write drafts and send mail (sending only after you approve), see and add calendar events',
  'mail.scopes.microsoft': 'your name and address, read your mail and write drafts, send mail (only after you approve), see and add calendar events',
  'mail.flagMail': 'Reading mail',
  'mail.flagCalendar': 'Reading calendar',
  'mail.flagHint': 'Jarvis is reading your mailbox or calendar at Google or Microsoft right now, because you asked (or for the daily brief).',
  'mail.err.locked': 'Unlock Jarvis first.',
  'mail.err.no_client': 'Enter the client ID and press Save first.',
  'mail.err.no_secret': 'Enter the client secret and press Save first.',
  'mail.err.client_id_invalid': 'That client ID does not look right. Copy it again from the console.',
  'mail.err.secret_invalid': 'That client secret does not look right. Copy it again from the console.',
  'mail.err.busy': 'A sign-in is already waiting in the browser.',
  'mail.err.secure_storage_unavailable': 'Secure storage is not available on this PC, so nothing was saved.',
  'mail.err.key_file_unreadable': 'The saved sign-in file could not be read, so it was left as it is.',
  'mail.err.secure_storage_unprotected': 'Not saved: this PC has no keyring, so Jarvis does not write sign-ins to disk. Set up GNOME Keyring or KWallet, restart Jarvis and try again.',
  'mail.err.write_failed': 'It could not be written to disk, so nothing was saved. The earlier settings stay.',
  'mail.err.not_allowed': 'Mail & calendar is not available in this version of the app.',
  'mail.err.cancelled': 'Sign-in cancelled.',
  'mail.err.failed': 'It did not work. Try again.',
  'dbrief.calendar': 'Today’s calendar',
  'dbrief.noEvents': 'Nothing on the calendar today.',
  'dbrief.allDay': 'all day',
} as const;

export type MailKey = keyof typeof MAIL_EN;

export const MAIL_BN: Record<MailKey, string> = {
  'mail.nav': 'মেইল ও ক্যালেন্ডার',
  'mail.navNote': 'জিমেইল, আউটলুক, আপনার ক্যালেন্ডার',
  'mail.title': 'মেইল ও ক্যালেন্ডার',
  'mail.intro':
    'আপনার নিজের গুগল বা মাইক্রোসফট অ্যাকাউন্ট যুক্ত করুন: আপনি বললে জার্ভিস আপনার ক্যালেন্ডার ও মেইল পড়তে পারবে, আপনার মেইলবক্সে খসড়া রাখতে পারবে, আর প্রতিবার আপনি অনুমোদন চাপলে তবেই ইমেইল পাঠাবে বা ইভেন্ট যোগ করবে। জার্ভিস যা পড়ে তা আপনার বেছে নেওয়া এআই ব্রেইনের কাছে যায়, যাতে সে উত্তর দিতে পারে। যুক্ত না করা পর্যন্ত কিছুই পড়া হয় না।',
  'mail.insecure': 'এই পিসিতে নিরাপদ সংরক্ষণ নেই, তাই এখানে সাইন-ইন রাখা যাবে না।',
  'mail.locked': 'এই সেটিংস বদলাতে জার্ভিস আনলক করুন।',
  'mail.google': 'গুগল (জিমেইল ও গুগল ক্যালেন্ডার)',
  'mail.microsoft': 'মাইক্রোসফট (আউটলুক ও মাইক্রোসফট ৩৬৫)',
  'mail.status': 'অবস্থা',
  'mail.notConnected': 'যুক্ত নয়',
  'mail.connectedAs': '{address} হিসেবে যুক্ত',
  'mail.connected': 'যুক্ত',
  'mail.waiting': 'ব্রাউজারে আপনার সাইন-ইনের অপেক্ষায়…',
  'mail.error': 'সমস্যা: {text}',
  'mail.clientId': 'ক্লায়েন্ট আইডি',
  'mail.clientSecret': 'ক্লায়েন্ট সিক্রেট',
  'mail.secretSaved': 'রাখা আছে (বদলাতে নতুনটি লিখুন)',
  'mail.save': 'সংরক্ষণ',
  'mail.connect': 'যুক্ত করুন',
  'mail.disconnect': 'বিচ্ছিন্ন করুন',
  'mail.cancel': 'সাইন-ইন বাতিল',
  'mail.saved': 'সংরক্ষিত হয়েছে।',
  'mail.connectedNote': 'যুক্ত হয়েছে।',
  'mail.disconnectedNote': 'বিচ্ছিন্ন হয়েছে। সাইন-ইন এই পিসি থেকে মুছে ফেলা হয়েছে।',
  'mail.revokedNote': 'বিচ্ছিন্ন হয়েছে। সাইন-ইন এই পিসি থেকে মুছে ফেলা হয়েছে, আর গুগল জার্ভিসের অনুমতি বাতিল করেছে।',
  'mail.revokeFailedNote':
    'বিচ্ছিন্ন হয়েছে ও এই পিসি থেকে মুছে ফেলা হয়েছে, কিন্তু অনুমতি বাতিল করতে গুগলের সাথে যোগাযোগ করা যায়নি। myaccount.google.com → Security → Third-party connections থেকে আপনি এটি সরাতে পারেন।',
  'mail.disconnectHintGoogle': 'বিচ্ছিন্ন করলে সাইন-ইন এই পিসি থেকে মুছে যায় এবং গুগলকে জার্ভিসের অনুমতি বাতিল করতে বলা হয়।',
  'mail.disconnectHintMs':
    'বিচ্ছিন্ন করলে সাইন-ইন শুধু এই পিসি থেকে মুছে যায়; মাইক্রোসফটে অনুমতি বাতিল হয় না। সেটাও করতে account.microsoft.com → Privacy → Apps and services থেকে অ্যাপটি সরিয়ে দিন।',
  'mail.how': 'আপনার ক্লায়েন্ট যেভাবে বানাবেন (একবারই)',
  'mail.google.step1': 'console.cloud.google.com খুলুন, একটি প্রজেক্ট বানান (বা বেছে নিন), আর Gmail API ও Google Calendar API চালু করুন।',
  'mail.google.step2': 'OAuth consent screen-কে External হিসেবে সেট করুন, আর আপনার নিজের গুগল ঠিকানাটি test user হিসেবে যোগ করুন।',
  'mail.google.step3': 'Credentials-এ গিয়ে "Desktop app" ধরনের একটি OAuth client ID বানান।',
  'mail.google.step4': 'এর client ID ও client secret এখানে কপি করুন, সংরক্ষণ চাপুন, তারপর যুক্ত করুন চাপুন।',
  'mail.google.redirect': 'আর কিছু নিবন্ধন করতে হবে না: Desktop app ক্লায়েন্ট এই পিসিতে জার্ভিসের সাইন-ইন পেজ (http://127.0.0.1) নিজেই গ্রহণ করে।',
  'mail.ms.step1': 'portal.azure.com খুলুন → Microsoft Entra ID → App registrations → New registration।',
  'mail.ms.step2': 'Supported account types: আউটলুক.কম ব্যবহার করলে যেটিতে ব্যক্তিগত মাইক্রোসফট অ্যাকাউন্টও আছে সেটি বেছে নিন।',
  'mail.ms.step3': 'Redirect URI: প্ল্যাটফর্ম "Public client/native (mobile & desktop)", নিচের ঠিকানা দিয়ে।',
  'mail.ms.step4': 'Application (client) ID এখানে কপি করুন, সংরক্ষণ চাপুন, তারপর যুক্ত করুন চাপুন। কোনো সিক্রেট লাগে না।',
  'mail.ms.redirect': 'যে Redirect URI নিবন্ধন করবেন:',
  'mail.scopes': 'যে অনুমতি চাওয়া হয়: {list}।',
  'mail.scopes.google': 'আপনার মেইল পড়া, খসড়া লেখা ও মেইল পাঠানো (পাঠানো শুধু আপনার অনুমোদনের পরে), ক্যালেন্ডারের ইভেন্ট দেখা ও যোগ করা',
  'mail.scopes.microsoft': 'আপনার নাম ও ঠিকানা, মেইল পড়া ও খসড়া লেখা, মেইল পাঠানো (শুধু আপনার অনুমোদনের পরে), ক্যালেন্ডারের ইভেন্ট দেখা ও যোগ করা',
  'mail.flagMail': 'মেইল পড়ছে',
  'mail.flagCalendar': 'ক্যালেন্ডার পড়ছে',
  'mail.flagHint': 'আপনি বলেছেন বলে (বা দৈনিক সারসংক্ষেপের জন্য) জার্ভিস এখন গুগল বা মাইক্রোসফটে আপনার মেইলবক্স বা ক্যালেন্ডার পড়ছে।',
  'mail.err.locked': 'আগে জার্ভিস আনলক করুন।',
  'mail.err.no_client': 'আগে ক্লায়েন্ট আইডি লিখে সংরক্ষণ চাপুন।',
  'mail.err.no_secret': 'আগে ক্লায়েন্ট সিক্রেট লিখে সংরক্ষণ চাপুন।',
  'mail.err.client_id_invalid': 'ক্লায়েন্ট আইডিটি ঠিক মনে হচ্ছে না। কনসোল থেকে আবার কপি করুন।',
  'mail.err.secret_invalid': 'ক্লায়েন্ট সিক্রেটটি ঠিক মনে হচ্ছে না। কনসোল থেকে আবার কপি করুন।',
  'mail.err.busy': 'ব্রাউজারে একটি সাইন-ইন আগেই অপেক্ষা করছে।',
  'mail.err.secure_storage_unavailable': 'এই পিসিতে নিরাপদ সংরক্ষণ নেই, তাই কিছুই সংরক্ষণ হয়নি।',
  'mail.err.key_file_unreadable': 'সংরক্ষিত সাইন-ইন ফাইলটি পড়া যায়নি, তাই সেটি যেমন ছিল তেমনই রাখা হয়েছে।',
  'mail.err.secure_storage_unprotected': 'সংরক্ষণ হয়নি: এই পিসিতে কোনো keyring নেই, তাই জার্ভিস সাইন-ইন ডিস্কে লেখে না। GNOME Keyring বা KWallet চালু করুন, জার্ভিস আবার খুলুন, তারপর আবার চেষ্টা করুন।',
  'mail.err.write_failed': 'ডিস্কে লেখা যায়নি, তাই কিছুই সংরক্ষণ হয়নি। আগের সেটিংসই থাকছে।',
  'mail.err.not_allowed': 'অ্যাপের এই সংস্করণে মেইল ও ক্যালেন্ডার নেই।',
  'mail.err.cancelled': 'সাইন-ইন বাতিল হয়েছে।',
  'mail.err.failed': 'কাজ হয়নি। আবার চেষ্টা করুন।',
  'dbrief.calendar': 'আজকের ক্যালেন্ডার',
  'dbrief.noEvents': 'আজ ক্যালেন্ডারে কিছু নেই।',
  'dbrief.allDay': 'সারাদিন',
};

export function mailText(key: MailKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? MAIL_BN : MAIL_EN)[key] ?? MAIL_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Same lookup, shorter name. */
export const mx = mailText;

/** The plain text for a failure code from main (falls back to its own message, then "It did not work"). */
export function mailError(res: { code?: string; message?: string } | null | undefined): string {
  const key = `mail.err.${res?.code ?? ''}`;
  if (key in MAIL_EN) return mx(key as MailKey);
  return res?.message || mx('mail.err.failed');
}
