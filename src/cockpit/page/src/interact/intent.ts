// "Show my mail", "ajker mail dekhao", "মেইল দেখাও": which of the cockpit's windows a short sentence asks for. English,
// Bangla, and Bangla in Latin letters. It only ever opens or closes the cockpit's own windows; everything else in the
// sentence is the core's business, so when in doubt the answer is null.
export interface Wish { what: 'open' | 'close'; id: string; /** The window is all that was asked for, so no question is left to send on. */ only: boolean }

/** The cockpit's names for its windows, and the core's ids with any prefix removed. */
const Nouns: [string, RegExp][] = [
  ['mail', /\b(e-?mails?|mails?|inbox|gmail)\b|মেইল|মেল|ইনবক্স/], ['calendar', /\b(calendars?|schedule|meetings?|appointments?)\b|ক্যালেন্ডার|মিটিং|শিডিউল/],
  ['news', /\b(news|headlines|kh?obor|khabar)\b|খবর|সংবাদ/], ['reminders', /\breminders?\b|রিমাইন্ডার/], ['routines', /\broutines?\b|রুটিন/], ['promises', /\bpromises?\b/],
  ['sketch', /\b(sketch(?:pad| board)?|drawing board|whiteboard)\b|স্কেচ/], ['scan', /\b(diagnostics?|system check)\b|ডায়াগনস্টিক/], ['problems', /\b(problems?|error list)\b|সমস্যা/], ['missions', /\bmissions?\b|মিশন/], ['goals', /\b(goals?|targets?)\b|লক্ষ্য/], ['habits', /\b(habits?)\b|অভ্যাস/], ['money', /\b(money|expenses?|spending|khoroch)\b|টাকাপয়সা|খরচ/], ['snippets', /\bsnippets?\b|তৈরি লেখা/], ['trends', /\b(trends?|disk forecast)\b|গতিধারা/], ['vault', /\b(vault|backups?)\b|ভল্ট|ব্যাকআপ/],
  ['week', /\b(my week|week(?:ly)? review|this week)\b|সপ্তাহের হিসাব|এই সপ্তাহ/], ['journal', /\b(journal|diary)\b|জার্নাল|ডায়েরি|ডায়েরি/],
  ['briefing', /\b(briefing|morning brief|my brief)\b|ব্রিফিং/], ['guards', /\b(sentinel|guards?)\b|প্রহরী/], ['focus', /\b(focus (?:window|stats|time)|my focus)\b|ফোকাস/], ['blackbox', /\bblack ?box\b|ব্ল্যাক ?বক্স/], ['letters', /\bletters?\b|চিঠি/], ['protocols', /\bprotocols\b|প্রোটোকল/], ['notes', /\b(my notes|notes?)\b|নোট(?!িশ)/], ['skills', /\bskills?\b|স্কিল/], ['characters', /\b(characters?|persona)\b|চরিত্র|ক্যারেক্টার/], ['memory', /\bmemor(?:y|ies)\b|মেমোরি/], ['workspaces', /\bworkspaces?\b|ওয়ার্কস্পেস/], ['people', /\bpeople\b/], ['status', /\b(nemesis status|self-?check)\b/], ['nemesis', /\bnemesis\b|নেমেসিস/],
  ['home', /\b(smart home|lights?|home devices)\b|বাতি|লাইট/],
  ['tasks', /\b(tasks?|to-?dos?|to do list)\b|কাজের তালিকা|টাস্ক/], ['notices', /\b(notices?|notifications?)\b|নোটিশ|নোটিফিকেশন/], ['apps', /\b(running apps?|running programs?|task manager)\b|চালু অ্যাপ/],
  ['network', /\b(network|internet speed|net speed|bandwidth)\b|নেটওয়ার্ক|ইন্টারনেট স্পিড/], ['device', /\b(this pc|my pc|pc status|pc er obostha|system status|computer status|the pc)\b|পিসির অবস্থা|এই পিসি|আমার পিসি/],
  ['files', /\b(my files|files window|file window)\b|আমার ফাইল/], ['media', /\b(volume|media window|now playing)\b|ভলিউম/], ['clipboard', /\bclipboard\b|ক্লিপবোর্ড/], ['windows', /\bopen windows\b|খোলা উইন্ডো/], ['programs', /\b(programs|my apps|installed apps)\b|প্রোগ্রাম/],
  ['clock', /\b(stop ?watch|world clock|clock)\b|স্টপওয়াচ|ঘড়ি/], ['timer', /\btimer\b|টাইমার/], ['chat', /\b(chat|chat window)\b|চ্যাট/], ['today', /\b(my day|today'?s plan|ajker plan|ajker din)\b|আজকের দিন/],
];
const Open = /\b(show|open|bring up|pull up|display|let me see|give me|dekha(?:o|w|n|te|ben)?|dekhi|kh?ol(?:o|e|un|en)?|khulo|khule|ano|niye (?:a[sy]o|esho))\b|দেখাও|দেখান|দেখি|খোলো|খুলুন|খোলেন|খুলে|আনো/;
const Close = /\b(close|hide|dismiss|put away|take away|bondho|bandho|sho?ra[ow]|soriye|shoriye)\b|বন্ধ|সরাও|সরিয়ে|লুকাও/;
const Ask = /\b(what'?s|what is|what|any|check|read|how|ki|koyta|koto|ache|ase)\b|কী|কি|কয়টা|আছে|কত/;
/** Words that make it a job for the core: sending, writing, setting, changing. */
const Work = /\b(send|write|reply|draft|delete|remove|add|create|set|make|start|book|cancel|move|turn|unsubscribe|forward|pathao|likho|muche|jog|banao|dao na|koro na|don'?t|do not|never)\b|পাঠাও|লেখো|লিখ|মুছ|যোগ|বানাও|সেট/;

/** Opening or closing something, whatever it is called: for the names a core's pages bring along. */
export function asked(text: string): { what: 'open' | 'close'; only: boolean } | null {
  const s = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}'\- ]+/gu, ' ').replace(/\s+/g, ' ').trim(), words = s ? s.split(' ').length : 0; if (!words || words > 7 || Work.test(s)) return null;
  return Close.test(s) ? { what: 'close', only: true } : Open.test(s) ? { what: 'open', only: !Ask.test(s) } : null;
}
export function wish(text: string, has: (id: string) => boolean): Wish | null {
  const s = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}'\- ]+/gu, ' ').replace(/\s+/g, ' ').replace(/^ ?(hey |ok |okay )?(jarvis|cockpit|জার্ভিস)\b ?/, '').trim(); const words = s ? s.split(' ').length : 0; if (!words || words > 10 || Work.test(s)) return null;
  const hit = Nouns.filter(([id, r]) => r.test(s) && has(id)); if (!hit.length) return null; const id = hit[0][0];
  if (Close.test(s)) return words <= 6 ? { what: 'close', id, only: true } : null;
  if (Open.test(s)) return { what: 'open', id, only: words <= 6 && !Ask.test(s) };
  return Ask.test(s) ? { what: 'open', id, only: false } : null;
}
