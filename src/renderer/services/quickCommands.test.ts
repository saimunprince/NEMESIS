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
      'x'.repeat(80),
    ])
      expect(kind(line), line).toBeNull();
  });

  it('becomes one fixed action for the main process', () => {
    expect(quickAction({ kind: 'key', id: 'volume_up', amount: 'lot' })).toEqual({ action: 'key', id: 'volume_up', amount: 'lot' });
    expect(quickAction({ kind: 'site', id: 'youtube', name: 'YouTube' })).toEqual({ action: 'open_site', id: 'youtube' });
    expect(quickAction({ kind: 'app', id: 'notepad', name: 'Notepad' })).toEqual({ action: 'open_app', id: 'notepad' });
    expect(quickAction({ kind: 'time' })).toBeNull();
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
    expect(quickReply({ kind: 'site', id: 'youtube', name: 'YouTube' }, { ok: true })).toBe('Opened YouTube.');
    expect(quickReply({ kind: 'time' }, { ok: true }, at)).toMatch(/^It is 9:05/);
    expect(quickReply({ kind: 'date' }, { ok: true }, at)).toMatch(/Tuesday, December 15, 2026|Tuesday 15 December 2026/);
  });
  it('never claims what did not happen', () => {
    expect(quickReply({ kind: 'app', id: 'paint', name: 'Paint' }, { ok: false, code: 'failed' })).toBe('That did not work: Paint could not be opened.');
    expect(quickReply({ kind: 'key', id: 'mute' }, { ok: false, code: 'no_keyboard' })).toBe('This PC does not let Jarvis press the media keys.');
    expect(quickReply({ kind: 'site', id: 'gmail', name: 'Gmail' }, { ok: false, code: 'locked' })).toBe('Jarvis is locked. Unlock it first.');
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
