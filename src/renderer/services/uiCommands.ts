/**
 * Interface commands: one typed message for "show this screen", whoever asks.
 *
 *   the brain's `show_screen` tool (spoken or typed requests the model understood) ─┐
 *   a typed line that is nothing but a command ("open memory")                     ─┼─> sendUiCommand ─> the app shell
 *
 * The typed path needs no model and no network. It only fires when the whole line is a command,
 * so an ordinary sentence that mentions a screen still goes to Jarvis.
 */
import type { PageId } from '../components/TopBar';
import { withoutCorrection } from './correction';

// The Self page is not a screen the brain can open: its button is shown only while self-awareness is on and to the
// Owner or an Admin, and `show_screen` stays exactly as it was.
export type ScreenId = Exclude<PageId, 'self'> | 'settings' | 'home';
export type SettingsPart = 'keys' | 'brain' | 'voice' | 'safety' | 'facelock' | 'people' | 'notify' | 'startup' | 'interface' | 'gesture' | 'profile' | 'account' | 'mail' | 'home' | 'connectors' | 'billing' | 'phone' | 'about';

export const SCREENS: readonly ScreenId[] = ['home', 'visual', 'world', 'notes', 'todos', 'routines', 'memory', 'skills', 'character', 'status', 'settings'];
export const SETTINGS_PARTS: readonly SettingsPart[] = ['keys', 'brain', 'voice', 'safety', 'facelock', 'people', 'notify', 'startup', 'interface', 'gesture', 'profile', 'account', 'mail', 'home', 'connectors', 'billing', 'phone', 'about'];

export interface UiCommand {
  screen: ScreenId;
  /**
   * Only with screen "settings". `map` (the map provider) is opened by the map panel's "Open
   * Settings"; it is not one of SETTINGS_PARTS, so the show_screen tool's schema stays as it was.
   */
  part?: SettingsPart | 'map';
}

const EVENT = 'nx:ui-command';
let listeners = 0;

/** Returns false when no app shell is listening (the command went nowhere). */
export function sendUiCommand(command: UiCommand): boolean {
  if (typeof window === 'undefined' || listeners === 0) return false;
  window.dispatchEvent(new CustomEvent<UiCommand>(EVENT, { detail: command }));
  return true;
}

export function onUiCommand(fn: (command: UiCommand) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<UiCommand>).detail;
    if (detail && (SCREENS as readonly string[]).includes(detail.screen)) fn(detail);
  };
  listeners += 1;
  window.addEventListener(EVENT, handler);
  return () => {
    listeners -= 1;
    window.removeEventListener(EVENT, handler);
  };
}

// The words a user may use for each screen: English, Banglish and Bangla.
const NAMES: Record<ScreenId, readonly string[]> = {
  home: ['home', 'main screen', 'the core', 'command center', 'command centre', 'হোম'],
  visual: ['visual hub', 'visuals', 'visual', 'ভিজ্যুয়াল হাব'],
  world: ['world', 'world view', 'globe', 'map', 'দুনিয়া', 'বিশ্ব'],
  notes: ['notes', 'my notes', 'note', 'নোট', 'নোটস'],
  todos: ['to-dos', 'todos', 'to do list', 'todo list', 'to-do list', 'my to-dos', 'tasks list', 'করণীয়', 'টুডু'],
  routines: ['routines', 'my routines', 'routine', 'scheduled jobs', 'রুটিন'],
  memory: ['memory', 'memories', 'my memory', 'my memories', 'মেমোরি', 'স্মৃতি'],
  skills: ['skills', 'my skills', 'স্কিল', 'দক্ষতা'],
  character: ['character', 'persona', 'personality', 'চরিত্র'],
  status: ['status', 'system status', 'jarvis status', 'স্ট্যাটাস', 'অবস্থা'],
  settings: ['settings', 'the settings', 'preferences', 'সেটিংস'],
};

const PART_NAMES: Record<SettingsPart, readonly string[]> = {
  keys: ['keys', 'api keys', 'key'],
  brain: ['brain', 'model', 'models'],
  voice: ['voice', 'voice settings'],
  safety: ['safety', 'security', 'permissions'],
  facelock: ['face lock', 'facelock'],
  people: ['people', 'people and identity', 'identity', 'users'],
  notify: ['notifications', 'notification'],
  startup: ['startup', 'start-up'],
  interface: ['interface', 'appearance', 'visual quality'],
  gesture: ['gesture', 'gestures', 'hand gestures'],
  profile: ['profile', 'my profile'],
  account: ['account'],
  mail: ['mail', 'email', 'mail and calendar'],
  home: ['smart home', 'home assistant'],
  connectors: ['connectors', 'connections'],
  billing: ['billing', 'plan', 'subscription'],
  phone: ['phone', 'my phone'],
  about: ['about'],
};

const OPEN = /^(?:please\s+)?(?:open|show me|show|go to|take me to|bring up|display|switch to)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:page|screen|panel|tab|settings))?(?:\s+please)?$/;
const OPEN_BANGLISH = /^(.+?)\s+(?:kholo|khulo|khule dao|dekhao|dekhaw|e jao|te jao|খোলো|খুলো|দেখাও|এ যাও|তে যাও)$/;
const BACK = /^(?:go\s+)?(?:back|home|go home|close this|close it|close|main screen|fire jao|ফিরে যাও|বন্ধ করো)$/;

const find = <K extends string>(names: Record<K, readonly string[]>, word: string): K | null => {
  for (const key of Object.keys(names) as K[]) if (names[key].includes(word)) return key;
  return null;
};

/**
 * The command a typed line is, or null when it is anything else. Only whole-line matches count:
 * "open memory" is a command, "open memory of my trip and tell me about it" is a message.
 */
export function parseUiCommand(text: string): UiCommand | null {
  // A correction ("no, I meant open skills") is matched without its lead-in (correction.ts).
  const line = withoutCorrection(String(text ?? '')).toLowerCase().replace(/[.!?।]+$/u, '').replace(/\s+/g, ' ').trim();
  if (!line || line.length > 60) return null;
  if (BACK.test(line)) return { screen: 'home' };
  const settings = /^(?:please\s+)?(?:open|show|go to)\s+(?:the\s+)?(.+?)\s+settings$/.exec(line);
  if (settings) {
    const part = find(PART_NAMES, settings[1]);
    if (part) return { screen: 'settings', part };
  }
  const target = OPEN.exec(line)?.[1] ?? OPEN_BANGLISH.exec(line)?.[1];
  if (!target) return null;
  const screen = find(NAMES, target.replace(/^(?:the|my)\s+/, ''));
  return screen ? { screen } : null;
}
