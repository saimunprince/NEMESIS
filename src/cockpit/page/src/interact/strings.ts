// Every word the command palette, tooltips, toasts and keyboard help show. Change wording here only; the Bangla table is below.
import { clone, registerStrings, type Widen } from '../i18n';

const EN = {
  palette: { copies: 'Enter copies it',
    placeholder: 'Open a panel, run an action, find a setting or a sound…',
    empty: 'Nothing matches that.',
    recent: 'Recent', panels: 'Panels', actions: 'Actions', settings: 'Settings', sounds: 'Sounds',
    hint: '↑↓ to choose · Enter to run · Esc to close',
    label: 'Command palette',
  },
  // what each panel entry opens
  open: {
    chat: 'Chat', today: 'Today', vitals: 'System status', cores: 'Processor cores', voice: 'Voice assistant', drives: 'Storage', links: 'Accounts', world: 'World map',
    knowledge: 'Knowledge', research: 'Research', steps: 'Task steps', system: 'System instrument', answer: 'Answer', approval: 'Approval',
    guide: 'Explainer', review: 'Controls', timer: 'Timer',
  } as Record<string, string>,
  act: {
    talk: 'Talk', type: 'Type a request', hud: 'Open or close the cockpit', deep: 'Deep focus', dim: 'Dark visor', still: 'Less motion',
    mute: 'Mute sounds', wake: 'Hear “Jarvis”', clear: 'Close all windows', 'close.top': 'Close the top window', boot: 'Play the startup again',
    listen: 'Preview: listening', speak: 'Preview: speaking', work: 'Preview: working', 'type.0': 'Typeface A, Futuristic', 'type.1': 'Typeface B, Cinematic',
    'type.2': 'Typeface C, Optical', 'eye.original': 'Eye: Jarvis’s own', 'eye.deepLook': 'Deep focus', 'layout.reset': 'Reset layout',
    'copy.said': 'Copy the last reply', settings: 'Open settings', exit: 'Quit Jarvis',
    // looks and reach (src/prefs.ts)
    'lang.toggle': 'Language: বাংলা', 'size.next': 'Text size: next step', contrast: 'High contrast on or off', holo: 'Jarvis orb or the eye', era: 'Look: 2077 or the first one',
    'theme.blue': 'Accent: Jarvis blue', 'theme.cyan': 'Accent: cyan', 'theme.gold': 'Accent: gold', 'theme.emerald': 'Accent: emerald',
    'theme.violet': 'Accent: violet', 'theme.pink': 'Accent: pink', 'theme.crimson': 'Accent: crimson', 'theme.time': 'Accent: follow the time of day',
  } as Record<string, string>,
  settingsPage: (name: string) => `Settings: ${name}`, coreAccent: (n: string) => `Accent: ${n}’s own`, coreType: (n: string) => `Typeface: ${n}’s own`,
  sound: (name: string) => `Play sound: ${name}`,
  // tooltips, after a short hover or on keyboard focus
  drive: (l: string) => `Open drive ${l}`, account: (n: string) => `Settings of ${n}`,
  tip: {
    'go.apps:cpu': 'Which apps use the processor', 'go.apps:mem': 'Which apps use the memory', 'go.world': 'Open the World page', 'go.device': 'This PC in detail', 'go.network': 'The network in detail',
    talk: 'Talk to Jarvis', 'show.chat': 'Open or close the chat', type: 'Type a request', 'show.today': 'Show or hide today’s plan', 'show.vitals': 'Show or hide system status',
    'show.drives': 'Show or hide storage', 'show.links': 'Show or hide accounts', deep: 'Deep focus', palette: 'Find a page, a window or a setting (Ctrl + K)', 'show.live:nemesis': 'All windows', 'show.live:pages': 'All pages', review: 'Controls and settings',
    hud: 'Close the cockpit', close: 'Close this window', pin: 'Keep on the desktop when the cockpit closes', clear: 'Close every window', boot: 'Play the startup again',
    listen: 'Preview the listening state', speak: 'Preview the speaking state', work: 'Preview the working state',
    'type.0': 'Change the typeface', 'type.1': 'Change the typeface', 'type.2': 'Change the typeface',
    wake: 'Listen for the wake word', still: 'Less motion everywhere', dim: 'Darken the screen behind the cockpit', mute: 'Mute every sound',
    exit: 'Quit Jarvis', approve: 'Approve', decline: 'Decline', 'show.knowledge': 'Open a sample Knowledge window', 'show.steps': 'Open a sample task',
    'show.research': 'Open a sample Research window', 'show.system': 'Open the System instrument',
  } as Record<string, string>,
  tipSound: (name: string) => `Play the “${name}” sound`,
  tipCard: 'Go to this card', tipTab: 'Show this tab',
  deepFocus: 'Deep focus, Jarvis’s own eye',
  // the small line that reports what just happened
  toast: {
    saved: 'Position saved', reset: 'Layout reset', copied: 'Copied', nothingToCopy: 'Nothing to copy yet', settingsSaved: 'Settings saved',
    online: 'Core online', offline: 'Core offline', refused: 'The core did not accept the link. Copy a new one from Jarvis and paste it under Controls, Connection.', needsCore: 'This needs the voice backend, and none is connected yet', pinned: 'Pinned: stays on the desktop', unpinned: 'Unpinned',
  },
  // the resting eye: its glance card and its ring of quick actions
  orb: { cpu: 'Processor', ram: 'Memory', hint: 'Click: cockpit · Drag: move · Right-click: menu',
    items: { hud: 'Open the cockpit', 'show.chat': 'Chat', type: 'Type a request', talk: 'Talk', 'show.today': 'Today', 'show.timer': 'Timer', settings: 'Settings', mute: 'Mute sounds', hide: 'Hide Jarvis' } as Record<string, string> },
  // the menu beside the clock (Electron's tray)
  tray: { show: 'Show or hide Jarvis', hud: 'Open or close the cockpit', settings: 'Settings', mute: 'Mute sounds', login: 'Start with the computer', screen: 'Move to the next screen', quit: 'Quit Jarvis' },
  hidden: 'Hidden. The Jarvis icon near the clock brings it back.',
  classic: 'Classic interface',
  live: {
    names: { tasks: 'Tasks', notices: 'Notices', apps: 'Running apps', network: 'Network', device: 'This PC', files: 'Files', media: 'Sound and media', clipboard: 'Clipboard', windows: 'Open windows', programs: 'Programs', layouts: 'Layouts', link: 'Connection', welcome: 'Welcome', pages: 'Everything' } as Record<string, string>, group: 'Live windows',
    open: (n: number) => `${n} open`, running: (n: number) => `${n} processes`, range: (a: number, b: number, n: number) => `${a}–${b} of ${n}`, stale: 'Core offline',
    noTasks: 'No tasks yet. Press Add and type one.', add: 'Add a task', all: 'All tasks', clearDone: 'Clear done', nothing: 'Nothing planned for today', addHint: 'What, and when? For example: Call the bank 3:30 pm',
    added: (t: string, when: string) => when ? `Added: ${t}, ${when}` : `Added: ${t}`, notAdded: 'Write what the task is', due: (t: string) => `It’s time: ${t}`, alarmOff: 'Stop', snooze: '5 more minutes',
    byCpu: 'By processor', byMemory: 'By memory', looking: 'Looking…', busiest: (n: number, p: number) => `Busiest: ${n}, ${p}%`, noReading: 'No reading available', down: 'Download', up: 'Upload', connection: 'Connection', address: 'Address', linkSpeed: 'Link speed',
    cpu: 'Processor', memory: 'Memory', computer: 'Computer', system: 'System', processor: 'Processor', uptime: 'On for', battery: 'Battery', threads: (c: string, n: number) => `${c}, ${n} threads`, time: (h: number, m: number) => h ? `${h} h ${m} min` : `${m} min`,
  },
  timer: { name: 'TIMER', pick: 'How long?', done: 'Time is up', paused: 'Paused', pause: 'Pause', go: 'Go on', more: '+5 min', stop: 'Stop', min: (n: number) => `${n} min`, ends: (at: string) => `Until ${at}`, left: 'left' },
  frame: 'Settings', closeFrame: 'Close settings',
};
type Words = Widen<typeof EN>;

const BN: Words = {
  palette: { copies: 'এন্টারে কপি হবে',
    placeholder: 'প্যানেল খুলুন, কোনো কাজ চালান, সেটিং বা শব্দ খুঁজুন…',
    empty: 'এর সঙ্গে কিছু মিলছে না।',
    recent: 'সাম্প্রতিক', panels: 'প্যানেল', actions: 'কাজ', settings: 'সেটিংস', sounds: 'শব্দ',
    hint: '↑↓ বাছাই · Enter চালাও · Esc বন্ধ',
    label: 'কমান্ড প্যালেট',
  },
  open: {
    chat: 'চ্যাট', today: 'আজ', vitals: 'সিস্টেমের অবস্থা', cores: 'প্রসেসরের কোর', voice: 'ভয়েস সহকারী', drives: 'স্টোরেজ', links: 'অ্যাকাউন্ট', world: 'বিশ্ব মানচিত্র',
    knowledge: 'জ্ঞান', research: 'গবেষণা', steps: 'কাজের ধাপ', system: 'সিস্টেম যন্ত্র', answer: 'উত্তর', approval: 'অনুমোদন',
    guide: 'ব্যাখ্যা', review: 'নিয়ন্ত্রণ', timer: 'টাইমার',
  },
  act: {
    talk: 'কথা বলুন', type: 'লিখে অনুরোধ করুন', hud: 'ককপিট খুলুন বা বন্ধ করুন', deep: 'গভীর মনোযোগ (গভীর মনোযোগ)', dim: 'গাঢ় ভাইজর', still: 'কম নড়াচড়া',
    mute: 'শব্দ বন্ধ', wake: '“Jarvis” শুনুক', clear: 'সব উইন্ডো বন্ধ', 'close.top': 'সামনের উইন্ডো বন্ধ', boot: 'শুরুর দৃশ্য আবার চালাও',
    listen: 'নমুনা: শুনছে', speak: 'নমুনা: বলছে', work: 'নমুনা: কাজ করছে', 'type.0': 'হরফ A, ভবিষ্যতের', 'type.1': 'হরফ B, সিনেমার',
    'type.2': 'হরফ C, অপটিক্যাল', 'eye.original': 'চোখ: Jarvis-র নিজের', 'eye.deepLook': 'চোখ: গভীর মনোযোগ', 'layout.reset': 'বিন্যাস আগের মতো করুন',
    'copy.said': 'শেষ উত্তর কপি করুন', settings: 'সেটিংস খুলুন', exit: 'Jarvis বন্ধ করুন',
    'lang.toggle': 'ভাষা: English', 'size.next': 'লেখার আকার: পরের ধাপ', contrast: 'উচ্চ কনট্রাস্ট চালু বা বন্ধ', era: 'চেহারা: ২০৭৭ বা আগেরটা', holo: 'জার্ভিসের অর্ব অথবা চোখ',
    'theme.blue': 'রং: Jarvis নীল', 'theme.cyan': 'রং: সায়ান', 'theme.gold': 'রং: সোনালি', 'theme.emerald': 'রং: পান্না সবুজ',
    'theme.violet': 'রং: বেগুনি', 'theme.pink': 'রং: গোলাপি', 'theme.crimson': 'রং: লাল', 'theme.time': 'রং: দিনের সময় অনুযায়ী',
  },
  settingsPage: (name: string) => `সেটিংস: ${name}`, coreAccent: (n: string) => `রং: ${n}-এর নিজের`, coreType: (n: string) => `হরফ: ${n}-এর নিজের`,
  sound: (name: string) => `শব্দ বাজাও: ${name}`,
  drive: (l: string) => `${l} ড্রাইভ খুলুন`, account: (n: string) => `${n}-এর সেটিংস`,
  tip: {
    'go.apps:cpu': 'কোন অ্যাপ প্রসেসর নিচ্ছে', 'go.apps:mem': 'কোন অ্যাপ মেমরি নিচ্ছে', 'go.world': 'বিশ্বের পাতা খুলুন', 'go.device': 'এই পিসির বিস্তারিত', 'go.network': 'নেটওয়ার্কের বিস্তারিত',
    talk: 'Jarvis-র সঙ্গে কথা বলুন', 'show.chat': 'চ্যাট খুলুন বা বন্ধ করুন', type: 'লিখে অনুরোধ করুন', 'show.today': 'আজকের পরিকল্পনা দেখান বা লুকান', 'show.vitals': 'সিস্টেমের অবস্থা দেখান বা লুকান',
    'show.drives': 'স্টোরেজ দেখান বা লুকান', 'show.links': 'অ্যাকাউন্ট দেখান বা লুকান', deep: 'গভীর মনোযোগ, গভীর মনোযোগ', palette: 'পাতা, উইন্ডো বা সেটিং খুঁজুন (Ctrl + K)', 'show.live:nemesis': 'সব উইন্ডো', 'show.live:pages': 'সব পাতা', review: 'নিয়ন্ত্রণ ও সেটিংস',
    hud: 'ককপিট বন্ধ করুন', close: 'এই উইন্ডো বন্ধ করুন', pin: 'ককপিট বন্ধ হলেও ডেস্কটপে রাখুন', clear: 'সব উইন্ডো বন্ধ করুন', boot: 'শুরুর দৃশ্য আবার চালাও',
    listen: 'শোনার অবস্থা দেখুন', speak: 'বলার অবস্থা দেখুন', work: 'কাজের অবস্থা দেখুন',
    'type.0': 'হরফ বদলান', 'type.1': 'হরফ বদলান', 'type.2': 'হরফ বদলান',
    wake: 'ডাকনাম শুনতে থাকুক', still: 'সব জায়গায় কম নড়াচড়া', dim: 'ককপিটের পেছনের পর্দা গাঢ় করুন', mute: 'সব শব্দ বন্ধ করুন',
    exit: 'Jarvis বন্ধ করুন', approve: 'অনুমোদন দিন', decline: 'না বলুন', 'show.knowledge': 'জ্ঞানের একটি নমুনা উইন্ডো খুলুন', 'show.steps': 'একটি নমুনা কাজ খুলুন',
    'show.research': 'গবেষণার একটি নমুনা উইন্ডো খুলুন', 'show.system': 'সিস্টেম যন্ত্র খুলুন',
  },
  tipSound: (name: string) => `“${name}” শব্দটি বাজাও`,
  tipCard: 'এই কার্ডে যান', tipTab: 'এই ট্যাব দেখান',
  deepFocus: 'গভীর মনোযোগ, Jarvis-র নিজের চোখ',
  toast: {
    saved: 'অবস্থান রাখা হলো', reset: 'বিন্যাস আগের মতো হলো', copied: 'কপি হয়েছে', nothingToCopy: 'এখনো কপি করার কিছু নেই', settingsSaved: 'সেটিংস রাখা হলো',
    online: 'কোর চালু', offline: 'কোর বন্ধ', refused: 'কোর লিংকটা নেয়নি। Jarvis থেকে নতুন লিংক কপি করে Controls, Connection-এ পেস্ট করুন।', needsCore: 'এর জন্য ভয়েস ব্যাকএন্ড লাগবে, এখনো কোনোটি যুক্ত নেই', pinned: 'পিন হলো, ডেস্কটপে থাকবে', unpinned: 'পিন খোলা হলো',
  },
  orb: { cpu: 'প্রসেসর', ram: 'মেমরি', hint: 'ক্লিক: ককপিট · টানুন: সরান · ডান ক্লিক: মেনু',
    items: { hud: 'ককপিট খুলুন', 'show.chat': 'চ্যাট', type: 'লিখে অনুরোধ', talk: 'কথা বলুন', 'show.today': 'আজ', 'show.timer': 'টাইমার', settings: 'সেটিংস', mute: 'শব্দ বন্ধ', hide: 'Jarvis লুকান' } },
  tray: { show: 'Jarvis দেখান বা লুকান', hud: 'ককপিট খুলুন বা বন্ধ করুন', settings: 'সেটিংস', mute: 'শব্দ বন্ধ', login: 'কম্পিউটারের সঙ্গে চালু হোক', screen: 'পরের স্ক্রিনে নিন', quit: 'Jarvis বন্ধ করুন' },
  hidden: 'লুকানো হলো। ঘড়ির পাশের Jarvis আইকনে ফিরে আসবে।',
  classic: 'ক্লাসিক ইন্টারফেস',
  live: {
    names: { tasks: 'কাজের তালিকা', notices: 'নোটিশ', apps: 'চালু অ্যাপ', network: 'নেটওয়ার্ক', device: 'এই পিসি', files: 'ফাইল', media: 'শব্দ ও মিডিয়া', clipboard: 'ক্লিপবোর্ড', windows: 'খোলা উইন্ডো', programs: 'প্রোগ্রাম', layouts: 'সাজানো', link: 'সংযোগ', welcome: 'স্বাগতম', pages: 'সবকিছু' } as Record<string, string>, group: 'লাইভ উইন্ডো',
    open: (n: number) => `${n.toLocaleString('bn-BD')}টি বাকি`, running: (n: number) => `${n.toLocaleString('bn-BD')}টি প্রসেস`, range: (a: number, b: number, n: number) => `${n.toLocaleString('bn-BD')}টির মধ্যে ${a.toLocaleString('bn-BD')}–${b.toLocaleString('bn-BD')}`, stale: 'কোর বন্ধ',
    noTasks: 'এখনো কোনো কাজ নেই। যোগ করুন চেপে লিখুন।', add: 'কাজ যোগ', all: 'সব কাজ', clearDone: 'শেষগুলো মুছুন', nothing: 'আজকের জন্য কিছু নেই', addHint: 'কী কাজ, কখন? যেমন: ব্যাংকে ফোন 3:30 pm',
    added: (t: string, when: string) => when ? `যোগ হয়েছে: ${t}, ${when}` : `যোগ হয়েছে: ${t}`, notAdded: 'কাজটি কী তা লিখুন', due: (t: string) => `সময় হয়েছে: ${t}`, alarmOff: 'থামাও', snooze: 'আর ৫ মিনিট',
    byCpu: 'প্রসেসর অনুযায়ী', byMemory: 'মেমোরি অনুযায়ী', looking: 'দেখছি…', busiest: (n: number, p: number) => `ব্যস্ততম: ${n.toLocaleString('bn-BD')}, ${p.toLocaleString('bn-BD')}%`, noReading: 'তথ্য পাওয়া যায়নি', down: 'ডাউনলোড', up: 'আপলোড', connection: 'সংযোগ', address: 'ঠিকানা', linkSpeed: 'লিংকের গতি',
    cpu: 'প্রসেসর', memory: 'মেমোরি', computer: 'কম্পিউটার', system: 'সিস্টেম', processor: 'প্রসেসর', uptime: 'চালু আছে', battery: 'ব্যাটারি', threads: (c: string, n: number) => `${c}, ${n.toLocaleString('bn-BD')} থ্রেড`, time: (h: number, m: number) => h ? `${h.toLocaleString('bn-BD')} ঘণ্টা ${m.toLocaleString('bn-BD')} মিনিট` : `${m.toLocaleString('bn-BD')} মিনিট`,
  },
  timer: { name: 'টাইমার', pick: 'কতক্ষণ?', done: 'সময় শেষ', paused: 'থামানো আছে', pause: 'থামান', go: 'চালান', more: '+৫ মিনিট', stop: 'বন্ধ', min: (n: number) => `${n.toLocaleString('bn-BD')} মিনিট`, ends: (at: string) => `${at} পর্যন্ত`, left: 'বাকি' },
  frame: 'সেটিংস', closeFrame: 'সেটিংস বন্ধ করুন',
};

export const IX: Words = clone(EN);
registerStrings(IX, EN, BN);
