import { english, fillVars, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of Billing, English and Bangla.
 *
 * The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text comes from
 * here. No price, plan name, number or date is written here: those only ever come from the app.
 */
export const BILL_EN = {
  'bill.button': 'Manage Billing',
  'bill.kicker': 'Billing',
  'bill.title': 'Licence and payment',
  'bill.loading': 'Checking your licence…',
  'bill.notSetUp': 'Billing is not set up on this copy of Jarvis.',
  'bill.notSetUpHint': 'The owner of this copy has not added a way to pay, so there is nothing to buy here.',
  'bill.licTitle': 'Your licence',
  'bill.licBought': 'This account has a licence: {kind}.',
  'bill.licBoughtPlain': 'This account has a licence.',
  'bill.licAccount': 'Account: {email}',
  'bill.licDevices': 'PCs using it: {used} of {max}',
  'bill.licDeviceLimit': 'Your licence is already in use on {max} PCs, so this PC cannot use it. Sign out of Jarvis on one of them to free a place.',
  'bill.licDeviceLimitPlain': 'Your licence is already in use on its full number of PCs, so this PC cannot use it. Sign out of Jarvis on one of them to free a place.',
  'bill.licNeeded': 'This copy of Jarvis needs a licence, and this account does not have one yet.',
  'bill.licFree': 'No licence is needed: this copy of Jarvis runs without one.',
  'bill.licUnknown': 'The licence could not be checked: the app did not answer.',
  'bill.payTitle': 'How to pay',
  'bill.method': 'Payment method',
  'bill.amount': 'Amount',
  'bill.copy': 'Copy',
  'bill.copied': 'Copied',
  'bill.copyOf': 'Copy: {what}',
  'bill.outside': 'You pay outside Jarvis with the details above. Jarvis does not take money and never asks for card details.',
  'bill.proofTitle': 'After you have paid',
  'bill.proofHint': 'Send the payment screenshot. The owner of this copy checks it by hand and then approves the licence.',
  'bill.choose': 'Choose screenshot',
  'bill.change': 'Choose another',
  'bill.chosen': 'Screenshot ready: {name}',
  'bill.proofNotImage': 'That file is not a picture. Choose a JPEG, PNG or WebP screenshot.',
  'bill.proofTooLarge': 'That picture is too large. Choose one under 4 MB.',
  'bill.proofUnreadable': 'That picture could not be read. Choose another.',
  'bill.send': 'Send screenshot',
  'bill.sendReplace': 'Send and replace',
  'bill.sending': 'Sending…',
  'bill.replace': 'Replace the screenshot',
  'bill.signIn': 'Sign in to your Jarvis account first: a payment is recorded on an account.',
  'bill.openAccount': 'Open Account',
  'bill.claimPending': 'Screenshot received. Waiting for the owner to check it.',
  'bill.claimApproved': 'Payment approved.',
  'bill.claimRejected': 'Payment not accepted.',
  'bill.claimRef': 'Reference {ref}',
  'bill.claimMethod': 'Paid with {method}',
  'bill.claimSent': 'Sent {when}',
  'bill.claimReviewed': 'Checked {when}',
  'bill.claimNote': 'Note from the owner: {text}',
  'bill.claimExisting': 'A screenshot is already waiting to be checked, so the new one was not sent. Use "Replace the screenshot" to send it instead.',
  'bill.claimSentNow': 'Screenshot sent.',
  'bill.claimFailed': 'It was not sent. Try again.',
  'bill.claimFailedWhy': 'It was not sent: {reason}',
  'bill.statusFailed': 'Your payment status could not be read. Check your internet connection.',
  'bill.statusFailedWhy': 'Your payment status could not be read: {reason}',
  'bill.sendWhat': 'Sent only when you press Send, to the owner of this copy: the screenshot, the payment method and your account email.',
  'bill.setTitle': 'Subscription',
  'bill.setIntro': 'Your licence, and how to pay for this copy of Jarvis.',
  'bill.navNote': 'Licence and payment',
  // Failure codes of payment-claim-submit (electron/services/billing.js).
  'bill.err.bad_image': 'Please attach your payment screenshot.',
  'bill.err.too_large': 'That image is too large. Please send a screenshot under 4 MB.',
  'bill.err.upload_failed': 'The screenshot could not be uploaded. Please try again.',
  'bill.err.server': 'The payment could not be recorded. Please try again.',
  'bill.err.network': 'The server could not be reached. Check your internet connection and try again.',
} as const;

export type BillKey = keyof typeof BILL_EN;

export const BILL_BN: Record<BillKey, string> = {
  'bill.button': 'বিলিং দেখুন',
  'bill.kicker': 'বিলিং',
  'bill.title': 'লাইসেন্স ও পেমেন্ট',
  'bill.loading': 'আপনার লাইসেন্স দেখা হচ্ছে…',
  'bill.notSetUp': 'Jarvis-এর এই কপিতে বিলিং চালু করা হয়নি।',
  'bill.notSetUpHint': 'এই কপির মালিক পেমেন্টের কোনো উপায় যোগ করেননি, তাই এখানে কেনার কিছু নেই।',
  'bill.licTitle': 'আপনার লাইসেন্স',
  'bill.licBought': 'এই অ্যাকাউন্টে একটি লাইসেন্স আছে: {kind}।',
  'bill.licBoughtPlain': 'এই অ্যাকাউন্টে একটি লাইসেন্স আছে।',
  'bill.licAccount': 'অ্যাকাউন্ট: {email}',
  'bill.licDevices': 'যে কয়টি পিসিতে চলছে: {max}-এর মধ্যে {used}',
  'bill.licDeviceLimit': 'আপনার লাইসেন্স ইতিমধ্যে {max}টি পিসিতে চলছে, তাই এই পিসিতে ব্যবহার করা যাবে না। জায়গা খালি করতে সেগুলোর একটিতে Jarvis থেকে সাইন আউট করুন।',
  'bill.licDeviceLimitPlain': 'আপনার লাইসেন্স ইতিমধ্যে সব কয়টি পিসিতে চলছে, তাই এই পিসিতে ব্যবহার করা যাবে না। জায়গা খালি করতে সেগুলোর একটিতে Jarvis থেকে সাইন আউট করুন।',
  'bill.licNeeded': 'Jarvis-এর এই কপি চালাতে লাইসেন্স লাগে, আর এই অ্যাকাউন্টে এখনও নেই।',
  'bill.licFree': 'লাইসেন্স লাগবে না: Jarvis-এর এই কপি লাইসেন্স ছাড়াই চলে।',
  'bill.licUnknown': 'লাইসেন্স দেখা যায়নি: অ্যাপ সাড়া দেয়নি।',
  'bill.payTitle': 'যেভাবে টাকা দেবেন',
  'bill.method': 'পেমেন্টের মাধ্যম',
  'bill.amount': 'পরিমাণ',
  'bill.copy': 'কপি',
  'bill.copied': 'কপি হয়েছে',
  'bill.copyOf': 'কপি: {what}',
  'bill.outside': 'ওপরের তথ্য দিয়ে আপনি Jarvis-এর বাইরে টাকা পাঠাবেন। Jarvis টাকা নেয় না এবং কখনও কার্ডের তথ্য চায় না।',
  'bill.proofTitle': 'টাকা পাঠানোর পরে',
  'bill.proofHint': 'পেমেন্টের স্ক্রিনশট পাঠান। এই কপির মালিক নিজে দেখে তারপর লাইসেন্স অনুমোদন করেন।',
  'bill.choose': 'স্ক্রিনশট বাছুন',
  'bill.change': 'অন্যটি বাছুন',
  'bill.chosen': 'স্ক্রিনশট তৈরি: {name}',
  'bill.proofNotImage': 'এটি ছবি নয়। JPEG, PNG বা WebP স্ক্রিনশট বাছুন।',
  'bill.proofTooLarge': 'ছবিটি খুব বড়। ৪ MB-এর কম একটি বাছুন।',
  'bill.proofUnreadable': 'ছবিটি পড়া যায়নি। অন্য একটি বাছুন।',
  'bill.send': 'স্ক্রিনশট পাঠান',
  'bill.sendReplace': 'পাঠান ও আগেরটি বদলান',
  'bill.sending': 'পাঠানো হচ্ছে…',
  'bill.replace': 'স্ক্রিনশট বদলান',
  'bill.signIn': 'আগে আপনার Jarvis অ্যাকাউন্টে সাইন ইন করুন: পেমেন্ট একটি অ্যাকাউন্টের নামে লেখা হয়।',
  'bill.openAccount': 'অ্যাকাউন্ট খুলুন',
  'bill.claimPending': 'স্ক্রিনশট পাওয়া গেছে। মালিকের দেখার অপেক্ষায়।',
  'bill.claimApproved': 'পেমেন্ট অনুমোদিত।',
  'bill.claimRejected': 'পেমেন্ট গ্রহণ করা হয়নি।',
  'bill.claimRef': 'রেফারেন্স {ref}',
  'bill.claimMethod': '{method} দিয়ে দেওয়া',
  'bill.claimSent': 'পাঠানো হয়েছে {when}',
  'bill.claimReviewed': 'দেখা হয়েছে {when}',
  'bill.claimNote': 'মালিকের নোট: {text}',
  'bill.claimExisting': 'একটি স্ক্রিনশট আগে থেকেই দেখার অপেক্ষায় আছে, তাই নতুনটি পাঠানো হয়নি। নতুনটি পাঠাতে "স্ক্রিনশট বদলান" ব্যবহার করুন।',
  'bill.claimSentNow': 'স্ক্রিনশট পাঠানো হয়েছে।',
  'bill.claimFailed': 'পাঠানো যায়নি। আবার চেষ্টা করুন।',
  'bill.claimFailedWhy': 'পাঠানো যায়নি: {reason}',
  'bill.statusFailed': 'আপনার পেমেন্টের অবস্থা পড়া যায়নি। ইন্টারনেট সংযোগ দেখুন।',
  'bill.statusFailedWhy': 'আপনার পেমেন্টের অবস্থা পড়া যায়নি: {reason}',
  'bill.sendWhat': 'শুধু পাঠান চাপলে এই কপির মালিকের কাছে যায়: স্ক্রিনশট, পেমেন্টের মাধ্যম আর আপনার অ্যাকাউন্টের ইমেইল।',
  'bill.setTitle': 'সাবস্ক্রিপশন',
  'bill.setIntro': 'আপনার লাইসেন্স, আর Jarvis-এর এই কপির জন্য টাকা দেওয়ার উপায়।',
  'bill.navNote': 'লাইসেন্স ও পেমেন্ট',
  'bill.err.bad_image': 'আগে আপনার পেমেন্টের স্ক্রিনশট যোগ করুন।',
  'bill.err.too_large': 'ছবিটি খুব বড়। ৪ MB-এর ছোট একটি স্ক্রিনশট পাঠান।',
  'bill.err.upload_failed': 'স্ক্রিনশটটি আপলোড করা যায়নি। আবার চেষ্টা করুন।',
  'bill.err.server': 'পেমেন্টটি নথিভুক্ত করা যায়নি। আবার চেষ্টা করুন।',
  'bill.err.network': 'সার্ভারে পৌঁছানো যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।',
};

/** Why a claim was not sent: main's code in the user's language; main's own sentence only for a code not known here. */
export function claimProblem(failed: { code?: string; reason: string }): string {
  const key = `bill.err.${failed.code || ''}`;
  if (key in BILL_EN) return bt('bill.claimFailedWhy', { reason: bt(key as BillKey) });
  return failed.reason ? bt('bill.claimFailedWhy', { reason: failed.reason }) : bt('bill.claimFailed');
}

export function bt(key: BillKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? BILL_BN : BILL_EN)[key] ?? BILL_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}
