import { afterEach, describe, expect, it } from 'vitest';
import { parseQuickCommand, quickAction, quickCommandsOn, setQuickCommandsOn } from './quickCommands';
import { quickReply } from './quickReply';
import { chatReducer as reduce, initialChatState } from '../state/chatMachine';

const kind = (line: string) => {
  const c = parseQuickCommand(line);
  if (!c) return null;
  return c.kind === 'key' ? `key:${c.id}${c.amount ? `:${c.amount}` : ''}` : c.kind === 'site' || c.kind === 'app' ? `${c.kind}:${c.id}` : c.kind;
};

describe('quick commands: what a whole line asks for', () => {
  it.each([
    ['volume up', 'key:volume_up:few'],
    ['Volume up please', 'key:volume_up:few'],
    ['turn the volume up', 'key:volume_up:few'],
    ['volume up a lot', 'key:volume_up:lot'],
    ['volume barao', 'key:volume_up:few'],
    ['awaj ektu barao', 'key:volume_up:one'],
    ['আওয়াজ বাড়াও', 'key:volume_up:few'],
    ['volume down', 'key:volume_down:few'],
    ['sound komao', 'key:volume_down:few'],
    ['volume ta onek komao', 'key:volume_down:lot'],
    ['ভলিউম কমাও', 'key:volume_down:few'],
    ['Jarvis, mute.', 'key:mute'],
    ['sound off', 'key:mute'],
    ['মিউট করো', 'key:mute'],
    ['pause', 'key:play_pause'],
    ['gaan thamao', 'key:play_pause'],
    ['গান থামাও', 'key:play_pause'],
    ['next song', 'key:next'],
    ['skip', 'key:next'],
    ['porer gaan dao', 'key:next'],
    ['পরের গান দাও', 'key:next'],
    ['previous song', 'key:previous'],
    ['ager gaan', 'key:previous'],
    ['what time is it?', 'time'],
    ['koyta baje', 'time'],
    ['এখন কয়টা বাজে', 'time'],
    ['এখন ক\u09dfটা বাজে', 'time'], // the same word with the single-letter য়
    ["what's the date today", 'date'],
    ['aj koto tarikh', 'date'],
    ['আজ কত তারিখ', 'date'],
    ['open youtube', 'site:youtube'],
    ['YouTube kholo', 'site:youtube'],
    ['youtube open koro', 'site:youtube'],
    ['ইউটিউব খোলো', 'site:youtube'],
    ['go to gmail', 'site:gmail'],
    ['facebook e jao', 'site:facebook'],
    ['open notepad', 'app:notepad'],
    ['calculator kholo', 'app:calculator'],
    ['open file explorer', 'app:files'],
    ['open task manager', 'app:task_manager'],
    ['open windows settings', 'app:settings'],
    ['lock the screen', 'lock'],
    ['Jarvis, lock my pc please', 'lock'],
    ['lock computer', 'lock'],
    ['screen lock koro', 'lock'],
    ['laptop ta lock kore dao', 'lock'],
    ['স্ক্রিন লক করো', 'lock'],
    ['কম্পিউটার লক করে দাও', 'lock'],
  ])('"%s" → %s', (line, want) => {
    expect(kind(line)).toBe(want);
  });

  it('leaves to Jarvis everything that is more than the command', () => {
    for (const line of [
      'open youtube and play the latest mkbhd video',
      'what time is it in London',
      'set the volume to 30 percent',
      'open settings', // Jarvis's own Settings: a screen command, not the PC's
      'open my report.docx',
      'remind me to pause the washing machine',
      'next week I have an exam',
      'how do I mute a zoom call',
      'open',
      'volume',
      '',
      'notepad e amar list ta likho',
      'lock', // alone: Jarvis's own lock or the PC's? Not a guess: Jarvis is asked
      'lock jarvis',
      'lock the screen after 10 minutes',
      'how do I lock the screen',
      'unlock the screen',
      'x'.repeat(80),
    ])
      expect(kind(line), line).toBeNull();
  });

  it('never presses the mute key for "sound on": the key is a toggle, and the PC may not be muted', () => {
    // Nothing tells the app whether the PC is muted. "sound on" on a PC that is not muted would
    // mute it, so these lines go to Jarvis, who can look before acting.
    for (const line of [
      'sound on', 'volume on', 'unmute', 'Unmute.', 'Jarvis, unmute', 'sound chalu koro', 'volume chalu koro', 'awaj chalu koro',
      'আওয়াজ চালু করো', 'সাউন্ড চালু করো', 'সাউন্ড on', 'আনমিউট', 'আনমিউট করো', 'sound ta chalu koro', 'ektu sound on',
    ])
      expect(kind(line), line).toBeNull();
    // Turning the sound off stays one key press.
    for (const line of ['mute', 'mute it', 'mute the sound', 'mute koro', 'sound off', 'volume off', 'sound bondho koro', 'awaj bondho', 'সাউন্ড বন্ধ করো', 'মিউট', 'মিউট করো'])
      expect(kind(line), line).toBe('key:mute');
  });

  it('becomes one fixed action for the main process', () => {
    expect(quickAction({ kind: 'key', id: 'volume_up', amount: 'lot' })).toEqual({ action: 'key', id: 'volume_up', amount: 'lot' });
    expect(quickAction({ kind: 'site', id: 'youtube', name: 'YouTube' })).toEqual({ action: 'open_site', id: 'youtube' });
    expect(quickAction({ kind: 'app', id: 'notepad', name: 'Notepad' })).toEqual({ action: 'open_app', id: 'notepad' });
    expect(quickAction({ kind: 'lock' })).toEqual({ action: 'lock', id: 'screen' });
    expect(quickAction({ kind: 'time' })).toBeNull();
  });
});

// HS-08 (docs/qa/HUMAN_SIMULATION_TESTS.md rows B05 and D14): the forms the engine's quick_line
// (jarvis-voice/jarvis_voice/agent_service.py) already brings to the matcher, now known to it as typed.
describe('HS-08: Banglish and Bangla ways of stopping a song, and the name with "please"', () => {
  it.each([
    'gaan ta thamao',
    'Gaan ta thamao.',
    'gan ta thamao',
    'gaan ti thamao',
    'gan bondho koro',
    'gaan ta bondho koro',
    'Gaan ta bondho kore dao',
    'gaan ta thamiye dao',
    'song ta thamao',
    'music ta bondho koro',
    'গানটা থামাও',
    'গান টা থামাও',
    'গানটি থামাও',
    'গানটা বন্ধ করো',
    'গানটা বন্ধ করে দাও',
    'গানটা থামি\u09dfে দাও', // য় as one letter
    'গানটা থামি\u09af\u09bcে দাও', // য় as a letter and a dot
    'মিউজিকটা থামাও',
    'Jarvis, gaan ta thamao',
    'জার্ভিস, গানটা থামাও',
    'প্লিজ, গানটা থামাও জার্ভিস',
    'gaan ta thamao please',
  ])('"%s" → the play/pause key', (line) => {
    expect(kind(line)).toBe('key:play_pause');
  });

  it.each([
    ['জার্ভিস, প্লিজ ইউটিউব খোলো', 'site:youtube'],
    ['জার্ভিস ইউটিউব খোলো প্লিজ', 'site:youtube'],
    ['প্লিজ ইউটিউব খোলো', 'site:youtube'],
    ['Jarvis, please open youtube', 'site:youtube'],
    ['hey jarvis volume up please', 'key:volume_up:few'],
  ])('"%s" → %s', (line, want) => {
    expect(kind(line)).toBe(want);
  });

  it('leaves to Jarvis a line about a song that is not a command', () => {
    for (const line of [
      'gaan ta bhalo',
      'gaan ta ke gaiche?',
      'gaan ta thamao keno?',
      'gaan ta kar?',
      'ei gaan ta thamao na, porer ta chalao',
      'gaan ta thamao ar volume barao',
      'gaan ta',
      'tata gaan',
      'agaan ta thamao',
      'gaanta bhalo',
      'what song is this?',
      'why did the song stop?',
      'গানটা কার?',
      'গানটা ভালো',
      'এই গানটা থামাও কেন?',
      'গানটা',
      'গানটা থামাও আর পরের গান দাও',
      'জার্ভিস, প্লিজ গানটা কার?',
      'জার্ভিস, প্লিজ',
      'প্লিজ',
      'please',
      'জার্ভিস',
    ])
      expect(kind(line), line).toBeNull();
  });
});

describe('the switch', () => {
  afterEach(() => localStorage.removeItem('jarvis-next:quick-commands'));
  it('is on until switched off, and the choice is kept', () => {
    expect(quickCommandsOn()).toBe(true);
    setQuickCommandsOn(false);
    expect(quickCommandsOn()).toBe(false);
    setQuickCommandsOn(true);
    expect(quickCommandsOn()).toBe(true);
  });
});

describe('the answer', () => {
  const at = new Date(2026, 11, 15, 9, 5);
  it('says what was done, the time and the date', () => {
    expect(quickReply({ kind: 'key', id: 'volume_up' }, { ok: true })).toBe('Volume up.');
    // A site is handed to the browser and the lock to the system: said as asked, not as done.
    expect(quickReply({ kind: 'site', id: 'youtube', name: 'YouTube' }, { ok: true })).toBe('Opening YouTube in your browser.');
    expect(quickReply({ kind: 'lock' }, { ok: true })).toBe('Locking the screen.');
    expect(quickReply({ kind: 'app', id: 'notepad', name: 'Notepad' }, { ok: true })).toBe('Opened Notepad.');
    expect(quickReply({ kind: 'time' }, { ok: true }, at)).toMatch(/^It is 9:05/);
    expect(quickReply({ kind: 'date' }, { ok: true }, at)).toMatch(/Tuesday, December 15, 2026|Tuesday 15 December 2026/);
  });
  it('never claims what did not happen', () => {
    expect(quickReply({ kind: 'app', id: 'paint', name: 'Paint' }, { ok: false, code: 'failed' })).toBe('That did not work: Paint could not be opened.');
    expect(quickReply({ kind: 'key', id: 'mute' }, { ok: false, code: 'no_keyboard' })).toBe('This PC does not let Jarvis press the media keys.');
    expect(quickReply({ kind: 'site', id: 'gmail', name: 'Gmail' }, { ok: false, code: 'locked' })).toBe('Jarvis is locked. Unlock it first.');
    expect(quickReply({ kind: 'lock' }, { ok: false, code: 'failed' })).toBe('That did not work: the screen could not be locked.');
    expect(quickReply({ kind: 'lock' }, { ok: false, code: 'unsupported' })).toBe('Jarvis cannot lock the screen on this system yet.');
  });
  it('says plainly when People\'s rules refused it, never "could not be opened"', () => {
    const gmail = { kind: 'site', id: 'gmail', name: 'Gmail' } as const;
    const said = (code: string) => quickReply(gmail, { ok: false, code });
    expect(said('prove_first')).toBe('Prove who you are first (Settings, People), then ask again.');
    expect(said('not_allowed')).toBe('The People rules do not let this person do that.');
    expect(said('speaker_unclear')).toBe('I could not tell who said that, so I did not do it.');
    expect(said('confirm_needed')).toBe('That needs a yes on screen, so I did not do it from a quick command.');
    expect(said('store_fault')).toBe('People\'s records cannot be read right now, so I did not do it.');
  });
});

describe('the chat', () => {
  it('shows the line and its answer as one turn, and starts no AI turn', () => {
    const next = reduce(initialChatState, { type: 'local-turn', id: 'q1', text: 'volume up', reply: 'Volume up.', at: 1 });
    expect(next.messages.map((m) => [m.role, m.text])).toEqual([['user', 'volume up'], ['assistant', 'Volume up.']]);
    expect(next.turn).toBe(initialChatState.turn);
    expect(next.queue).toEqual(initialChatState.queue);
  });
});

// HS-08, second round (29 Dec 2026): the same family of misses for the other commands. "টা" written onto
// the word, "একটু / ektu" and a closing "তো / to" around the command, the verb said first in English,
// "কটা বাজে", and a site named with its dot. All of these went to the AI (nothing at all with no model).
describe('HS-08 round two: the same Bangla forms for every quick command', () => {
  it.each([
    ['ইউটিউবটা খোলো', 'site:youtube'],
    ['ক্যালকুলেটরটা খোলো', 'app:calculator'],
    ['youtubeta kholo', 'site:youtube'],
    ['আওয়াজটা কমাও', 'key:volume_down:few'],
    ['ভলিউমটা বাড়াও', 'key:volume_up:few'],
    ['স্ক্রিনটা লক করো', 'lock'],
    ['পরের গানটা দাও', 'key:next'],
    ['আগের গানটা দাও', 'key:previous'],
    ['porer gaan ta dao', 'key:next'],
    ['ager gaan ta dao', 'key:previous'],
    ['porer ta dao', 'key:next'],
    ['gaanta thamao', 'key:play_pause'],
    ['gaan bondho', 'key:play_pause'],
    ['gaan ta ektu thamao', 'key:play_pause'],
    ['gaan ta thamao to', 'key:play_pause'],
    ['গানটা থামাও তো', 'key:play_pause'],
    ['youtube ta ektu kholo', 'site:youtube'],
    ['ektu youtube kholo', 'site:youtube'],
    ['youtube kholo to', 'site:youtube'],
    ['একটু ইউটিউব খোলো', 'site:youtube'],
    ['ইউটিউব খোলো একটু', 'site:youtube'],
    ['ইউটিউব খোলো তো', 'site:youtube'],
    ['জার্ভিস, দয়া করে ইউটিউব খোলো', 'site:youtube'],
    ['doya kore youtube kholo', 'site:youtube'],
    ['ektu volume barao', 'key:volume_up:one'],
    ['volume barao to', 'key:volume_up:few'],
    ['ভলিউম বাড়াও একটু', 'key:volume_up:one'],
    ['turn up the volume', 'key:volume_up:few'],
    ['turn down the volume', 'key:volume_down:few'],
    ['increase the volume', 'key:volume_up:few'],
    ['lower the volume a little', 'key:volume_down:one'],
    ['কটা বাজে', 'time'],
    ['এখন কটা বাজে?', 'time'],
    ['কয়টা বাজে', 'time'],
    ['open x.com', 'site:x'],
    ['Open YouTube.', 'site:youtube'],
  ])('"%s" → %s', (line, want) => {
    expect(kind(line)).toBe(want);
  });

  it('still leaves to Jarvis a line that says no, asks, or says more than the command', () => {
    for (const line of [
      'gaan thamao na',
      'gaan thamio na',
      'গান থামিও না',
      'youtube kholo na',
      'volume barao na',
      "don't mute",
      'volume not up',
      'unlock the screen',
      // "give it later" is not "the next song": a song word or "ta" has to follow.
      'porer dao',
      'ager dao',
      'পরের',
      // "to" closes a Banglish verb only.
      'go to',
      'open youtube to',
      'volume up to',
      'ektu',
      'একটু',
      'ektu por youtube kholo',
      'youtube kholo to keno?',
      'gaan ta ektu thamao ar volume barao',
      'turn up the volume and open youtube',
      'what is x.com',
    ]) {
      expect(kind(line), line).toBeNull();
    }
  });
});
