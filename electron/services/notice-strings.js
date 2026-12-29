'use strict';
// The words of the desktop notices the main process itself raises, in English and Bangla. Main reads
// the interface language (main.js `readLanguage`) and hands the reader in with `setLanguageReader`;
// until then, and for "auto", the words are English. The assistant's name is put in by the sink
// (main.js `named()`), so the texts here say "Jarvis" and are never shown as they stand.
const EN = {
  'wake.stopped.title': 'Wake word stopped',
  'wake.stopped.microphone': 'Jarvis could not open the microphone for the wake word. Check the microphone, then switch the wake word off and on.',
  'wake.stopped.other': 'The wake word kept failing to start. Open Status › Self-check for the reason, then switch it off and on.',
  'wake.stopped.noStart': 'The wake word listener could not be started. Open Status › Self-check for the reason, then switch the wake word off and on.',
  'phone.link.title': 'A phone wants to link to Jarvis',
  'phone.link.body': '{name} asks to link to this PC. Open Settings, Jarvis Remote, and compare the code before you confirm.',
  'phone.link.aPhone': 'A phone',
  'memory.learned.title': 'Jarvis remembered something new',
  'memory.learned.one': 'One thing from a recent conversation. You can see, change or forget it in Memory.',
  'memory.learned.many': '{n} things from a recent conversation. You can see, change or forget it in Memory.',
  'memory.drafted.title': 'A suggestion is waiting in Memory',
  'memory.drafted.body': 'After a recent task there may be something worth keeping. Nothing is saved until you approve it.',
  'hw.battery.low': 'Battery low',
  'hw.battery.critical': 'Battery critically low',
  'hw.battery.body': 'Battery at {pct}% and not charging. Plug in the charger.',
  'hw.disk.title': 'Disk almost full',
  'hw.disk.body': '{name} is {pct}% full. Free some space.',
  'hw.cpu.title': 'CPU busy for a while',
  'hw.cpu.body': 'CPU load has stayed at {pct}% for several minutes.',
  'hw.memory.title': 'Memory almost full',
  'hw.memory.body': 'Memory is {pct}% used. Close some apps.',
  'hw.temp.title': 'CPU is very hot',
  'hw.temp.body': 'CPU temperature is {c} °C.',
  'reminder.title': 'Reminder',
  'followup.title': 'How did it go?',
  'followup.body': '{what}. Tell Jarvis how it went when you have a moment.',
  'commitment.shared.title': 'A commitment is due',
  'commitment.shared.body': 'One of your commitments is due. Open Memory to see it.',
  'commitment.title': 'You said you would do this',
  'commitment.wasDue': ' It was due {when}.',
  'quiet.digest.title': '{n} alerts during quiet hours',
};

const BN = {
  'wake.stopped.title': 'ওয়েক ওয়ার্ড থেমে গেছে',
  'wake.stopped.microphone': 'ওয়েক ওয়ার্ডের জন্য Jarvis মাইক্রোফোন খুলতে পারেনি। মাইক্রোফোন দেখুন, তারপর ওয়েক ওয়ার্ড বন্ধ করে আবার চালু করুন।',
  'wake.stopped.other': 'ওয়েক ওয়ার্ড বারবার চালু হতে ব্যর্থ হয়েছে। কারণ জানতে স্ট্যাটাস › সেলফ-চেক খুলুন, তারপর এটি বন্ধ করে আবার চালু করুন।',
  'wake.stopped.noStart': 'ওয়েক ওয়ার্ডের লিসেনার চালু করা যায়নি। কারণ জানতে স্ট্যাটাস › সেলফ-চেক খুলুন, তারপর ওয়েক ওয়ার্ড বন্ধ করে আবার চালু করুন।',
  'phone.link.title': 'একটি ফোন Jarvis-এর সঙ্গে যুক্ত হতে চায়',
  'phone.link.body': '{name} এই পিসির সঙ্গে যুক্ত হতে চাইছে। সেটিংস, Jarvis Remote খুলুন, আর নিশ্চিত করার আগে কোডটি মিলিয়ে নিন।',
  'phone.link.aPhone': 'একটি ফোন',
  'memory.learned.title': 'Jarvis নতুন কিছু মনে রেখেছে',
  'memory.learned.one': 'সাম্প্রতিক একটি কথোপকথন থেকে একটি বিষয়। মেমোরিতে গিয়ে এটি দেখতে, বদলাতে বা ভুলিয়ে দিতে পারেন।',
  'memory.learned.many': 'সাম্প্রতিক একটি কথোপকথন থেকে {n}টি বিষয়। মেমোরিতে গিয়ে এগুলো দেখতে, বদলাতে বা ভুলিয়ে দিতে পারেন।',
  'memory.drafted.title': 'মেমোরিতে একটি প্রস্তাব অপেক্ষা করছে',
  'memory.drafted.body': 'সাম্প্রতিক একটি কাজের পর রেখে দেওয়ার মতো কিছু থাকতে পারে। আপনি অনুমোদন না করা পর্যন্ত কিছুই রাখা হয় না।',
  'hw.battery.low': 'ব্যাটারি কম',
  'hw.battery.critical': 'ব্যাটারি খুবই কম',
  'hw.battery.body': 'ব্যাটারি {pct}%-এ, আর চার্জ হচ্ছে না। চার্জার লাগান।',
  'hw.disk.title': 'ডিস্ক প্রায় ভরে গেছে',
  'hw.disk.body': '{name} {pct}% ভরা। কিছু জায়গা খালি করুন।',
  'hw.cpu.title': 'সিপিইউ অনেকক্ষণ ধরে ব্যস্ত',
  'hw.cpu.body': 'কয়েক মিনিট ধরে সিপিইউর চাপ {pct}%-এ আছে।',
  'hw.memory.title': 'মেমোরি প্রায় ভরে গেছে',
  'hw.memory.body': 'মেমোরির {pct}% ব্যবহার হচ্ছে। কিছু অ্যাপ বন্ধ করুন।',
  'hw.temp.title': 'সিপিইউ খুব গরম',
  'hw.temp.body': 'সিপিইউর তাপমাত্রা {c} °C।',
  'reminder.title': 'রিমাইন্ডার',
  'followup.title': 'কেমন হলো?',
  'followup.body': '{what}। সময় পেলে Jarvis-কে জানান কেমন হলো।',
  'commitment.shared.title': 'একটি কথা দেওয়া কাজের সময় হয়েছে',
  'commitment.shared.body': 'আপনার কথা দেওয়া একটি কাজের সময় হয়েছে। দেখতে মেমোরি খুলুন।',
  'commitment.title': 'আপনি এটা করবেন বলেছিলেন',
  'commitment.wasDue': ' এর সময় ছিল {when}।',
  'quiet.digest.title': 'নীরব সময়ে {n}টি সতর্কবার্তা',
};

let languageReader = () => 'en';

/** Main hands in how to read the interface language ('en', 'bn' or 'auto'). */
function setLanguageReader(read) {
  languageReader = typeof read === 'function' ? read : () => 'en';
}

function currentLanguage() {
  try { return languageReader() === 'bn' ? 'bn' : 'en'; } catch { return 'en'; }
}

/** The words for `key` in `language` (or the interface language), with `{name}` places filled. */
function notice(key, vars = {}, language = currentLanguage()) {
  const table = language === 'bn' ? BN : EN;
  const text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : EN[key];
  if (typeof text !== 'string') return String(key);
  return text.replace(/\{(\w+)\}/g, (whole, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole));
}

module.exports = { EN, BN, notice, setLanguageReader, currentLanguage };
