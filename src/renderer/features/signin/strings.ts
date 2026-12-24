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
};

export function signinText(key: SigninKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? SIGNIN_BN : SIGNIN_EN)[key] ?? SIGNIN_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** Same lookup, shorter name for the screen. */
export const sx = signinText;
