'use strict';
// The words of the cockpit link's windows. English and Bangla; the assistant's name goes through named().
const EN = {
  pastChat: 'This is a past chat, to read. Press + to start a new one.', gone: 'That chat is no longer there.',
  pages: { visual: 'Visual Hub', notes: 'Notes', todos: 'To-dos', routines: 'Routines', memory: 'Memory', skills: 'Skills', character: 'Character', world: 'World', status: 'Status', settings: 'Settings' },
  tasks: 'Jarvis\'s tasks', promises: 'Promises', routines: 'Run a routine', calendar: 'Calendar', mail: 'Mail', news: 'News', reminders: 'Reminders', home: 'Smart home', health: 'Jarvis status',
  locked: 'Jarvis is locked. Unlock it in its own window.', off: 'This is switched off in Jarvis.', notReady: 'Not ready yet', notConnected: 'No account is connected in Jarvis.', noHome: 'No smart home is connected in Jarvis.', ready: 'ready', starting: 'starting', stopped: 'on standby', refused: 'Not allowed for the person at the screen.', failed: 'This could not be read now.',
  none: 'Nothing here', pause: 'Pause', resume: 'Go on', stop: 'Stop', runNow: 'Run now', paused: 'paused', running: 'running', next: 'next', allDay: 'all day', noTime: 'no time set', repeats: 'repeats', everyDay: 'every day',
  engine: 'Voice engine', voice: 'Conversation', work: 'Working', open: 'Open tasks', yes: 'yes', no: 'no', on: 'on', offWord: 'off',
  confirm: 'Yes is confirmed in Jarvis\'s own window, by you.', confirmTitle: 'Confirm it in Jarvis', confirmText: 'Its window is open. Press Approve there.',
  busy: 'Another question is still being answered.', files: 'One of these files cannot be sent. Up to five, from this PC.', noWindow: 'Jarvis\'s window is not open.', noAnswer: 'Jarvis did not take the question. Is it signed in and ready?', lane: 'Jarvis is set to work-desk mode, which has no live reply. Change it in its settings.', timeout: 'The answer took too long.', wentWrong: 'No answer came.', replaced: 'A newer question took its place.',
};
const BN = {
  pastChat: 'এটা আগের চ্যাট, শুধু পড়ার জন্য। নতুন শুরু করতে + চাপুন।', gone: 'চ্যাটটা আর নেই।',
  pages: { visual: 'ভিজুয়াল হাব', notes: 'নোট', todos: 'করণীয়', routines: 'রুটিন', memory: 'মেমোরি', skills: 'দক্ষতা', character: 'চরিত্র', world: 'বিশ্ব', status: 'অবস্থা', settings: 'সেটিংস' },
  tasks: 'Jarvis-এর কাজ', promises: 'কথা দেওয়া কাজ', routines: 'রুটিন চালান', calendar: 'ক্যালেন্ডার', mail: 'মেইল', news: 'খবর', reminders: 'রিমাইন্ডার', home: 'স্মার্ট হোম', health: 'Jarvis-এর অবস্থা',
  locked: 'Jarvis লক করা আছে। তার নিজের উইন্ডোতে আনলক করুন।', off: 'এটা Jarvis-এ বন্ধ আছে।', notReady: 'এখনো তৈরি হয়নি', notConnected: 'Jarvis-এ কোনো অ্যাকাউন্ট যুক্ত নেই।', noHome: 'Jarvis-এ কোনো স্মার্ট হোম যুক্ত নেই।', ready: 'তৈরি', starting: 'চালু হচ্ছে', stopped: 'অপেক্ষায়', refused: 'এখন যিনি সামনে আছেন তার অনুমতি নেই।', failed: 'এখন পড়া গেল না।',
  none: 'এখানে কিছু নেই', pause: 'থামান', resume: 'চালিয়ে যান', stop: 'বন্ধ করুন', runNow: 'এখনই চালান', paused: 'থামানো', running: 'চলছে', next: 'পরের বার', allDay: 'সারা দিন', noTime: 'সময় ঠিক হয়নি', repeats: 'বারবার', everyDay: 'প্রতিদিন',
  engine: 'ভয়েস ইঞ্জিন', voice: 'কথোপকথন', work: 'কাজ করছে', open: 'চলমান কাজ', yes: 'হ্যাঁ', no: 'না', on: 'চালু', offWord: 'বন্ধ',
  confirm: 'হ্যাঁ বলতে হলে Jarvis-এর নিজের উইন্ডোতে আপনাকেই চাপতে হবে।', confirmTitle: 'Jarvis-এ নিশ্চিত করুন', confirmText: 'উইন্ডোটা খোলা হয়েছে। সেখানে অনুমতি দিন চাপুন।',
  busy: 'আরেকটা প্রশ্নের উত্তর এখনো চলছে।', files: 'এর একটা ফাইল পাঠানো যাচ্ছে না। এই পিসি থেকে সর্বোচ্চ পাঁচটা।', noWindow: 'Jarvis-এর উইন্ডো খোলা নেই।', noAnswer: 'Jarvis প্রশ্নটা নেয়নি। সাইন ইন করা আর তৈরি আছে তো?', lane: 'Jarvis এখন ওয়ার্ক ডেস্ক মোডে, সেখানে সরাসরি উত্তর আসে না। সেটিংসে বদলান।', timeout: 'উত্তর আসতে বেশি সময় লেগেছে।', wentWrong: 'কোনো উত্তর আসেনি।', replaced: 'নতুন একটা প্রশ্ন এর জায়গা নিয়েছে।',
};
module.exports = { EN, BN, words: (language) => (language === 'bn' ? BN : EN) };
