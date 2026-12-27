import { language, localDigits } from '../../i18n';
import { withName } from '../../i18n/name';

/** The cockpit's own words, English and Bangla. Honest empty and failure lines included (plan row U60). */
export const COCKPIT_EN = {
  close: 'Close {title}',
  demo: 'Demo data',
  notReported: 'not reported',
  noReading: 'No reading yet.',
  coreSilent: "The app's core didn't answer, so nothing here is live.",
  systemTitle: 'System status',
  processor: 'Processor',
  memory: 'Memory',
  graphics: 'Graphics',
  down: 'Down {rate}',
  up: 'Up {rate}',
  offline: 'Offline',
  coresTitle: 'Processor cores',
  threads: '{n} threads',
  coresHint: 'Height is load, depth is the last seconds',
  storageTitle: 'Storage',
  free: '{size} free',
  noDrives: 'No drive was reported.',
  voiceTitle: 'Voice assistant',
  voiceHint: 'Press Talk on the dock, or type below.',
  drive: 'Drive {name}',
  shortTalk: 'Talk',
  shortType: 'Type',
  shortSystem: 'System',
  shortCores: 'Cores',
  shortVoice: 'Voice',
  shortStorage: 'Storage',
  shortAccounts: 'Accounts',
  shortClose: 'Close',
  dockClose: 'Close the cockpit and go back to the classic home',
  micOpen: 'Microphone open',
  micClosed: 'Microphone closed',
  engine: 'Engine: {name}',
  accountsTitle: 'Accounts',
  connectedOf: '{n} of {m} connected',
  noAccounts: 'No account is connected yet.',
  accountOff: 'off',
  accountError: 'not working',
  accountUntested: 'not checked yet',
  accountOk: 'connected',
  answerSource: 'Source: {source}',
  approvalTitle: 'Approval',
  approve: 'Approve',
  decline: 'Decline',
  approvalHow: 'Click or press a key. A spoken yes does not count.',
  stepsWorking: 'Working on it',
  stepsDone: 'Done',
  stepsHalted: 'Stopped at a problem',
  stepsStopped: 'Stopped',
  stepDone: 'done',
  stepNow: 'in progress',
  stepHalt: 'stopped here',
  stepWait: 'waiting',
  chipMicOff: 'Microphone closed',
  chipMicOpen: 'Microphone open',
  chipHearing: 'Hearing you',
  chipOffline: 'Core not running',
  chipStarting: 'Core starting',
  chipOnline: 'Core connected',
  chipError: 'Core problem',
  dock: 'Panels',
  dockShow: 'Show {title}',
  dockHide: 'Hide {title}',
  dockType: 'Type a message',
  styleTitle: 'Home screen',
  styleHint: 'The cockpit is a preview: the readings ring, the lane switch and the workspaces keep working, and everything else is reached as before.',
  styleLabel: 'Home screen style',
  styleClassic: 'Classic',
  styleCockpit: 'Cockpit (preview)',
  running: 'Working on it',
} as const;

export type CockpitKey = keyof typeof COCKPIT_EN;

export const COCKPIT_BN: Record<CockpitKey, string> = {
  close: '{title} বন্ধ করো',
  demo: 'নমুনা তথ্য',
  notReported: 'জানানো হয়নি',
  noReading: 'এখনো কোনো মাপ আসেনি।',
  coreSilent: 'অ্যাপের কোর সাড়া দেয়নি, তাই এখানে কিছুই লাইভ নয়।',
  systemTitle: 'সিস্টেমের অবস্থা',
  processor: 'প্রসেসর',
  memory: 'মেমোরি',
  graphics: 'গ্রাফিক্স',
  down: 'নামছে {rate}',
  up: 'উঠছে {rate}',
  offline: 'অফলাইন',
  coresTitle: 'প্রসেসরের কোর',
  threads: '{n}টি থ্রেড',
  coresHint: 'উচ্চতা হলো লোড, গভীরতা হলো শেষ কয়েক সেকেন্ড',
  storageTitle: 'স্টোরেজ',
  free: '{size} খালি',
  noDrives: 'কোনো ড্রাইভ জানানো হয়নি।',
  voiceTitle: 'কণ্ঠ সহকারী',
  voiceHint: 'ডকে Talk চাপো, অথবা নিচে লেখো।',
  drive: 'ড্রাইভ {name}',
  shortTalk: 'কথা',
  shortType: 'লেখা',
  shortSystem: 'সিস্টেম',
  shortCores: 'কোর',
  shortVoice: 'কণ্ঠ',
  shortStorage: 'স্টোরেজ',
  shortAccounts: 'অ্যাকাউন্ট',
  shortClose: 'বন্ধ',
  dockClose: 'ককপিট বন্ধ করে ক্লাসিক হোমে ফেরো',
  micOpen: 'মাইক্রোফোন খোলা',
  micClosed: 'মাইক্রোফোন বন্ধ',
  engine: 'ইঞ্জিন: {name}',
  accountsTitle: 'অ্যাকাউন্ট',
  connectedOf: '{m}টির মধ্যে {n}টি যুক্ত',
  noAccounts: 'এখনো কোনো অ্যাকাউন্ট যুক্ত নেই।',
  accountOff: 'বন্ধ',
  accountError: 'কাজ করছে না',
  accountUntested: 'এখনো যাচাই হয়নি',
  accountOk: 'যুক্ত',
  answerSource: 'উৎস: {source}',
  approvalTitle: 'অনুমোদন',
  approve: 'অনুমোদন দাও',
  decline: 'না',
  approvalHow: 'ক্লিক করো বা কী চাপো। মুখে হ্যাঁ বললে ধরা হয় না।',
  stepsWorking: 'কাজ চলছে',
  stepsDone: 'হয়ে গেছে',
  stepsHalted: 'একটি সমস্যায় থেমেছে',
  stepsStopped: 'থামানো হয়েছে',
  stepDone: 'শেষ',
  stepNow: 'চলছে',
  stepHalt: 'এখানে থেমেছে',
  stepWait: 'অপেক্ষায়',
  chipMicOff: 'মাইক্রোফোন বন্ধ',
  chipMicOpen: 'মাইক্রোফোন খোলা',
  chipHearing: 'তোমাকে শুনছি',
  chipOffline: 'কোর চলছে না',
  chipStarting: 'কোর চালু হচ্ছে',
  chipOnline: 'কোর যুক্ত',
  chipError: 'কোরে সমস্যা',
  dock: 'প্যানেল',
  dockShow: '{title} দেখাও',
  dockHide: '{title} লুকাও',
  dockType: 'বার্তা লেখো',
  styleTitle: 'হোম স্ক্রিন',
  styleHint: 'ককপিট একটি প্রিভিউ: মাপের রিং, লেন বদল আর ওয়ার্কস্পেস আগের মতোই কাজ করে, বাকি সব আগের জায়গায় পাওয়া যায়।',
  styleLabel: 'হোম স্ক্রিনের ধরন',
  styleClassic: 'ক্লাসিক',
  styleCockpit: 'ককপিট (প্রিভিউ)',
  running: 'কাজ চলছে',
};

export function ck(key: CockpitKey, vars?: Record<string, string | number>): string {
  let text: string = withName((language() === 'bn' ? COCKPIT_BN : COCKPIT_EN)[key] ?? COCKPIT_EN[key]);
  if (vars) for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(typeof value === 'number' ? localDigits(value) : value);
  return text;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** "118 GB", "4.2 GB", "512 KB": three figures at most, in the interface's digits. */
export function size(bytes: number): string {
  let v = Math.max(0, bytes);
  let u = 0;
  while (v >= 1000 && u < UNITS.length - 1) {
    v /= 1024;
    u += 1;
  }
  const shown = v >= 100 || u === 0 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${localDigits(shown)} ${UNITS[u]}`;
}

export const rate = (bytesPerSec: number): string => `${size(bytesPerSec)}/s`;
export const percent = (value: number): string => `${localDigits(Math.round(value))}%`;
