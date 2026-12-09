import { english, language, t, type MessageKey } from '../../i18n';

/**
 * The words of the new / classic voice switch and the classic work desk, English and Bangla.
 * The app's own tables (i18n/*.ts) win as soon as they carry a key; until then the text comes from here.
 */
export const LANE_EN = {
  'lane.group': 'Voice assistant',
  'lane.new': 'new',
  'lane.classic': 'classic',
  'lane.newName': 'Jarvis Voice',
  'lane.classicName': 'Classic voice',
  'lane.newHint': 'Jarvis Voice — talks with you and does the work itself, right on your PC',
  'lane.classicHint': 'Classic voice — the original assistant; does bigger jobs on your PC in the background',
  'lane.classicHere': 'In this interface the classic lane is the work desk: type a job and it runs in the background on this PC. It asks before irreversible actions when that setting is on, and you can stop it at any time. Talking with the classic voice needs the classic interface.',
  'lane.stageNote': 'Classic work desk: type a job and it runs in the background. The classic voice talks only in the classic interface.',
  'lane.eyeClassic': 'Classic work desk',
  'lane.newHere': 'You talk or type, and Jarvis answers and does the work in the same conversation.',
  'lane.openClassic': 'Open the classic interface',
  'lane.openClassicHint': 'Reloads this window with the classic interface, where the classic voice can talk',
  'lane.switchFailed': 'Could not open the classic interface: {error}',
  'lane.notSaved': 'The choice could not be saved on this PC, so nothing changed.',
  'lane.settingsTitle': 'Voice assistant',
  'lane.settingsIntro': 'The same choice as the switch on the home screen and in the classic interface.',
  'lane.brain': 'PC jobs run on',
  'lane.brainUnknown': 'Unavailable',
  'lane.brainHint': 'Both lanes do PC work on the brain chosen in Settings → AI brain. The Gemini models of the classic voice itself are chosen in the classic interface.',
  'lane.placeholderNew': 'Type to Jarvis Voice…',
  'lane.placeholderClassic': 'Type a job for Classic voice…',
  'lane.micOff': 'The classic voice cannot talk in this interface. Type the job, switch to new, or open the classic interface.',
  'lane.deskAgent': 'Classic work desk',
  'lane.deskReady': 'Work desk ready.',
  'lane.deskChecking': 'Getting the work desk ready…',
  'lane.deskNotReady': 'PC jobs cannot run yet: {reason}',
  'lane.deskRunning': 'Working: {label}',
  'lane.deskRunningPlain': 'Working on your job…',
  'lane.deskStopping': 'Stopping…',
  'lane.deskStop': 'Stop the job',
  'lane.deskStarted': 'Handed to the work desk. It runs in the background; progress is under Background work.',
  'lane.deskJoined': 'Added to the running job.',
  'lane.deskDuplicate': 'That is already being done; nothing new was started.',
  'lane.deskStopped': 'The job was stopped.',
  'lane.deskStoppedEarly': 'Stopped before it started. Nothing was done on the PC.',
  'lane.deskFailed': 'The job did not finish',
  'lane.deskNoReport': 'The job finished. It left no report.',
  'lane.deskFollowup': 'Follow-up of the last job',
  'lane.deskNotice': 'A background command finished',
  'lane.deskRecovered': 'A job started before this window was reloaded',
  'lane.deskStepsDone': '{n} steps',
  'lane.flagJob': 'PC job running',
  'lane.flagJobHint': 'A background job of the classic work desk is working on this PC. It can run commands, use files and control the screen. Stop it under Background work.',
  'lane.err.locked': 'Jarvis is locked. Unlock it first; nothing was started.',
  'lane.err.brain_not_claude': 'The brain chosen in Settings → AI brain cannot do PC jobs. Choose Claude (your own Anthropic key, or a Claude model on OpenRouter) or Gemini there.',
  'lane.err.anthropic_key_missing': 'PC jobs run on Claude and no Claude (Anthropic) key is saved. Add one in Settings → Keys, or choose another brain.',
  'lane.err.gemini_key_missing': 'PC jobs run on Gemini and no Gemini key is saved. Add one in Settings → Keys, or choose another brain.',
  'lane.err.openrouter_key_missing': 'PC jobs run on Claude through OpenRouter and no OpenRouter key is saved. Add one in Settings → Keys.',
  'lane.err.cloud': 'Jarvis Cloud cannot run PC jobs right now ({code}).',
  'lane.err.no_access': 'This copy of Jarvis is not activated, so PC jobs are off.',
  'lane.err.runtime_missing': 'The part of Jarvis that works on the PC is missing from this install.',
  'lane.err.agent_off': 'PC jobs are switched off in this build.',
  'lane.err.stopped_by_user': 'You stopped this job a moment ago, so it was not started again.',
  'lane.err.other': 'The work desk could not start ({code}).',
} as const;

export type LaneKey = keyof typeof LANE_EN;

export const LANE_BN: Record<LaneKey, string> = {
  'lane.group': 'ভয়েস অ্যাসিস্ট্যান্ট',
  'lane.new': 'নতুন',
  'lane.classic': 'ক্লাসিক',
  'lane.newName': 'জার্ভিস ভয়েস',
  'lane.classicName': 'ক্লাসিক ভয়েস',
  'lane.newHint': 'জার্ভিস ভয়েস — আপনার সাথে কথা বলে আর কাজটা নিজেই করে, আপনার পিসিতেই',
  'lane.classicHint': 'ক্লাসিক ভয়েস — আগের অ্যাসিস্ট্যান্ট; বড় কাজগুলো আপনার পিসিতে পেছনে করে',
  'lane.classicHere': 'এই ইন্টারফেসে ক্লাসিক লেন মানে ওয়ার্ক ডেস্ক: কাজটা লিখে দিন, সেটা এই পিসিতে পেছনে চলবে। সেটিং চালু থাকলে অপরিবর্তনীয় কাজের আগে জিজ্ঞেস করে, আর যেকোনো সময় থামানো যায়। ক্লাসিক ভয়েসের সাথে কথা বলতে ক্লাসিক ইন্টারফেস লাগে।',
  'lane.stageNote': 'ক্লাসিক ওয়ার্ক ডেস্ক: কাজটা লিখে দিন, সেটা পেছনে চলবে। ক্লাসিক ভয়েস শুধু ক্লাসিক ইন্টারফেসে কথা বলে।',
  'lane.eyeClassic': 'ক্লাসিক ওয়ার্ক ডেস্ক',
  'lane.newHere': 'আপনি বলেন বা লেখেন, জার্ভিস একই কথোপকথনে উত্তর দেয় আর কাজ করে।',
  'lane.openClassic': 'ক্লাসিক ইন্টারফেস খুলুন',
  'lane.openClassicHint': 'এই উইন্ডো ক্লাসিক ইন্টারফেসে আবার খোলে, যেখানে ক্লাসিক ভয়েস কথা বলতে পারে',
  'lane.switchFailed': 'ক্লাসিক ইন্টারফেস খোলা যায়নি: {error}',
  'lane.notSaved': 'পছন্দটি এই পিসিতে সেভ করা যায়নি, তাই কিছু বদলায়নি।',
  'lane.settingsTitle': 'ভয়েস অ্যাসিস্ট্যান্ট',
  'lane.settingsIntro': 'হোম স্ক্রিনের সুইচ আর ক্লাসিক ইন্টারফেসের একই পছন্দ।',
  'lane.brain': 'পিসির কাজ চলে',
  'lane.brainUnknown': 'পাওয়া যায়নি',
  'lane.brainHint': 'দুই লেনই পিসির কাজ করে সেটিংস → এআই ব্রেইনে বাছাই করা ব্রেইনে। ক্লাসিক ভয়েসের নিজের জেমিনি মডেল ক্লাসিক ইন্টারফেসে বাছাই করা হয়।',
  'lane.placeholderNew': 'জার্ভিস ভয়েসকে লিখুন…',
  'lane.placeholderClassic': 'ক্লাসিক ভয়েসের জন্য একটি কাজ লিখুন…',
  'lane.micOff': 'এই ইন্টারফেসে ক্লাসিক ভয়েস কথা বলতে পারে না। কাজটা লিখুন, নতুন-এ যান, অথবা ক্লাসিক ইন্টারফেস খুলুন।',
  'lane.deskAgent': 'ক্লাসিক ওয়ার্ক ডেস্ক',
  'lane.deskReady': 'ওয়ার্ক ডেস্ক প্রস্তুত।',
  'lane.deskChecking': 'ওয়ার্ক ডেস্ক প্রস্তুত হচ্ছে…',
  'lane.deskNotReady': 'পিসির কাজ এখনও চলতে পারবে না: {reason}',
  'lane.deskRunning': 'কাজ চলছে: {label}',
  'lane.deskRunningPlain': 'আপনার কাজ চলছে…',
  'lane.deskStopping': 'থামানো হচ্ছে…',
  'lane.deskStop': 'কাজ থামান',
  'lane.deskStarted': 'ওয়ার্ক ডেস্কে দেওয়া হয়েছে। এটি পেছনে চলে; অগ্রগতি ব্যাকগ্রাউন্ড ওয়ার্কে দেখা যায়।',
  'lane.deskJoined': 'চলতি কাজে যোগ করা হয়েছে।',
  'lane.deskDuplicate': 'এটি আগে থেকেই করা হচ্ছে; নতুন কিছু শুরু হয়নি।',
  'lane.deskStopped': 'কাজটি থামানো হয়েছে।',
  'lane.deskStoppedEarly': 'শুরুর আগেই থামানো হয়েছে। পিসিতে কিছু করা হয়নি।',
  'lane.deskFailed': 'কাজটি শেষ হয়নি',
  'lane.deskNoReport': 'কাজটি শেষ হয়েছে। কোনো রিপোর্ট রাখেনি।',
  'lane.deskFollowup': 'আগের কাজের পরের ধাপ',
  'lane.deskNotice': 'একটি ব্যাকগ্রাউন্ড কমান্ড শেষ হয়েছে',
  'lane.deskRecovered': 'এই উইন্ডো আবার লোড হওয়ার আগে শুরু হওয়া একটি কাজ',
  'lane.deskStepsDone': '{n} ধাপ',
  'lane.flagJob': 'পিসিতে কাজ চলছে',
  'lane.flagJobHint': 'ক্লাসিক ওয়ার্ক ডেস্কের একটি ব্যাকগ্রাউন্ড কাজ এই পিসিতে চলছে। এটি কমান্ড চালাতে, ফাইল ব্যবহার করতে আর স্ক্রিন নিয়ন্ত্রণ করতে পারে। ব্যাকগ্রাউন্ড ওয়ার্ক থেকে থামান।',
  'lane.err.locked': 'জার্ভিস লক করা আছে। আগে আনলক করুন; কিছু শুরু হয়নি।',
  'lane.err.brain_not_claude': 'সেটিংস → এআই ব্রেইনে বাছাই করা ব্রেইন পিসির কাজ করতে পারে না। সেখানে Claude (নিজের Anthropic কী, বা OpenRouter-এ Claude মডেল) অথবা Gemini বাছুন।',
  'lane.err.anthropic_key_missing': 'পিসির কাজ Claude-এ চলে, কিন্তু কোনো Claude (Anthropic) কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন, অথবা অন্য ব্রেইন বাছুন।',
  'lane.err.gemini_key_missing': 'পিসির কাজ Gemini-তে চলে, কিন্তু কোনো Gemini কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন, অথবা অন্য ব্রেইন বাছুন।',
  'lane.err.openrouter_key_missing': 'পিসির কাজ OpenRouter হয়ে Claude-এ চলে, কিন্তু কোনো OpenRouter কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন।',
  'lane.err.cloud': 'জার্ভিস ক্লাউড এখন পিসির কাজ চালাতে পারছে না ({code})।',
  'lane.err.no_access': 'জার্ভিসের এই কপি অ্যাক্টিভেট করা নেই, তাই পিসির কাজ বন্ধ।',
  'lane.err.runtime_missing': 'জার্ভিসের যে অংশ পিসিতে কাজ করে, সেটি এই ইনস্টলে নেই।',
  'lane.err.agent_off': 'এই বিল্ডে পিসির কাজ বন্ধ রাখা আছে।',
  'lane.err.stopped_by_user': 'আপনি একটু আগে এই কাজটি থামিয়েছেন, তাই আবার শুরু হয়নি।',
  'lane.err.other': 'ওয়ার্ক ডেস্ক শুরু হতে পারেনি ({code})।',
};

/** Look up one of these strings (the app's tables first), filling `{name}` placeholders. */
export function lx(key: LaneKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = (language() === 'bn' ? LANE_BN : LANE_EN)[key] ?? LANE_EN[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Why the work desk refused, in the user's words. */
export function deskError(code: string | undefined): string {
  const c = String(code || 'engine_failed');
  const key = `lane.err.${c}` as LaneKey;
  if (key in LANE_EN) return lx(key);
  if (c.startsWith('cloud_')) return lx('lane.err.cloud', { code: c });
  return lx('lane.err.other', { code: c });
}
