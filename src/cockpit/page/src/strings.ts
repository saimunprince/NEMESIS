// Every word the cockpit shows, in one place, in English (copied from the C# source) and Bangla. Change wording here only.
// `S` is live: switching the language (i18n.setLanguage) copies the other table into it, so read S.x when drawing, not once.
// Digits are not written in Bangla here: the word setter (Words) turns 0-9 into Bangla digits while Bangla is on.
import { type Widen, clone, registerStrings } from './i18n';

const pad2 = (n: number) => (n < 10 ? '0' : '') + n;
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const EN_DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EN_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BN_DAYS = ['রবিবার', 'সোমবার', 'মঙ্গলবার', 'বুধবার', 'বৃহস্পতিবার', 'শুক্রবার', 'শনিবার'];
const BN_MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
const BN_DAYS_SHORT = ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহস্পতি', 'শুক্র', 'শনি'];
const BN_MONTHS_SHORT = ['জানু', 'ফেব্রু', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টে', 'অক্টো', 'নভে', 'ডিসে'];
/** The part of the day, as a Bangla clock says it. */
const bnPart = (h: number) => (h >= 4 && h < 6 ? 'ভোর' : h >= 6 && h < 12 ? 'সকাল' : h >= 12 && h < 15 ? 'দুপুর' : h >= 15 && h < 18 ? 'বিকেল' : h >= 18 && h < 20 ? 'সন্ধ্যা' : 'রাত');

const EN = {
  name: 'Jarvis',
  days: EN_DAYS, daysShort: EN_DAYS_SHORT, months: EN_MONTHS, monthsShort: EN_MONTHS_SHORT,
  /** The crown's clock: "3:21 PM". */
  clock: (d: Date) => `${d.getHours() % 12 || 12}:${pad2(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`,
  /** Under the clock: "Sunday, 27 December". */
  date: (d: Date) => `${EN_DAYS[d.getDay()]}, ${d.getDate()} ${EN_MONTHS[d.getMonth()]}`,
  /** Today's timeline: "3 pm" ("h tt" in the invariant culture, lower-cased). */
  hour: (d: Date) => `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12} ${d.getHours() < 12 ? 'am' : 'pm'}`,
  /** Today's title row: "Sun 27 Dec" ("ddd d MMM"). */
  day: (d: Date) => `${EN_DAYS_SHORT[d.getDay()]} ${d.getDate()} ${EN_MONTHS_SHORT[d.getMonth()]}`,

  // chips beside the clock
  voiceOff: 'Voice off', micOpen: 'Microphone open', micClosed: 'Microphone closed', sayWake: 'Say “Jarvis”',
  battery: (n: number) => `Battery ${n}%`, coreConnected: 'Core connected', coreNotRunning: 'Core not running',

  dock: { talk: 'Talk', type: 'Type', today: 'Today', system: 'System', storage: 'Storage', accounts: 'Accounts', deepLook: 'Deep focus', deepFocus: 'Deep focus', controls: 'Controls', close: 'Close' },
  panel: { system: 'System', cores: 'Processor cores', storage: 'Storage', voice: 'Voice', accounts: 'Accounts', world: 'World' },
  head: { system: 'SYSTEM STATUS', cores: 'PROCESSOR CORES', storage: 'STORAGE', voice: 'VOICE ASSISTANT', accounts: 'ACCOUNTS', world: 'WORLD' }, utc: (t: string) => `UTC ${t}`,
  vitals: { cpu: 'Processor', ram: 'Memory', gpu: 'Graphics', drive: (l: string) => `Drive ${l}` },
  free: 'free', freeOf: (a: string, b: string) => `${a} free of ${b}`, down: 'Down', up: 'Up',
  threads: (n: number) => `${n} threads`,
  coresNote: 'Height: load, depth: time',
  voice: { ready: 'Ready', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', preview: 'Preview, not real sound' },
  voiceNoteWake: 'Say “Jarvis”, or press Ctrl+Alt+V',
  voiceNoteKeys: (typeKey: string) => 'Ctrl+Alt+V to talk, ' + (typeKey === 'Type' ? 'or press Type' : typeKey + ' to type'),
  connectedOf: (on: number, all: number) => `${on} of ${all} connected`,
  connectNow: 'Connect', chatWord: 'Chat', accountsOff: 'Connect Jarvis to see your accounts here.', deskNote: 'The work desk takes typed jobs only. Type the job, or switch to voice to talk.', toVoice: 'Use voice', voiceNoteOff: 'Connect Jarvis to talk. Chat already opens windows and adds tasks.', lastSaid: (t: string) => `Last: “${t}”`, lastKnown: 'Last known',
  coreNotReported: 'The core hasn\'t reported yet.', connected: 'Connected', notSetUp: 'Not set up',
  demoData: 'Demo data', preview: 'Preview', pointerName: 'Jarvis',
  /** The Accounts panel's names for the connectors it knows. */
  links: { calendar: 'Calendar', drive: 'Drive', github: 'GitHub', gmail: 'Gmail', phone: 'Phone', sheets: 'Sheets', youtube: 'YouTube' } as Record<string, string>,
  /** What state an account or the core is in, where its own word is a plain one. */
  linkStates: { standby: 'standby', off: 'off', starting: 'starting', stopping: 'stopping', error: 'needs a look', failed: 'needs a look', unknown: 'unknown' } as Record<string, string>,
  /** The labels on the frame the pointer demonstration draws. */
  marks: { window: 'Window in front', address: 'Address', channel: 'Channel', newest: 'Newest upload' },
  demoPictureCredit: 'Picture: a spinning wheel, drawn for this demo',

  // captions and the type bar
  typeHint: 'Type what you need. Enter sends it, Esc closes.',
  typeLabel: 'Type a request',
  coreDidntStart: 'The core didn\'t start, so nothing here is live.',
  coreNotRunningCantDo: 'My core isn\'t running, so I can\'t do that yet.',
  didntReach: 'That didn\'t reach my core. Please try again.',
  coreNotConnected: 'the core isn\'t connected',
  demoHeard: 'Jarvis, what\'s left to do today?',
  demoSaid: 'Two things. Finish the script first, then film it before the light goes.',
  graphicsFailed: 'This computer cannot start WebGL2, which Jarvis needs to draw.', graphicsLost: 'The graphics driver stopped several times. Close Jarvis and start it again.',

  // the frame-time meter (Ctrl+Alt+F)
  perf: {
    fps: 'fps  ', frame: 'frame', work: 'js   ', gpu: 'gpu  ', lens: 'lens', long: 'long frames', draws: 'draws', scale: 'scale', heap: 'heap', frames: 'samples',
    mode: { full: 'full rate', half: 'half rate, idle', asleep: 'asleep, nothing moves', hidden: 'paused, hidden' },
  },
  /** What screen readers hear (the hidden live region). */
  a11y: { opened: (name: string) => `${name} opened.`, you: 'You', cockpit: 'Jarvis', region: 'Jarvis announcements' },

  /** The words kept inside the panel kinds (Kinds.cs). */
  kinds: {
    answer: { name: 'Answer', head: 'Answer' },
    approval: { name: 'Approval', head: 'Needs your approval', approve: 'Approve', decline: 'Decline', orSay: 'or say yes or no' },
    review: {
      name: 'Controls', tabs: { windows: 'Windows', look: 'Look', sound: 'Sound', system: 'System' },
      arrange: 'Arrange', layouts: 'My layouts', side: 'Side by side', reset: 'Reset layout', follow: 'Follow my screen', next: 'Other screen', hold: 'Hold to talk',
      show: 'Show a window', states: 'Preview its states', typography: 'Typography', sounds: 'Sounds', voice: 'Voice and app',
      today: 'Today', knowledge: 'Knowledge', task: 'Task', research: 'Research', system: 'System', closeAll: 'Close all', showAll: 'Show all',
      startup: 'Startup', listening: 'Listening', speaking: 'Speaking', working: 'Working', deepFocus: 'Deep focus', deepLook: 'Deep focus',
      type0: 'A  Futuristic', type1: 'B  Cinematic', type2: 'C  Optical', deepen: 'Deepen',
      wake: 'Hear “Jarvis”', still: 'Less motion', dim: 'Dark visor', mute: 'Mute', exit: 'Quit Jarvis',
      accent: 'Accent colour', reach: 'Reading',
      accents: { core: 'Jarvis', blue: 'Jarvis blue', cyan: 'Cyan', gold: 'Gold', emerald: 'Emerald', violet: 'Violet', pink: 'Pink', crimson: 'Crimson', time: 'Time of day' } as Record<string, string>,
      /** The button that switches language is labelled in the language it switches to. */
      language: 'বাংলা', size: (n: number) => `Text ${n}%`, contrast: 'High contrast', holo: 'Hologram', settings: 'Settings',
      /** Sound names; anything not listed is shown capitalised. */
      soundNames: {} as Record<string, string>,
    },
    steps: { name: 'Computer task', done: 'Done', failed: 'Stopped at a problem', stopped: 'Stopped', demo: 'Computer task', working: 'Working on it' },
    today: { name: 'Today', heading: 'Today' },
    knowledge: { name: 'Knowledge', head: 'Knowledge', weather: 'Weather' },
    guide: { name: 'Explainer' },
    system: { name: 'System', cpu: 'Processor', gpu: 'Graphics', ram: 'Memory', heat: 'GPU heat' },
    research: { name: 'Research', agree: (good: number, all: number) => `${good} of ${all} sources agree` },
  },

  /** Sample contents for the windows without a core (always marked "Demo data"). */
  demo: {
    today: {
      items: [['Finish the script for “iPhone 18 review”', '3 – 5 pm', 'The hook and the battery section are still open.'], ['Film the b-roll', '5:30 pm', 'Daylight ends at 5:50.'], ['Reply to the sponsor', 'by 8 pm', 'They asked for a rate on Tuesday.']] as [string, string, string][],
      marks: ['Finish the script', 'Film the b-roll', 'Reply to the sponsor'],
    },
    knowledge: {
      title: 'Mahatma Gandhi', line: 'Leader of India\'s independence movement',
      facts: [['Born', '2 October 1869, Porbandar'], ['Died', '30 January 1948, New Delhi'], ['Known for', 'Nonviolent resistance'], ['हिन्दी', 'मोहनदास करमचंद गांधी']] as [string, string][],
      source: 'Text: Wikipedia', credit: 'Photo: public domain, Wikimedia Commons',
    },
    research: {
      question: 'Does the new phone slow down?', finding: 'It slows by about a fifth after ten minutes of 4K recording. Short clips are unaffected.',
      from: [['Lab test', 'Frame rate drops after 10 minutes at 25 °C'], ['Owner forum', 'Says it never slows; no test given'], ['Maker\'s notes', 'Thermal limit applies above 4K 60']] as [string, string][],
    },
    steps: { title: 'Play the latest video', items: ['Open Chrome', 'Go to YouTube', 'Find the channel', 'Start the newest upload'] },
    answer: { title: 'Two things. Finish the script first, then film it before the light goes.', body: 'The hook and the battery section are still open.\nDaylight ends at 5:50.\nThey asked for a rate on Tuesday.' },
    approval: { ask: 'Send an email to the sponsor?', detail: 'This can\'t be undone, so it needs your approval every time.' },
    guide: {
      title: 'How a panel arrives', line: 'A rail flies out from the eye, glass runs out of it, then the contents come',
      tabs: [
        ['Overview', [['Rail', 'Locks at its outer side first'], ['Glass', 'Runs out of the rail'], ['', 'Only after the glass has settled do the words arrive, each a little later than the one above it, so the eye can follow them down.']]],
        ['Timing', [['Lock', 'From cues.json, panel.lock'], ['Glass', 'From cues.json, panel.glass']]],
      ] as [string, [string, string][]][],
      source: 'Sample, not from Jarvis',
    },
  },
  // sounds.html, the page for listening to every sound
  soundsPage: { title: 'Jarvis sounds', intro: 'Every sound the cockpit plays. Jarvis is the set in use; Jarvis is the old set, kept as a fallback.', jarvis: 'Jarvis', cockpit: 'Jarvis', all: 'Play all (Jarvis)', stop: 'Stop', none: 'not in this set',
    live: 'Living bed', liveIntro: 'The soft sound that follows what the cockpit is doing. Pick a state, then move the voice and load sliders.',
    liveStates: { off: 'Off', ambient: 'Calm', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', deep: 'Deep focus', rest: 'Resting' },
    busy: 'Task running', voice: 'Voice level', load: 'System load', ambientVolume: 'Ambient volume', lessMotion: 'Less motion' },
};
type Strings = Widen<typeof EN>;

const BN: Strings = {
  name: 'Jarvis',
  days: BN_DAYS, daysShort: BN_DAYS_SHORT, months: BN_MONTHS, monthsShort: BN_MONTHS_SHORT,
  clock: (d: Date) => `${bnPart(d.getHours())} ${d.getHours() % 12 || 12}:${pad2(d.getMinutes())}`,
  date: (d: Date) => `${BN_DAYS[d.getDay()]}, ${d.getDate()} ${BN_MONTHS[d.getMonth()]}`,
  hour: (d: Date) => `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12}টা`,
  day: (d: Date) => `${BN_DAYS_SHORT[d.getDay()]}, ${d.getDate()} ${BN_MONTHS_SHORT[d.getMonth()]}`,

  voiceOff: 'ভয়েস বন্ধ', micOpen: 'মাইক্রোফোন চালু', micClosed: 'মাইক্রোফোন বন্ধ', sayWake: 'বলুন “Jarvis”',
  battery: (n: number) => `ব্যাটারি ${n}%`, coreConnected: 'কোর যুক্ত', coreNotRunning: 'কোর চলছে না',

  dock: { talk: 'কথা', type: 'লিখুন', today: 'আজ', system: 'সিস্টেম', storage: 'স্টোরেজ', accounts: 'অ্যাকাউন্ট', deepLook: 'গভীর মনোযোগ', deepFocus: 'গভীর মনোযোগ', controls: 'কন্ট্রোল', close: 'বন্ধ' },
  panel: { system: 'সিস্টেম', cores: 'প্রসেসরের কোর', storage: 'স্টোরেজ', voice: 'ভয়েস', accounts: 'অ্যাকাউন্ট', world: 'বিশ্ব' },
  head: { system: 'সিস্টেমের অবস্থা', cores: 'প্রসেসরের কোর', storage: 'স্টোরেজ', voice: 'ভয়েস সহকারী', accounts: 'অ্যাকাউন্ট', world: 'বিশ্ব' }, utc: (t: string) => `UTC ${t}`,
  vitals: { cpu: 'প্রসেসর', ram: 'মেমরি', gpu: 'গ্রাফিক্স', drive: (l: string) => `ড্রাইভ ${l}` },
  free: 'খালি', freeOf: (a: string, b: string) => `${b}-এর ${a} খালি`, down: 'ডাউন', up: 'আপ',
  threads: (n: number) => `${n}টি থ্রেড`,
  coresNote: 'উচ্চতা: চাপ, গভীরতা: সময়',
  voice: { ready: 'প্রস্তুত', listening: 'শুনছি', thinking: 'ভাবছি', speaking: 'বলছি', preview: 'প্রিভিউ, আসল শব্দ নয়' },
  voiceNoteWake: 'বলুন “Jarvis”, অথবা Ctrl+Alt+V চাপুন',
  voiceNoteKeys: (typeKey: string) => 'কথা বলতে Ctrl+Alt+V, ' + (typeKey === 'Type' ? 'লিখতে “লিখুন” চাপুন' : 'লিখতে ' + typeKey),
  connectedOf: (on: number, all: number) => `${all}টির মধ্যে ${on}টি যুক্ত`,
  connectNow: 'যুক্ত করুন', chatWord: 'চ্যাট', accountsOff: 'অ্যাকাউন্ট দেখতে Jarvis যুক্ত করুন।', deskNote: 'ওয়ার্ক ডেস্ক শুধু লেখা কাজ নেয়। কাজটা লিখুন, অথবা কথা বলতে ভয়েসে যান।', toVoice: 'ভয়েস চালু', voiceNoteOff: 'কথা বলতে Jarvis যুক্ত করুন। চ্যাটে উইন্ডো খোলা ও কাজ যোগ এখনই চলে।', lastSaid: (t: string) => `শেষ কথা: “${t}”`, lastKnown: 'শেষ জানা অবস্থা',
  coreNotReported: 'কোর এখনো কিছু জানায়নি।', connected: 'যুক্ত', notSetUp: 'সেট আপ হয়নি',
  demoData: 'নমুনা তথ্য', preview: 'প্রিভিউ', pointerName: 'Jarvis',
  links: { calendar: 'ক্যালেন্ডার', drive: 'ড্রাইভ', github: 'GitHub', gmail: 'Gmail', phone: 'ফোন', sheets: 'শিটস', youtube: 'YouTube' },
  linkStates: { standby: 'স্ট্যান্ডবাই', off: 'বন্ধ', starting: 'চালু হচ্ছে', stopping: 'বন্ধ হচ্ছে', error: 'দেখা দরকার', failed: 'দেখা দরকার', unknown: 'জানা নেই' },
  marks: { window: 'সামনের উইন্ডো', address: 'ঠিকানা', channel: 'চ্যানেল', newest: 'নতুন আপলোড' },
  demoPictureCredit: 'ছবি: একটি চরকা, এই ডেমোর জন্য আঁকা',

  typeHint: 'যা দরকার লিখুন। Enter দিলে যাবে, Esc দিলে বন্ধ।',
  typeLabel: 'অনুরোধ লিখুন',
  coreDidntStart: 'কোর চালু হয়নি, তাই এখানে কিছুই লাইভ নয়।',
  coreNotRunningCantDo: 'আমার কোর চলছে না, তাই এটা এখনো করতে পারছি না।',
  didntReach: 'এটা আমার কোর পর্যন্ত পৌঁছায়নি। আবার চেষ্টা করুন।',
  coreNotConnected: 'কোর যুক্ত নেই',
  demoHeard: 'Jarvis, আজ আর কী কী বাকি?',
  demoSaid: 'দুটো কাজ। আগে স্ক্রিপ্টটা শেষ করুন, তারপর আলো থাকতে থাকতে শুট করে ফেলুন।',
  graphicsLost: 'গ্রাফিক্স ড্রাইভার কয়েকবার থেমে গেছে। Jarvis বন্ধ করে আবার চালু করুন।', graphicsFailed: 'এই কম্পিউটারে WebGL2 চালু হচ্ছে না, অথচ Jarvis-র আঁকার জন্য সেটা লাগে।',

  a11y: { opened: (name: string) => `${name} খোলা হয়েছে।`, you: 'আপনি', cockpit: 'Jarvis', region: 'Jarvis-র ঘোষণা' },

  kinds: {
    answer: { name: 'উত্তর', head: 'উত্তর' },
    approval: { name: 'অনুমোদন', head: 'আপনার অনুমোদন লাগবে', approve: 'অনুমোদন', decline: 'না', orSay: 'অথবা হ্যাঁ বা না বলুন' },
    review: {
      name: 'কন্ট্রোল', tabs: { windows: 'উইন্ডো', look: 'চেহারা', sound: 'শব্দ', system: 'সিস্টেম' },
      arrange: 'সাজানো', layouts: 'আমার সাজানো', side: 'পাশাপাশি', reset: 'আগের মতো', follow: 'আমার স্ক্রিনে থাকুক', next: 'অন্য স্ক্রিন', hold: 'চেপে ধরে কথা',
      show: 'একটি উইন্ডো দেখান', states: 'অবস্থাগুলো দেখুন', typography: 'অক্ষরের ধরন', sounds: 'শব্দ', voice: 'ভয়েস ও অ্যাপ',
      today: 'আজ', knowledge: 'জ্ঞান', task: 'কাজ', research: 'গবেষণা', system: 'সিস্টেম', closeAll: 'সব বন্ধ', showAll: 'সব দেখান',
      startup: 'চালু হওয়া', listening: 'শোনা', speaking: 'বলা', working: 'কাজ চলছে', deepFocus: 'গভীর মনোযোগ', deepLook: 'গভীর মনোযোগ',
      type0: 'A  ভবিষ্যৎ', type1: 'B  সিনেমা', type2: 'C  আলোক', deepen: 'গভীরে',
      wake: '“Jarvis” শুনুক', still: 'কম নড়াচড়া', dim: 'গাঢ় ভাইজর', mute: 'নীরব', exit: 'Jarvis বন্ধ',
      accent: 'রং', reach: 'পড়া',
      accents: { core: 'Jarvis', blue: 'Jarvis নীল', cyan: 'সায়ান', gold: 'সোনালি', emerald: 'পান্না', violet: 'বেগুনি', pink: 'গোলাপি', crimson: 'লাল', time: 'দিনের সময়' },
      language: 'English', size: (n: number) => `লেখা ${n}%`, contrast: 'উচ্চ কনট্রাস্ট', holo: 'হলোগ্রাম', settings: 'সেটিংস',
      soundNames: {
        activate: 'সক্রিয়', cursor: 'কার্সর', dismiss: 'সরানো', done: 'শেষ', lattice: 'জালি', listen: 'শোনা', panel: 'প্যানেল', relax: 'বিশ্রাম',
        research: 'গবেষণা', reveal: 'প্রকাশ', shutdown: 'বন্ধ হওয়া', startup: 'চালু হওয়া', task: 'কাজ', tick: 'টিক', wake: 'জাগা', warning: 'সতর্কতা',
      },
    },
    steps: { name: 'কম্পিউটারের কাজ', done: 'শেষ', failed: 'একটা সমস্যায় থেমেছে', stopped: 'থেমেছে', demo: 'কম্পিউটারের কাজ', working: 'কাজ চলছে' },
    today: { name: 'আজ', heading: 'আজ' },
    knowledge: { name: 'জ্ঞান', head: 'জ্ঞান', weather: 'আবহাওয়া' },
    guide: { name: 'ব্যাখ্যা' },
    system: { name: 'সিস্টেম', cpu: 'প্রসেসর', gpu: 'গ্রাফিক্স', ram: 'মেমরি', heat: 'GPU-র তাপ' },
    research: { name: 'গবেষণা', agree: (good: number, all: number) => `${all}টি সূত্রের ${good}টি একমত` },
  },

  demo: {
    today: {
      items: [['“iPhone 18 রিভিউ”-এর স্ক্রিপ্ট শেষ করা', 'বিকেল ৩ – ৫টা', 'হুক আর ব্যাটারির অংশটা এখনো বাকি।'], ['বি-রোল শুট করা', 'বিকেল ৫:৩০', 'দিনের আলো থাকবে ৫:৫০ পর্যন্ত।'], ['স্পনসরকে উত্তর দেওয়া', 'রাত ৮টার মধ্যে', 'মঙ্গলবার ওরা রেট জানতে চেয়েছিল।']],
      marks: ['স্ক্রিপ্ট শেষ করা', 'বি-রোল শুট', 'স্পনসরকে উত্তর'],
    },
    knowledge: {
      title: 'মহাত্মা গান্ধী', line: 'ভারতের স্বাধীনতা আন্দোলনের নেতা',
      facts: [['জন্ম', '২ অক্টোবর ১৮৬৯, পোরবন্দর'], ['মৃত্যু', '৩০ জানুয়ারি ১৯৪৮, নয়াদিল্লি'], ['পরিচিতি', 'অহিংস প্রতিরোধ'], ['हिन्दी', 'मोहनदास करमचंद गांधी']],
      source: 'লেখা: উইকিপিডিয়া', credit: 'ছবি: পাবলিক ডোমেইন, উইকিমিডিয়া কমন্স',
    },
    research: {
      question: 'নতুন ফোনটা কি ধীর হয়ে যায়?', finding: 'টানা দশ মিনিট 4K রেকর্ডিংয়ের পর প্রায় এক-পঞ্চমাংশ ধীর হয়। ছোট ক্লিপে কোনো প্রভাব নেই।',
      from: [['ল্যাব টেস্ট', '২৫ °সে-তে ১০ মিনিট পর ফ্রেম রেট কমে'], ['মালিকদের ফোরাম', 'বলছে কখনো ধীর হয় না; কোনো পরীক্ষা নেই'], ['নির্মাতার নোট', '4K 60-এর ওপরে তাপের সীমা খাটে']],
    },
    steps: { title: 'সর্বশেষ ভিডিওটি চালানো', items: ['Chrome খোলা', 'YouTube-এ যাওয়া', 'চ্যানেলটি খোঁজা', 'নতুন আপলোডটি চালানো'] },
    answer: { title: 'দুটো কাজ। আগে স্ক্রিপ্টটা শেষ করুন, তারপর আলো থাকতে থাকতে শুট করে ফেলুন।', body: 'হুক আর ব্যাটারির অংশটা এখনো বাকি।\nদিনের আলো থাকবে ৫:৫০ পর্যন্ত।\nমঙ্গলবার ওরা রেট জানতে চেয়েছিল।' },
    approval: { ask: 'স্পনসরকে একটা ইমেইল পাঠাব?', detail: 'এটা আর ফেরানো যায় না, তাই প্রতিবার আপনার অনুমোদন লাগে।' },
    guide: {
      title: 'একটা প্যানেল কীভাবে আসে', line: 'চোখ থেকে একটা রেল ছুটে আসে, তা থেকে কাচ বেরোয়, তারপর ভেতরের লেখা আসে',
      tabs: [
        ['সারসংক্ষেপ', [['রেল', 'আগে বাইরের দিকে আটকে যায়'], ['কাচ', 'রেল থেকে বেরিয়ে আসে'], ['', 'কাচ থিতু হওয়ার পরেই লেখা আসে, প্রতিটি তার ওপরেরটার একটু পরে, যাতে চোখ নিচের দিকে অনুসরণ করতে পারে।']]],
        ['সময়', [['লক', 'cues.json থেকে, panel.lock'], ['কাচ', 'cues.json থেকে, panel.glass']]],
      ],
      source: 'নমুনা, Jarvis থেকে নয়',
    },
  },
  soundsPage: { title: 'Jarvis-র শব্দ', intro: 'ককপিট যত শব্দ বাজায়, সব এখানে। এখন চালু আছে Jarvis সেট; Jarvis পুরোনো সেট, দরকারে ব্যবহারের জন্য রাখা।', jarvis: 'Jarvis', cockpit: 'Jarvis', all: 'সব বাজাও (Jarvis)', stop: 'থামাও', none: 'এই সেটে নেই',
    live: 'জীবন্ত আবহ', liveIntro: 'ককপিট যা করছে তার সঙ্গে বদলানো নরম শব্দ। একটি অবস্থা বাছুন, তারপর কণ্ঠ আর চাপের স্লাইডার সরান।',
    liveStates: { off: 'বন্ধ', ambient: 'শান্ত', listening: 'শুনছে', thinking: 'ভাবছে', speaking: 'বলছে', deep: 'গভীর মনোযোগ', rest: 'বিশ্রাম' },
    busy: 'কাজ চলছে', voice: 'কণ্ঠের মাত্রা', load: 'সিস্টেমের চাপ', ambientVolume: 'আবহের ভলিউম', lessMotion: 'কম নড়াচড়া' },
  perf: {
    fps: 'fps  ', frame: 'ফ্রেম', work: 'js   ', gpu: 'gpu  ', lens: 'লেন্স', long: 'দেরি হওয়া ফ্রেম', draws: 'ড্র', scale: 'স্কেল', heap: 'হিপ', frames: 'নমুনা',
    mode: { full: 'পূর্ণ গতি', half: 'অর্ধেক গতি, স্থির', asleep: 'ঘুমিয়ে, কিছু নড়ছে না', hidden: 'থেমে আছে, লুকানো' },
  },
};

export const S: Strings = clone(EN as Strings);
registerStrings(S, EN as Strings, BN);
