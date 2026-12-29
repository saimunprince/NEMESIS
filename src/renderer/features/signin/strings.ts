import { english, fillVars, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of the sign-in screen, English and Bangla. The app's own tables (i18n/*.ts) win as soon
 * as they carry a key; until then the text comes from here (scratchpad fb-login-i18n.tsv has the
 * same rows). Error messages from the account server are shown as the server's service words them.
 */
export const SIGNIN_EN = {
  'signin.kicker': 'Jarvis account',
  'signin.title': 'Sign in to Jarvis',
  'signin.text': 'Your account keeps your notes and to-dos in sync and lets your phone reach this PC.',
  'signin.google': 'Continue with Google',
  'signin.googleWaiting': 'Finish signing in in your browser. Jarvis waits here for up to 5 minutes.',
  'signin.or': 'or with email',
  'signin.email': 'Email',
  'signin.password': 'Password',
  'signin.showPassword': 'Show password',
  'signin.submit': 'Sign in',
  'signin.create': 'Create account',
  'signin.busy': 'Signing in…',
  'signin.creating': 'Creating your account…',
  'signin.opening': 'Signed in. Opening Jarvis…',
  'signin.enterEmail': 'Enter your email address.',
  'signin.shortPassword': 'The password needs at least 6 characters.',
  'signin.failed': 'Sign-in did not work. Try again.',
  'signin.confirm': 'Almost there: open the confirmation link we emailed you, then sign in.',
  'signin.privacy': 'Your password goes only to the Jarvis account server, over a secure connection, and is never saved on this PC.',
  'signin.loading': 'Checking your account…',
  'signin.language': 'Language',
  'signin.localTitle': 'Accounts are not set up',
  'signin.localText': 'This copy of Jarvis has no account server, so you cannot sign in. Everything stays on this PC: notes and to-dos do not sync and the phone cannot reach it.',
  'signin.localContinue': 'Continue on this PC only',
  'signin.unavailableTitle': 'Your account could not be checked',
  'signin.unavailableText': 'The app opens only for a signed-in account, and the account check did not answer. Nothing has been opened. Try again in a moment; if it keeps happening, restart the app.',
  'signin.retry': 'Try again',
  // The account service's failure codes (electron/services/cloud-account.js), said in the user's language.
  'signin.err.invalid_credentials': 'Wrong email or password.',
  'signin.err.email_not_confirmed': 'Open the confirmation link we emailed you, then sign in.',
  'signin.err.user_already_exists': 'An account with this email already exists. Sign in instead.',
  'signin.err.weak_password': 'Choose a longer password (at least 6 characters).',
  'signin.err.over_email_send_rate_limit': 'Too many emails were sent just now. Try again in a few minutes.',
  'signin.err.email_address_invalid': 'That email address does not look right.',
  'signin.err.signup_disabled': 'New accounts are switched off right now.',
  'signin.err.network': 'Could not reach the account server. Check the internet connection.',
  'signin.err.timeout': 'The account server did not answer in time. Try again.',
  'signin.err.not_configured': 'Accounts are not set up in this copy of the app.',
  'signin.err.bad_email': 'Enter your email address.',
  'signin.err.short_password': 'The password needs at least 6 characters.',
  'signin.err.incomplete_answer': 'The account server sent an incomplete answer. Try again.',
  'signin.err.confirm_email': 'Almost there: open the confirmation link we emailed you, then sign in.',
  'signin.err.google_off': 'Google sign-in is not switched on for this server yet. Use email for now.',
  'signin.err.google_timeout': 'The sign-in window was left open too long. Try again.',
  'signin.err.google_page_failed': 'The sign-in page could not be started on this PC. Try again, or use email.',
  'signin.err.browser_failed': 'The browser could not be opened. Use email instead.',
  'signin.err.google_no_code': 'Google did not finish the sign-in. Try again.',
  'signin.err.google_unfinished': 'The sign-in could not be finished. Try again.',
  'signin.err.cancelled': 'Google sign-in cancelled.',
  'signin.googleCancel': 'Cancel',
  'signin.languageNotSaved': 'The language could not be saved. Try again.',
  'signin.googleCancelled': 'Google sign-in cancelled.',
} as const;

export type SigninKey = keyof typeof SIGNIN_EN;

export const SIGNIN_BN: Record<SigninKey, string> = {
  'signin.kicker': 'জার্ভিস অ্যাকাউন্ট',
  'signin.title': 'জার্ভিসে সাইন ইন করুন',
  'signin.text': 'আপনার অ্যাকাউন্ট নোট ও করণীয় তালিকা মিলিয়ে রাখে, আর আপনার ফোনকে এই পিসিতে পৌঁছাতে দেয়।',
  'signin.google': 'Google দিয়ে চালিয়ে যান',
  'signin.googleWaiting': 'ব্রাউজারে সাইন ইন শেষ করুন। জার্ভিস এখানে ৫ মিনিট পর্যন্ত অপেক্ষা করবে।',
  'signin.or': 'অথবা ইমেইল দিয়ে',
  'signin.email': 'ইমেইল',
  'signin.password': 'পাসওয়ার্ড',
  'signin.showPassword': 'পাসওয়ার্ড দেখান',
  'signin.submit': 'সাইন ইন',
  'signin.create': 'অ্যাকাউন্ট খুলুন',
  'signin.busy': 'সাইন ইন হচ্ছে…',
  'signin.creating': 'অ্যাকাউন্ট খোলা হচ্ছে…',
  'signin.opening': 'সাইন ইন হয়েছে। জার্ভিস খুলছে…',
  'signin.enterEmail': 'আপনার ইমেইল ঠিকানা লিখুন।',
  'signin.shortPassword': 'পাসওয়ার্ডে অন্তত ৬টি অক্ষর লাগবে।',
  'signin.failed': 'সাইন ইন হয়নি। আবার চেষ্টা করুন।',
  'signin.confirm': 'প্রায় হয়ে গেছে: আমাদের পাঠানো ইমেইলের নিশ্চিতকরণ লিংক খুলুন, তারপর সাইন ইন করুন।',
  'signin.privacy': 'আপনার পাসওয়ার্ড নিরাপদ সংযোগে শুধু জার্ভিস অ্যাকাউন্ট সার্ভারে যায়, এই পিসিতে কখনো রাখা হয় না।',
  'signin.loading': 'অ্যাকাউন্ট দেখা হচ্ছে…',
  'signin.language': 'ভাষা',
  'signin.localTitle': 'অ্যাকাউন্ট চালু করা নেই',
  'signin.localText': 'জার্ভিসের এই কপিতে কোনো অ্যাকাউন্ট সার্ভার নেই, তাই সাইন ইন করা যাবে না। সবকিছু এই পিসিতেই থাকবে: নোট ও করণীয় মিলবে না, ফোনও এই পিসিতে পৌঁছাতে পারবে না।',
  'signin.localContinue': 'শুধু এই পিসিতে চালিয়ে যান',
  'signin.unavailableTitle': 'আপনার অ্যাকাউন্ট যাচাই করা গেল না',
  'signin.unavailableText': 'অ্যাপটি শুধু সাইন ইন করা অ্যাকাউন্টের জন্য খোলে, আর অ্যাকাউন্ট যাচাই থেকে কোনো উত্তর আসেনি। কিছুই খোলা হয়নি। একটু পরে আবার চেষ্টা করুন; বারবার এমন হলে অ্যাপটি আবার চালু করুন।',
  'signin.retry': 'আবার চেষ্টা করুন',
  'signin.err.invalid_credentials': 'ইমেইল বা পাসওয়ার্ড ভুল।',
  'signin.err.email_not_confirmed': 'আমাদের পাঠানো ইমেইলের নিশ্চিতকরণ লিংক খুলুন, তারপর সাইন ইন করুন।',
  'signin.err.user_already_exists': 'এই ইমেইলে আগে থেকেই একটি অ্যাকাউন্ট আছে। সাইন ইন করুন।',
  'signin.err.weak_password': 'আরও লম্বা পাসওয়ার্ড দিন (অন্তত ৬টি অক্ষর)।',
  'signin.err.over_email_send_rate_limit': 'এইমাত্র অনেকগুলো ইমেইল পাঠানো হয়েছে। কয়েক মিনিট পরে আবার চেষ্টা করুন।',
  'signin.err.email_address_invalid': 'ইমেইল ঠিকানাটি ঠিক মনে হচ্ছে না।',
  'signin.err.signup_disabled': 'এই মুহূর্তে নতুন অ্যাকাউন্ট খোলা বন্ধ আছে।',
  'signin.err.network': 'অ্যাকাউন্ট সার্ভারে পৌঁছানো গেল না। ইন্টারনেট সংযোগ দেখুন।',
  'signin.err.timeout': 'অ্যাকাউন্ট সার্ভার সময়মতো উত্তর দেয়নি। আবার চেষ্টা করুন।',
  'signin.err.not_configured': 'অ্যাপের এই কপিতে অ্যাকাউন্ট চালু করা নেই।',
  'signin.err.bad_email': 'আপনার ইমেইল ঠিকানা লিখুন।',
  'signin.err.short_password': 'পাসওয়ার্ডে অন্তত ৬টি অক্ষর লাগবে।',
  'signin.err.incomplete_answer': 'অ্যাকাউন্ট সার্ভার অসম্পূর্ণ উত্তর পাঠিয়েছে। আবার চেষ্টা করুন।',
  'signin.err.confirm_email': 'প্রায় হয়ে গেছে: আমাদের পাঠানো ইমেইলের নিশ্চিতকরণ লিংক খুলুন, তারপর সাইন ইন করুন।',
  'signin.err.google_off': 'এই সার্ভারে Google দিয়ে সাইন ইন এখনো চালু হয়নি। আপাতত ইমেইল ব্যবহার করুন।',
  'signin.err.google_timeout': 'সাইন ইনের জানালাটি অনেকক্ষণ খোলা ছিল। আবার চেষ্টা করুন।',
  'signin.err.google_page_failed': 'এই পিসিতে সাইন ইনের পাতাটি চালু করা গেল না। আবার চেষ্টা করুন, অথবা ইমেইল ব্যবহার করুন।',
  'signin.err.browser_failed': 'ব্রাউজার খোলা গেল না। ইমেইল ব্যবহার করুন।',
  'signin.err.google_no_code': 'Google সাইন ইন শেষ করেনি। আবার চেষ্টা করুন।',
  'signin.err.google_unfinished': 'সাইন ইন শেষ করা গেল না। আবার চেষ্টা করুন।',
  'signin.err.cancelled': 'Google সাইন ইন বাতিল করা হয়েছে।',
  'signin.googleCancel': 'বাতিল',
  'signin.languageNotSaved': 'ভাষাটি সেভ করা যায়নি। আবার চেষ্টা করুন।',
  'signin.googleCancelled': 'Google সাইন ইন বাতিল করা হয়েছে।',
};

export function signinText(key: SigninKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? SIGNIN_BN : SIGNIN_EN)[key] ?? SIGNIN_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** Same lookup, shorter name for the screen. */
export const sx = signinText;
