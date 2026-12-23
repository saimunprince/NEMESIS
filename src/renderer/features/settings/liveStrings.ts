import { language } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * Settings → Interface → Live mode (freefall audit F16; engine jarvis_voice/live_eye.py, main voice-beta/live.js).
 * Off by default, a consent screen the first time, a cost estimate before it is offered. English and Bangla here,
 * like the attached-files group (attachedStrings.ts). `{low}`, `{high}` and `{gap}` are filled in by `live()`.
 */
export const LIVE_EN = {
  title: 'Live mode (preview)',
  label: 'Live mode: hear you and watch the screen in one stream',
  hint:
    'Off by default. While Live runs, your microphone and a slow video of your screen (one picture every {gap} seconds, private windows blacked out) go to Google\'s Gemini Live with your own Gemini key. It acts only through the usual screen tools: typing and key presses ask you first every time, and it never acts on what the screen says. Turning it on takes effect from the next conversation.',
  cost: 'Estimated cost: about ${low} to ${high} per hour of Live (an estimate from list prices, not a bill; a free key is not charged but has small limits). Google may count the conversation so far again on every turn, so the real cost can be much higher.',
  costUnchecked: 'The list prices behind this estimate have not been checked against Google\'s price page yet.',
  start: 'Start Live',
  stop: 'Stop Live',
  on: 'Live is on: your screen and voice are going to Google. Say "stop", press Stop or use the emergency stop to end it.',
  off: 'Live is off.',
  consentTitle: 'Before Live mode is turned on',
  consentWhat: 'What is sent: everything your microphone hears and a video of all your screens, one picture every {gap} seconds, while Live runs. Windows marked private (private browsing, password managers) are blacked out when they can be found; a window whose details cannot be read is not blacked out, and a picture that cannot be taken at all is not sent.',
  consentWho: 'To whom: Google (Gemini Live API), with your own Gemini key. Google\'s terms for that key apply.',
  consentCost: 'Cost: about ${low} to ${high} per hour, an estimate from list prices. Google may count the conversation so far again on every turn, so the real cost can be much higher.',
  consentRules: 'What it may do: it talks freely, but it acts only through the usual screen tools and their checks. Typing and key presses ask you first every time. It is never used in Local-only mode.',
  consentStop: 'How it stops: say "stop", press Stop Live, use the emergency stop, lock the PC or sign out. A sign stays on every screen while it runs.',
  agree: 'Agree and turn on',
  cancel: 'Cancel',
  saved: 'Saved. Start a new conversation, then press Start Live.',
  savedOff: 'Live mode is off.',
  failed: 'That did not save. Try again.',
  'code.local_only': 'Live mode is never used in Local-only mode.',
  'code.off': 'Turn the switch on first, then start a new conversation.',
  'code.no_session': 'Start a conversation first. The switch takes effect from the next conversation.',
  'code.cloud': 'Live mode needs your own Gemini key; it does not run on the cloud plan.',
  'code.no_key': 'Live mode needs your own Gemini key (Settings → Keys).',
  'code.no_screen': 'Live mode needs screen control, which is off or not available here.',
  'code.ptt': 'Live mode does not run with push-to-talk.',
  'code.people': 'Live mode is not used while People is on, because it cannot tell who is speaking.',
  'code.character': 'Live mode is not used with this character, because it is not allowed to use the screen. You can change what the character may do in its settings.',
  'code.other': 'Live mode could not start.',
} as const;

type Key = keyof typeof LIVE_EN;

export const LIVE_BN: Record<Key, string> = {
  title: 'লাইভ মোড (প্রিভিউ)',
  label: 'লাইভ মোড: একসাথে আপনার কথা শোনা আর স্ক্রিন দেখা',
  hint:
    'শুরুতে বন্ধ থাকে। লাইভ চলার সময় আপনার মাইক্রোফোন আর স্ক্রিনের একটি ধীর ভিডিও (প্রতি {gap} সেকেন্ডে একটি ছবি, প্রাইভেট উইন্ডো কালো করা) আপনার নিজের Gemini কী দিয়ে Google-এর Gemini Live-এ যায়। এটি শুধু সাধারণ স্ক্রিন টুল দিয়েই কাজ করে: টাইপ করা আর কী চাপার আগে প্রতিবার আপনাকে জিজ্ঞেস করে, আর স্ক্রিনে যা লেখা থাকে তা দেখে কখনো কাজ করে না। চালু করলে পরের কথোপকথন থেকে কার্যকর হয়।',
  cost: 'আনুমানিক খরচ: লাইভের প্রতি ঘণ্টায় প্রায় ${low} থেকে ${high} (তালিকার দাম থেকে একটি অনুমান, বিল নয়; ফ্রি কী-তে টাকা লাগে না কিন্তু সীমা ছোট)। Google প্রতিটি পালায় এতক্ষণের কথোপকথন আবার গুনতে পারে, তাই আসল খরচ অনেক বেশি হতে পারে।',
  costUnchecked: 'এই অনুমানের তালিকার দাম এখনো Google-এর দামের পাতার সাথে মিলিয়ে দেখা হয়নি।',
  start: 'লাইভ শুরু করুন',
  stop: 'লাইভ বন্ধ করুন',
  on: 'লাইভ চালু আছে: আপনার স্ক্রিন আর কণ্ঠ Google-এ যাচ্ছে। থামাতে "stop" বলুন, Stop চাপুন বা জরুরি স্টপ ব্যবহার করুন।',
  off: 'লাইভ বন্ধ।',
  consentTitle: 'লাইভ মোড চালু করার আগে',
  consentWhat: 'কী পাঠানো হয়: লাইভ চলার সময় আপনার মাইক্রোফোন যা শোনে সবকিছু, আর আপনার সব স্ক্রিনের ভিডিও, প্রতি {gap} সেকেন্ডে একটি ছবি। প্রাইভেট হিসেবে চিহ্নিত উইন্ডো (প্রাইভেট ব্রাউজিং, পাসওয়ার্ড ম্যানেজার) খুঁজে পাওয়া গেলে কালো করা হয়; যে উইন্ডোর তথ্য পড়া যায় না সেটি কালো করা হয় না, আর যে ছবি একেবারেই নেওয়া যায় না তা পাঠানো হয় না।',
  consentWho: 'কার কাছে: Google (Gemini Live API), আপনার নিজের Gemini কী দিয়ে। সেই কী-এর জন্য Google-এর শর্ত প্রযোজ্য।',
  consentCost: 'খরচ: প্রতি ঘণ্টায় প্রায় ${low} থেকে ${high}, তালিকার দাম থেকে একটি অনুমান। Google প্রতিটি পালায় এতক্ষণের কথোপকথন আবার গুনতে পারে, তাই আসল খরচ অনেক বেশি হতে পারে।',
  consentRules: 'এটি কী করতে পারে: এটি স্বাধীনভাবে কথা বলে, কিন্তু কাজ করে শুধু সাধারণ স্ক্রিন টুল আর তাদের যাচাই দিয়ে। টাইপ করা আর কী চাপার আগে প্রতিবার আপনাকে জিজ্ঞেস করে। লোকাল-অনলি মোডে এটি কখনো চলে না।',
  consentStop: 'কীভাবে থামে: "stop" বলুন, লাইভ বন্ধ করুন চাপুন, জরুরি স্টপ ব্যবহার করুন, পিসি লক করুন বা সাইন আউট করুন। চলার সময় প্রতিটি স্ক্রিনে একটি চিহ্ন থাকে।',
  agree: 'রাজি, চালু করুন',
  cancel: 'বাতিল',
  saved: 'সংরক্ষিত। নতুন কথোপকথন শুরু করে লাইভ শুরু করুন চাপুন।',
  savedOff: 'লাইভ মোড বন্ধ।',
  failed: 'সংরক্ষণ হয়নি। আবার চেষ্টা করুন।',
  'code.local_only': 'লোকাল-অনলি মোডে লাইভ মোড কখনো চলে না।',
  'code.off': 'আগে সুইচটি চালু করুন, তারপর নতুন কথোপকথন শুরু করুন।',
  'code.no_session': 'আগে একটি কথোপকথন শুরু করুন। সুইচটি পরের কথোপকথন থেকে কার্যকর হয়।',
  'code.cloud': 'লাইভ মোডের জন্য আপনার নিজের Gemini কী লাগে; এটি ক্লাউড প্ল্যানে চলে না।',
  'code.no_key': 'লাইভ মোডের জন্য আপনার নিজের Gemini কী লাগে (সেটিংস → কী)।',
  'code.no_screen': 'লাইভ মোডের জন্য স্ক্রিন কন্ট্রোল লাগে, যা বন্ধ আছে বা এখানে নেই।',
  'code.ptt': 'পুশ-টু-টকের সাথে লাইভ মোড চলে না।',
  'code.people': 'পিপল চালু থাকলে লাইভ মোড চলে না, কারণ কে কথা বলছে তা এটি বুঝতে পারে না।',
  'code.character': 'এই চরিত্রের সাথে লাইভ মোড চলে না, কারণ এটির স্ক্রিন ব্যবহারের অনুমতি নেই। চরিত্রটি কী করতে পারে তা এর সেটিংসে বদলাতে পারেন।',
  'code.other': 'লাইভ মোড শুরু করা গেল না।',
};

export function live(key: Key, fill: Record<string, string | number> = {}): string {
  let text = withName((language() === 'bn' ? LIVE_BN : LIVE_EN)[key] ?? LIVE_EN[key]);
  for (const [name, value] of Object.entries(fill)) text = text.split(`{${name}}`).join(String(value));
  return text;
}

/** The message for a voice-beta:live refusal code. */
export function liveCode(code: string | undefined): string {
  const key = `code.${code || 'other'}` as Key;
  return live(key in LIVE_EN ? key : 'code.other');
}
