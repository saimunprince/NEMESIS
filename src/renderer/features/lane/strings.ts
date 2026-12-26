import { english, fillVars, language, t, type MessageKey } from '../../i18n';
import { withName } from '../../i18n/name';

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
  'lane.newHint': 'New voice: one conversation in which it chats with you and carries out the task on this PC by itself',
  'lane.classicHint': 'Classic voice: the earlier assistant, which takes larger PC tasks and handles them quietly in the background',
  'lane.classicHere': 'The classic lane is the work desk: type a job and it runs in the background on this PC. It asks before irreversible actions when that setting is on, and you can stop it at any time.',
  'lane.stageNote': 'Classic work desk: type a job and it runs in the background.',
  'lane.eyeClassic': 'Classic work desk',
  'lane.newHere': 'You talk or type, and Jarvis answers and does the work in the same conversation.',
  'lane.notSaved': 'The choice could not be saved on this PC, so nothing changed.',
  'lane.settingsTitle': 'Voice assistant',
  'lane.settingsIntro': 'The same choice as the switch on the home screen.',
  'lane.brain': 'PC jobs run on',
  'lane.brainUnknown': 'Unavailable',
  'lane.brainHint': 'Both lanes do PC work on the brain chosen in Settings → AI brain.',
  'lane.placeholderNew': 'Type to Jarvis Voice…',
  'lane.placeholderClassic': 'Type a job for Classic voice…',
  'lane.micOff': 'The work desk takes typed jobs only. Type the job, or switch to new to talk.',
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
  'lane.err.locked': 'The app is locked right now. Unlock it and try again; no job was started.',
  'lane.err.brain_not_claude': 'The brain picked in Settings → AI brain cannot do PC jobs. Switch it to Gemini, or to Claude with your own Anthropic key or as a Claude model through OpenRouter.',
  'lane.err.anthropic_key_missing': 'No Claude (Anthropic) key is stored, and PC jobs use Claude. Save one under Settings → Keys or switch to a different brain.',
  'lane.err.gemini_key_missing': 'No Gemini key is stored, and PC jobs use Gemini. Save one under Settings → Keys or switch to a different brain.',
  'lane.err.openrouter_key_missing': 'No OpenRouter key is stored, and PC jobs reach Claude via OpenRouter. Save one under Settings → Keys.',
  'lane.err.cloud': 'The cloud service is not taking PC jobs at the moment ({code}).',
  'lane.err.no_access': 'PC jobs stay off until this copy of the app is activated.',
  'lane.err.runtime_missing': 'This installation lacks the component that carries out work on the PC.',
  'lane.err.agent_off': 'This build has PC jobs turned off.',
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
  'lane.newHint': 'নতুন ভয়েস: একটাই কথোপকথন, যেখানে আপনার সাথে কথা বলে আর এই পিসিতে কাজটা নিজেই সেরে ফেলে',
  'lane.classicHint': 'ক্লাসিক ভয়েস: আগের অ্যাসিস্ট্যান্ট, বড় পিসির কাজ নিয়ে নিঃশব্দে পেছনে করে দেয়',
  'lane.classicHere': 'ক্লাসিক লেন মানে ওয়ার্ক ডেস্ক: কাজটা লিখে দিন, সেটা এই পিসিতে পেছনে চলবে। সেটিং চালু থাকলে অপরিবর্তনীয় কাজের আগে জিজ্ঞেস করে, আর যেকোনো সময় থামানো যায়।',
  'lane.stageNote': 'ক্লাসিক ওয়ার্ক ডেস্ক: কাজটা লিখে দিন, সেটা পেছনে চলবে।',
  'lane.eyeClassic': 'ক্লাসিক ওয়ার্ক ডেস্ক',
  'lane.newHere': 'আপনি বলেন বা লেখেন, জার্ভিস একই কথোপকথনে উত্তর দেয় আর কাজ করে।',
  'lane.notSaved': 'পছন্দটি এই পিসিতে সেভ করা যায়নি, তাই কিছু বদলায়নি।',
  'lane.settingsTitle': 'ভয়েস অ্যাসিস্ট্যান্ট',
  'lane.settingsIntro': 'হোম স্ক্রিনের সুইচের একই পছন্দ।',
  'lane.brain': 'পিসির কাজ চলে',
  'lane.brainUnknown': 'পাওয়া যায়নি',
  'lane.brainHint': 'দুই লেনই পিসির কাজ করে সেটিংস → এআই ব্রেইনে বাছাই করা ব্রেইনে।',
  'lane.placeholderNew': 'জার্ভিস ভয়েসকে লিখুন…',
  'lane.placeholderClassic': 'ক্লাসিক ভয়েসের জন্য একটি কাজ লিখুন…',
  'lane.micOff': 'ওয়ার্ক ডেস্ক শুধু লেখা কাজ নেয়। কাজটা লিখুন, অথবা কথা বলতে নতুন-এ যান।',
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
  'lane.err.locked': 'অ্যাপটি এখন লক করা। আনলক করে আবার চেষ্টা করুন; কোনো কাজ শুরু হয়নি।',
  'lane.err.brain_not_claude': 'সেটিংস → এআই ব্রেইনে বাছাই করা ব্রেইন পিসির কাজ করতে পারে না। সেখানে Claude (নিজের Anthropic কী, বা OpenRouter-এ Claude মডেল) অথবা Gemini বাছুন।',
  'lane.err.anthropic_key_missing': 'পিসির কাজ Claude-এ চলে, কিন্তু কোনো Claude (Anthropic) কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন, অথবা অন্য ব্রেইন বাছুন।',
  'lane.err.gemini_key_missing': 'পিসির কাজ Gemini-তে চলে, কিন্তু কোনো Gemini কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন, অথবা অন্য ব্রেইন বাছুন।',
  'lane.err.openrouter_key_missing': 'পিসির কাজ OpenRouter হয়ে Claude-এ চলে, কিন্তু কোনো OpenRouter কী সেভ করা নেই। সেটিংস → কী-তে যোগ করুন।',
  'lane.err.cloud': 'ক্লাউড সার্ভিস এই মুহূর্তে পিসির কাজ নিচ্ছে না ({code})।',
  'lane.err.no_access': 'অ্যাপের এই কপি অ্যাক্টিভেট না হওয়া পর্যন্ত পিসির কাজ বন্ধ থাকবে।',
  'lane.err.runtime_missing': 'এই ইনস্টলে পিসিতে কাজ করার অংশটি নেই।',
  'lane.err.agent_off': 'এই বিল্ডে পিসির কাজ বন্ধ রাখা আছে।',
  'lane.err.stopped_by_user': 'আপনি একটু আগে এই কাজটি থামিয়েছেন, তাই আবার শুরু হয়নি।',
  'lane.err.other': 'ওয়ার্ক ডেস্ক শুরু হতে পারেনি ({code})।',
};

/** Look up one of these strings (the app's tables first), filling `{name}` placeholders. */
export function lx(key: LaneKey, vars?: Record<string, string | number>): string {
  if (key in english) return t(key as unknown as MessageKey, vars);
  const text = withName((language() === 'bn' ? LANE_BN : LANE_EN)[key] ?? LANE_EN[key]);
  if (!vars) return text;
  return fillVars(text, vars);
}

/** Why the work desk refused, in the user's words. */
export function deskError(code: string | undefined): string {
  const c = String(code || 'engine_failed');
  const key = `lane.err.${c}` as LaneKey;
  if (key in LANE_EN) return lx(key);
  if (c.startsWith('cloud_')) return lx('lane.err.cloud', { code: c });
  return lx('lane.err.other', { code: c });
}
