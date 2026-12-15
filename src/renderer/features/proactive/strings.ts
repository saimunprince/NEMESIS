import { english, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

/**
 * The words of timed quiet, silenced suggestions and automatic follow-ups, English and Bangla.
 * The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text comes
 * from here (scratchpad port-proactive-i18n.tsv has the same rows).
 */
export const PRO_EN = {
  'pro.quiet.pill': 'Quiet until {time}',
  'pro.quiet.pillHint': 'Jarvis is not speaking up on its own, asking follow-ups or showing normal alerts until {time}. Urgent reminders still come through, and it still answers when you talk to it.',
  'pro.quiet.end': 'End now',
  'pro.quiet.endHint': 'Let Jarvis speak up on its own again now',
  'pro.quiet.title': 'Quiet for a while',
  'pro.quiet.hint': 'The same as saying "be quiet" to Jarvis: no suggestions, follow-up questions or normal alerts until the time is up, then it is back by itself. Urgent reminders still come through.',
  'pro.quiet.for1': 'Quiet for 1 hour',
  'pro.quiet.for6': 'Quiet for 6 hours',
  'pro.quiet.failed': 'That did not work. Try again.',
  'pro.quiet.locked': 'Unlock Jarvis first.',
  'pro.quiet.unknown': 'The quiet state could not be read.',
  'pro.quiet.nowOff': 'I am not keeping quiet right now.',
  'pro.quiet.nowOffHours': 'I am not keeping quiet right now. Your quiet hours are {start} to {end}.',
  'pro.quiet.nowHours': 'It is inside your quiet hours ({start} to {end}), so normal alerts and my own suggestions wait until {end}. Urgent reminders still come through.',
  'pro.quiet.nowHush': 'You asked me to stay quiet, so I am not speaking up on my own until {time} ({left} left). Then I am back by myself. Urgent reminders still come through.',
  'pro.quiet.nowHushWhy': 'You asked me to stay quiet ({reason}), so I am not speaking up on my own until {time} ({left} left). Then I am back by myself. Urgent reminders still come through.',
  'pro.quiet.leftHours': 'about {n} h',
  'pro.quiet.leftMinutes': 'about {n} min',
  'pro.sil.title': 'Suggestions you turned down',
  'pro.sil.hint': 'When you turn down the same kind of suggestion three times in a week, Jarvis stops bringing it up for 14 days, then may try again. You can allow it again here at any time.',
  'pro.sil.none': 'Nothing is silenced.',
  'pro.sil.until': 'Silenced until {date}',
  'pro.sil.allow': 'Allow again',
  'pro.sil.failed': 'It could not be changed. Try again.',
  'pro.kind.follow_up': 'Follow-up questions ("how did it go?")',
  'pro.kind.mail.vip': 'Alerts about new mail from VIP senders',
  'pro.kind.awareness': 'Everything Awareness brings up',
  'pro.kind.awareness.break': 'Awareness: take a break',
  'pro.kind.awareness.health': 'Awareness: health and rest',
  'pro.kind.awareness.focus': 'Awareness: focus and distractions',
  'pro.kind.awareness.work': 'Awareness: help with your work',
  'pro.kind.awareness.reminder': 'Awareness: things you meant to do',
  'pro.kind.awareness.chat': 'Awareness: small talk',
  'pro.kind.awareness.other': 'Awareness: other remarks',
  'pro.kind.clipboard': 'Clipboard quick actions',
  'pro.kind.other': 'Other suggestions ({kind})',
  'pro.fu.title': 'Follow-ups',
  'pro.fu.toggle': 'Ask how things went',
  'pro.fu.hint': 'When you mention something coming up (an interview, an exam, an appointment), Jarvis notes it from the conversation and asks once, about 45 minutes after it, how it went. Never while it is locked or told to be quiet; one it could not ask about is dropped after 7 days.',
  'pro.fu.off': 'Off: nothing new is picked up from conversations and nothing is asked. Follow-ups you ask for by name still work.',
  'pro.fu.none': 'No open follow-ups.',
  'pro.fu.what': 'follow-ups',
  'pro.fu.failed': 'The follow-ups could not be read.',
  'pro.fu.event': 'Asks how it went after {time}',
  'pro.fu.asked': 'Asked',
  'pro.fu.due': 'Due {time}',
  'pro.fu.undated': 'No time set',
  'pro.fu.delete': 'Delete',
  'pro.fu.deleteHint': 'Delete this follow-up',
  'pro.fu.deleteFailed': 'It could not be deleted. Try again.',
  'pro.fu.saveFailed': 'The switch could not be saved. Try again.',
  'pro.th.notHelpful': 'Not helpful',
  'pro.th.notHelpfulHint': 'Tell Jarvis this was not helpful. After three of the same kind in a week it stops bringing that kind up for 14 days.',
  'pro.th.silenced': 'Jarvis will not bring this kind up again for 14 days.',
  'pro.th.noted': 'Noted.',
  'pro.th.failed': 'It could not be noted. Try again.',
};

export type ProKey = keyof typeof PRO_EN;

export const PRO_BN: Record<ProKey, string> = {
  'pro.quiet.pill': '{time} পর্যন্ত চুপ',
  'pro.quiet.pillHint': '{time} পর্যন্ত জার্ভিস নিজে থেকে কিছু বলবে না, খোঁজখবর নেবে না বা সাধারণ নোটিফিকেশন দেখাবে না। জরুরি রিমাইন্ডার তবুও আসবে, আর আপনি কথা বললে উত্তর দেবে।',
  'pro.quiet.end': 'এখনই শেষ করুন',
  'pro.quiet.endHint': 'জার্ভিসকে এখনই আবার নিজে থেকে কথা বলতে দিন',
  'pro.quiet.title': 'কিছুক্ষণ চুপ থাকা',
  'pro.quiet.hint': 'জার্ভিসকে "চুপ থাকো" বলার মতোই: সময় শেষ না হওয়া পর্যন্ত কোনো পরামর্শ, খোঁজখবর বা সাধারণ নোটিফিকেশন নয়, তারপর নিজে থেকেই ফিরে আসবে। জরুরি রিমাইন্ডার তবুও আসবে।',
  'pro.quiet.for1': '১ ঘণ্টা চুপ',
  'pro.quiet.for6': '৬ ঘণ্টা চুপ',
  'pro.quiet.failed': 'হলো না। আবার চেষ্টা করুন।',
  'pro.quiet.locked': 'আগে জার্ভিস আনলক করুন।',
  'pro.quiet.unknown': 'চুপ থাকার অবস্থা পড়া গেল না।',
  'pro.quiet.nowOff': 'আমি এখন চুপ থাকছি না।',
  'pro.quiet.nowOffHours': 'আমি এখন চুপ থাকছি না। আপনার নীরব সময় {start} থেকে {end}।',
  'pro.quiet.nowHours': 'এখন আপনার নীরব সময় চলছে ({start} থেকে {end}), তাই সাধারণ নোটিফিকেশন আর আমার নিজের পরামর্শ {end} পর্যন্ত অপেক্ষা করবে। জরুরি রিমাইন্ডার তবুও আসবে।',
  'pro.quiet.nowHush': 'আপনি আমাকে চুপ থাকতে বলেছেন, তাই {time} পর্যন্ত আমি নিজে থেকে কিছু বলব না ({left} বাকি)। তারপর নিজেই ফিরে আসব। জরুরি রিমাইন্ডার তবুও আসবে।',
  'pro.quiet.nowHushWhy': 'আপনি আমাকে চুপ থাকতে বলেছেন ({reason}), তাই {time} পর্যন্ত আমি নিজে থেকে কিছু বলব না ({left} বাকি)। তারপর নিজেই ফিরে আসব। জরুরি রিমাইন্ডার তবুও আসবে।',
  'pro.quiet.leftHours': 'প্রায় {n} ঘণ্টা',
  'pro.quiet.leftMinutes': 'প্রায় {n} মিনিট',
  'pro.sil.title': 'যে পরামর্শগুলো আপনি নাকচ করেছেন',
  'pro.sil.hint': 'এক সপ্তাহে একই ধরনের পরামর্শ তিনবার নাকচ করলে জার্ভিস ১৪ দিন সেটা আর তোলে না, তারপর আবার চেষ্টা করতে পারে। এখান থেকে যেকোনো সময় আবার চালু করতে পারেন।',
  'pro.sil.none': 'কিছুই বন্ধ করা নেই।',
  'pro.sil.until': '{date} পর্যন্ত বন্ধ',
  'pro.sil.allow': 'আবার চালু করুন',
  'pro.sil.failed': 'বদলানো গেল না। আবার চেষ্টা করুন।',
  'pro.kind.follow_up': 'খোঁজখবরের প্রশ্ন ("কেমন গেল?")',
  'pro.kind.mail.vip': 'ভিআইপি প্রেরকদের নতুন মেইলের সতর্কবার্তা',
  'pro.kind.awareness': 'অ্যাওয়্যারনেস যা কিছু তোলে',
  'pro.kind.awareness.break': 'অ্যাওয়্যারনেস: বিরতি নিন',
  'pro.kind.awareness.health': 'অ্যাওয়্যারনেস: স্বাস্থ্য ও বিশ্রাম',
  'pro.kind.awareness.focus': 'অ্যাওয়্যারনেস: মনোযোগ ও ব্যাঘাত',
  'pro.kind.awareness.work': 'অ্যাওয়্যারনেস: কাজে সাহায্য',
  'pro.kind.awareness.reminder': 'অ্যাওয়্যারনেস: যা করার কথা ছিল',
  'pro.kind.awareness.chat': 'অ্যাওয়্যারনেস: টুকটাক কথা',
  'pro.kind.awareness.other': 'অ্যাওয়্যারনেস: অন্যান্য মন্তব্য',
  'pro.kind.clipboard': 'ক্লিপবোর্ডের দ্রুত কাজ',
  'pro.kind.other': 'অন্যান্য পরামর্শ ({kind})',
  'pro.fu.title': 'খোঁজখবর',
  'pro.fu.toggle': 'কেমন গেল জিজ্ঞেস করা',
  'pro.fu.hint': 'আপনি সামনে কিছু থাকার কথা বললে (ইন্টারভিউ, পরীক্ষা, অ্যাপয়েন্টমেন্ট) জার্ভিস কথোপকথন থেকে সেটা টুকে রাখে, আর সেটার প্রায় ৪৫ মিনিট পরে একবার জিজ্ঞেস করে কেমন গেল। লক থাকলে বা চুপ থাকতে বললে কখনো নয়; যেটা জিজ্ঞেস করা যায়নি সেটা ৭ দিন পরে বাদ পড়ে।',
  'pro.fu.off': 'বন্ধ: কথোপকথন থেকে নতুন কিছু টুকে রাখা হয় না, কিছু জিজ্ঞেসও করা হয় না। আপনি নাম ধরে যে খোঁজখবর চান সেগুলো তবুও কাজ করে।',
  'pro.fu.none': 'কোনো খোলা খোঁজখবর নেই।',
  'pro.fu.what': 'খোঁজখবর',
  'pro.fu.failed': 'খোঁজখবরগুলো পড়া গেল না।',
  'pro.fu.event': '{time}-এর পরে জিজ্ঞেস করবে কেমন গেল',
  'pro.fu.asked': 'জিজ্ঞেস করা হয়েছে',
  'pro.fu.due': 'সময় {time}',
  'pro.fu.undated': 'সময় ঠিক করা নেই',
  'pro.fu.delete': 'মুছুন',
  'pro.fu.deleteHint': 'এই খোঁজখবরটি মুছুন',
  'pro.fu.deleteFailed': 'মোছা গেল না। আবার চেষ্টা করুন।',
  'pro.fu.saveFailed': 'সুইচটি সেভ হলো না। আবার চেষ্টা করুন।',
  'pro.th.notHelpful': 'কাজে লাগেনি',
  'pro.th.notHelpfulHint': 'জার্ভিসকে জানান এটা কাজে লাগেনি। এক সপ্তাহে একই ধরনের তিনটি হলে ১৪ দিন সেই ধরনের কথা আর তোলে না।',
  'pro.th.silenced': 'জার্ভিস ১৪ দিন এই ধরনের কথা আর তুলবে না।',
  'pro.th.noted': 'টুকে রাখা হলো।',
  'pro.th.failed': 'টুকে রাখা গেল না। আবার চেষ্টা করুন।',
};

export function pt(key: ProKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? PRO_BN : PRO_EN)[key] ?? PRO_EN[key]);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** 'awareness:break' → its label; an unknown kind is named as it is. */
export function kindLabel(kind: string): string {
  const key = `pro.kind.${kind.replace(':', '.')}`;
  return key in PRO_EN ? pt(key as ProKey) : pt('pro.kind.other', { kind });
}

export const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The parts of the quiet state this sentence needs (services/proactive QuietState has them). */
export interface QuietNow {
  hush: { until: number; reason: string; leftMs: number } | null;
  quietHours: { on: boolean; start: string; end: string; now: boolean };
}

/**
 * What the quiet is doing now, in the interface's language. The main process also sends an English
 * sentence (`text`, which Jarvis says aloud); the page builds its own from the same facts so that
 * it is not English in a Bangla interface.
 */
export function quietSentence(quiet: QuietNow): string {
  const h = quiet.hush;
  const q = quiet.quietHours;
  if (h) {
    const leftMs = Math.max(0, h.leftMs);
    const left = leftMs >= 3600 * 1000 ? pt('pro.quiet.leftHours', { n: Math.round(leftMs / 360000) / 10 }) : pt('pro.quiet.leftMinutes', { n: Math.max(1, Math.round(leftMs / 60000)) });
    return h.reason ? pt('pro.quiet.nowHushWhy', { reason: h.reason, time: hhmm(h.until), left }) : pt('pro.quiet.nowHush', { time: hhmm(h.until), left });
  }
  if (q.now) return pt('pro.quiet.nowHours', { start: q.start, end: q.end });
  return q.on ? pt('pro.quiet.nowOffHours', { start: q.start, end: q.end }) : pt('pro.quiet.nowOff');
}
