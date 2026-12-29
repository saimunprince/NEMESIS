/**
 * Quick commands: a whole line that is one of a few everyday commands is done at once, with no AI
 * (plan S1 / D13). "Volume up", "mute", "next song", "open YouTube", "what time is it", "lock the
 * screen", in English, Banglish and Bangla. The main process does the work (electron/services/quick-actions.js, through
 * `quick:run`); the time and the date are read here.
 *
 * Like the screen commands (uiCommands.ts), only a line that is nothing but the command counts:
 * "open YouTube and play the latest MKBHD video" is a request for Jarvis, not a quick command.
 */
import { assistantName } from '../i18n/name';
import { withoutCorrection } from './correction';

export type QuickCommand =
  | { kind: 'key'; id: 'volume_up' | 'volume_down' | 'mute' | 'play_pause' | 'next' | 'previous'; amount?: 'one' | 'few' | 'lot' }
  | { kind: 'site'; id: string; name: string }
  | { kind: 'app'; id: string; name: string }
  | { kind: 'time' }
  | { kind: 'date' }
  | { kind: 'lock' };

const KEY = 'jarvis-next:quick-commands';

/** On unless switched off (Settings › Interface). */
export function quickCommandsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function setQuickCommandsOn(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* not kept */
  }
}

/** Sites by id, with the words people use for them. The ids are the main process's (quick-actions.js SITES). */
const SITES: Record<string, readonly string[]> = {
  youtube: ['youtube', 'you tube', 'ইউটিউব'],
  google: ['google', 'গুগল'],
  gmail: ['gmail', 'my email', 'my mail', 'জিমেইল'],
  facebook: ['facebook', 'fb', 'ফেসবুক'],
  whatsapp: ['whatsapp', 'whatsapp web', 'হোয়াটসঅ্যাপ'],
  maps: ['google maps', 'maps', 'map', 'ম্যাপ'],
  github: ['github', 'গিটহাব'],
  chatgpt: ['chatgpt', 'chat gpt'],
  wikipedia: ['wikipedia', 'উইকিপিডিয়া'],
  netflix: ['netflix', 'নেটফ্লিক্স'],
  linkedin: ['linkedin'],
  x: ['twitter', 'x.com'],
  instagram: ['instagram', 'insta', 'ইনস্টাগ্রাম'],
};

/** Apps by id. "Settings" alone means Jarvis's own Settings (uiCommands.ts); the PC's are "windows settings". */
const APPS: Record<string, readonly string[]> = {
  notepad: ['notepad', 'note pad', 'text editor', 'নোটপ্যাড'],
  calculator: ['calculator', 'calc', 'ক্যালকুলেটর'],
  files: ['file explorer', 'explorer', 'my files', 'files', 'this pc', 'my computer', 'ফাইল এক্সপ্লোরার'],
  paint: ['paint', 'ms paint'],
  task_manager: ['task manager', 'টাস্ক ম্যানেজার'],
  settings: ['windows settings', 'pc settings', 'system settings', 'computer settings'],
  terminal: ['terminal', 'command prompt', 'cmd', 'powershell', 'টার্মিনাল'],
};

const NAMES: Record<string, string> = {
  youtube: 'YouTube', google: 'Google', gmail: 'Gmail', facebook: 'Facebook', whatsapp: 'WhatsApp', maps: 'Google Maps', github: 'GitHub',
  chatgpt: 'ChatGPT', wikipedia: 'Wikipedia', netflix: 'Netflix', linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram',
  notepad: 'Notepad', calculator: 'Calculator', files: 'File Explorer', paint: 'Paint', task_manager: 'Task Manager', settings: 'Settings', terminal: 'Terminal',
};

const tidy = (text: string) =>
  // A correction ("no, I meant volume down") is matched without its lead-in (correction.ts).
  withoutCorrection(String(text || ''))
    .toLowerCase()
    // One spelling of য়, ড়, ঢ় (a single letter or a letter with a dot), as the patterns below are written.
    .replace(/\u09DF/g, '\u09AF\u09BC').replace(/\u09DC/g, '\u09A1\u09BC').replace(/\u09DD/g, '\u09A2\u09BC')
    // A dot inside a word stays (x.com); every other mark is a space.
    .replace(/[!?।,]+|\.+(?![a-z0-9])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Polite words and the assistant's name around a command change nothing.
    .replace(/^(?:hey |ok |okay )?(?:jarvis|জার্ভিস)\b\s*/, '')
    .replace(/\s*\b(?:please|plz|pls|jarvis)$/, '')
    .replace(/^(?:please|plz|pls|প্লিজ)\s+/, '')
    .trim();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (words: readonly string[]) => words.map(escape).join('|');

// "open X" and its Banglish / Bangla forms: "X kholo", "X open koro", "X e jao", "X খোলো".
const OPEN_BEFORE = '(?:open|launch|start|go to|show me|show)';
const OPEN_AFTER = '(?:kholo|khol|khulo|khulun|open koro|open kor|open karo|chalu koro|chalao|e jao|te jao|খোলো|খুলুন|খোল|চালু করো|চালাও|ওপেন করো)';

function findTarget(line: string, table: Record<string, readonly string[]>): string | null {
  for (const [id, words] of Object.entries(table)) {
    const names = anyOf(words);
    if (new RegExp(`^${OPEN_BEFORE}\\s+(?:the\\s+)?(?:${names})(?:\\s+(?:app|site|website|page))?$`).test(line)) return id;
    if (new RegExp(`^(?:${names})(?:\\s+(?:app|site|website|page)|\\s*(?:ta|ti|টা|টি))?\\s+${OPEN_AFTER}$`).test(line)) return id;
  }
  return null;
}

const AMOUNT_LOT = '(?:a lot|lots|way|much|max|full|onek|beshi|অনেক|বেশি)';
const AMOUNT_ONE = '(?:a little|a bit|slightly|little|ektu|অল্প|একটু)';

/**
 * The line without the assistant's name in front or at the end: the chosen one ("Nova, volume
 * up"), the factory "Jarvis" and its Bangla spelling. The wake listener already drops the chosen
 * name from a spoken command; typed, it is dropped here (plans R9 / D7). Unchanged when no name is there.
 */
export function withoutName(line: string): string {
  const own = assistantName().toLowerCase();
  const names = anyOf(own === 'jarvis' ? ['jarvis', 'জার্ভিস'] : ['jarvis', 'জার্ভিস', own]);
  return line
    .replace(new RegExp(`^(?:hey |ok |okay )?(?:${names})(?=[\\s,!.]|$)[\\s,!.]*`), '')
    .replace(new RegExp(`[\\s,]+(?:${names})$`), '')
    .trim();
}

// দয়া with য় as a letter and a dot, the spelling tidy() leaves.
const POLITE = '(?:please|plz|pls|kindly|doya kore|daya kore|প্লিজ|দ\u09af\u09bcা করে)';
const POLITE_FRONT = new RegExp(`^${POLITE}(?:\\s+|$)`);
// Space, not `\b`: `\b` never matches next to a Bangla word (HS-08).
const POLITE_END = new RegExp(`(?:^|\\s+)${POLITE}$`);

/**
 * The line without the name and "please" around the command, in any order: "জার্ভিস, প্লিজ ইউটিউব
 * খোলো", "Nova, please volume up", "please mute, Nova" (HS-08, row D14). The name is withoutName's
 * (the chosen one and the factory one), never a name written here.
 */
function withoutNameOrPlease(line: string): string {
  let rest = line;
  for (let i = 0; i < 4; i += 1) {
    const next = withoutName(rest).replace(POLITE_FRONT, '').replace(POLITE_END, '').trim();
    if (next === rest) break;
    rest = next;
  }
  return rest;
}

/** The command a whole line asks for, or null when the line is for Jarvis. */
export function parseQuickCommand(text: string): QuickCommand | null {
  const line = tidy(text);
  // The line as it is first, so a chosen name that is also a command word ("Google") still works.
  const plain = withoutNameOrPlease(line);
  const found = matchLine(line) ?? matchLine(plain);
  if (found) return found;
  // Last, without the small words Bangla puts around a command ("gaan ta ektu thamao", "youtube kholo to").
  const bare = withoutFillers(plain);
  if (bare === plain) return null;
  const command = matchLine(bare);
  // "ektu volume barao" still asks for a little.
  if (command?.kind === 'key' && (command.id === 'volume_up' || command.id === 'volume_down') && command.amount === 'few' && LITTLE.test(plain)) return { ...command, amount: 'one' };
  return command;
}

// Space or the line's edge on both sides, never `\b` (it does not match next to a Bangla word).
const LITTLE = /(?:^|\s)(?:ektu|একটু)(?=\s|$)/;
const LITTLE_ALL = new RegExp(LITTLE.source, 'g');
// "to / তো" after the verb only adds weight: "youtube kholo to", "গানটা থামাও তো". The Banglish one counts
// after a Banglish verb only, so an English line that ends in "to" stays a sentence. "na / না" is left
// alone: "thamio na" means do not.
const WEIGHT_END = /\s+তো$|(?<=\s(?:kholo|khulo|khulun|koro|kor|karo|dao|thamao|thamaw|chalao|barao|baraw|komao|kamao|jao))\s+to$/;

/** The line without "ektu / একটু" and a closing "to / তো". The same line when it holds none. */
function withoutFillers(line: string): string {
  return line.replace(LITTLE_ALL, ' ').replace(/\s+/g, ' ').trim().replace(WEIGHT_END, '').trim();
}

function matchLine(line: string): QuickCommand | null {
  if (!line || line.length > 60) return null;

  // ── volume ──
  const vol = '(?:volume|sound|awaj|awaz|aoaj|আওয়াজ|ভলিউম|সাউন্ড)';
  const up = '(?:up|louder|increase|raise|barao|baraw|bariye dao|baran|বাড়াও|বাড়ান|বাড়িয়ে দাও)';
  const down = '(?:down|lower|decrease|reduce|quieter|komao|kamao|komiye dao|koman|কমাও|কমান|কমিয়ে দাও)';
  const amountOf = (s: string): 'one' | 'few' | 'lot' => (new RegExp(AMOUNT_LOT).test(s) ? 'lot' : new RegExp(AMOUNT_ONE).test(s) ? 'one' : 'few');
  const volumeRe = (dir: string) =>
    new RegExp(`^(?:(?:turn|turn the)\\s+)?${vol}(?:\\s*(?:ta|টা))?\\s+(?:${AMOUNT_LOT}\\s+|${AMOUNT_ONE}\\s+)?${dir}(?:\\s+${AMOUNT_LOT}|\\s+${AMOUNT_ONE})?$|^(?:turn it|make it)\\s+${dir}$|^(?:turn\\s+)?${dir}\\s+(?:the\\s+)?${vol}(?:\\s+${AMOUNT_LOT}|\\s+${AMOUNT_ONE})?$`);
  if (volumeRe(up).test(line) || /^(?:louder|a bit louder|turn it up)$/.test(line)) return { kind: 'key', id: 'volume_up', amount: amountOf(line) };
  if (volumeRe(down).test(line) || /^(?:quieter|a bit quieter|turn it down)$/.test(line)) return { kind: 'key', id: 'volume_down', amount: amountOf(line) };

  // ── mute ──
  // The key is a toggle and nothing tells the app whether the PC is muted now. So only "sound off"
  // presses it. "unmute", "sound on", "sound chalu koro" are not matched here: on a PC that is not
  // muted the key would mute it, the opposite of what was asked. Those lines go to Jarvis.
  if (/^(?:mute|mute (?:it|the sound|sound|volume|koro|kor|করো)|(?:sound|volume|awaj|আওয়াজ|সাউন্ড) (?:off|bondho koro|bondho|বন্ধ করো)|মিউট(?: করো)?)$/.test(line))
    return { kind: 'key', id: 'mute' };

  // ── playing ──
  const song = '(?:song|music|track|video|gaan|gan|গান|মিউজিক|ভিডিও)';
  // "the" said after the song word: "gaan ta thamao", "গানটা থামাও", "গান টা থামাও" (HS-08, row B05).
  const theSong = `${song}(?:\\s*(?:ta|ti|টা|টি))?`;
  // থামিয়ে with য় as a letter and a dot, the spelling tidy() leaves.
  const stopIt = 'thamao|thamaw|thamiye dao|bondho koro|bondho kore dao|bondho|off koro|থামাও|থামি\u09af\u09bcে দাও|বন্ধ করো|বন্ধ করে দাও|বন্ধ';
  if (new RegExp(`^(?:pause|resume|play|play pause|stop the music|(?:pause|play|resume|stop) (?:the )?${song}|${theSong} (?:${stopIt}|chalao|chalu koro|pause koro|play koro|চালাও|চালু করো)|pause koro|play koro|থামাও)$`).test(line))
    return { kind: 'key', id: 'play_pause' };
  if (new RegExp(`^(?:next|skip|next ${song}|skip (?:this )?${song}|(?:porer|পরের) (?:${theSong}|ta|টা)(?: (?:dao|chalao|দাও|চালাও))?)$`).test(line))
    return { kind: 'key', id: 'next' };
  if (new RegExp(`^(?:previous|prev|previous ${song}|last ${song}|go back a ${song}|(?:ager|আগের) (?:${theSong}|ta|টা)(?: (?:dao|chalao|দাও|চালাও))?)$`).test(line))
    return { kind: 'key', id: 'previous' };

  // ── time and date ──
  if (/^(?:what(?:'s| is)? the time(?: now)?|what time is it(?: now)?|time(?: now)?|current time|time koto|koyta baje|kotay baje|koto baje|ekhon koyta baje|ekhon koto baje|ক(?:য়)?টা বাজে|এখন ক(?:য়)?টা বাজে|সময় কত)$/.test(line))
    return { kind: 'time' };
  if (/^(?:what(?:'s| is)? (?:the )?date(?: today)?|what(?:'s| is)? today(?:'s date)?|what day is (?:it|today)|today'?s date|date|aj koto tarikh|ajke koto tarikh|aj ki bar|ajke ki bar|tarikh koto|আজ কত তারিখ|আজকে কত তারিখ|আজ কী বার|আজ কি বার)$/.test(line))
    return { kind: 'date' };

  // ── lock the PC's screen (never Jarvis's own lock: that has its own button) ──
  const pc = '(?:screen|pc|computer|laptop|স্ক্রিন|পিসি|কম্পিউটার|ল্যাপটপ)';
  if (new RegExp(`^(?:lock (?:the |my |this )?(?:screen|pc|computer|laptop)|${pc}(?:\\s*(?:ta|টা))? (?:lock|লক) (?:koro|kor|kore dao|করো|কর|করে দাও))$`).test(line))
    return { kind: 'lock' };

  // ── open ──
  const site = findTarget(line, SITES);
  if (site) return { kind: 'site', id: site, name: NAMES[site] };
  const app = findTarget(line, APPS);
  if (app) return { kind: 'app', id: app, name: NAMES[app] };
  return null;
}

/** What the command is sent to the main process as (null for the ones answered here). */
export function quickAction(command: QuickCommand): { action: 'key' | 'open_site' | 'open_app' | 'lock'; id: string; amount?: string } | null {
  if (command.kind === 'key') return { action: 'key', id: command.id, ...(command.amount ? { amount: command.amount } : null) };
  if (command.kind === 'lock') return { action: 'lock', id: 'screen' };
  if (command.kind === 'site') return { action: 'open_site', id: command.id };
  if (command.kind === 'app') return { action: 'open_app', id: command.id };
  return null;
}
