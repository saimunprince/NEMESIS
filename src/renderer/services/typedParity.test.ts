/**
 * Plan D7, "typing as good as voice": a typed line does what the same spoken line does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachInterpreter, interpreterState, reportInterpreter, resetInterpreterForTests, stopInterpreterIfAsked, wantsInterpreterStop } from './interpreter';
import { parseQuickCommand, withoutName } from './quickCommands';
import { setAssistantName } from '../i18n/name';
import { chatReducer, initialChatState, type ChatAction } from '../state/chatMachine';
import { onScreenWork } from '../state/coreState';

afterEach(() => {
  resetInterpreterForTests();
  setAssistantName('Jarvis');
});

describe('typed "stop translating" (the engine checks the spoken one: interpreter.py wants_stop)', () => {
  it('knows the same lines as the engine', () => {
    // The engine's own cases (jarvis-voice/tests/test_interpreter.py).
    for (const line of ['stop translating', 'Stop the translation.', 'interpreter off', 'Jarvis, stop interpreting!', 'turn off interpreter mode', 'অনুবাদ বন্ধ করো', 'অনুবাদ থামাও।', 'anubad bondho koro'])
      expect(wantsInterpreterStop(line), line).toBe(true);
    for (const line of ['can you translate the menu', 'I will stop translating tomorrow, he said', 'translation is hard', 'আমি অনুবাদ করতে ভালোবাসি', ''])
      expect(wantsInterpreterStop(line), line).toBe(false);
  });

  it('switches the interpreter off when it is on, and only then', async () => {
    const setInterpreter = vi.fn(async (on: boolean) => ({ ok: true, on }));
    attachInterpreter({ setInterpreter });
    expect(stopInterpreterIfAsked('stop translating')).toBe(false); // off: the line goes on to Jarvis
    reportInterpreter(true);
    expect(stopInterpreterIfAsked('can you translate the menu')).toBe(false);
    expect(stopInterpreterIfAsked('stop translating')).toBe(true);
    await vi.waitFor(() => expect(interpreterState().on).toBe(false));
    expect(setInterpreter).toHaveBeenCalledWith(false);
  });
});

describe("the assistant's name in front of a typed quick command", () => {
  const kind = (line: string) => {
    const c = parseQuickCommand(line);
    return c ? (c.kind === 'key' ? c.id : c.kind === 'site' || c.kind === 'app' ? `${c.kind}:${c.id}` : c.kind) : null;
  };

  it('drops the Bangla spelling of Jarvis too', () => {
    expect(kind('জার্ভিস, মিউট করো')).toBe('mute');
    expect(kind('Jarvis, mute.')).toBe('mute');
  });

  it('drops a chosen name, in front or at the end, as the wake listener does for a spoken command', () => {
    setAssistantName('Nova');
    expect(kind('Nova, volume up')).toBe('volume_up');
    expect(kind('hey nova next song')).toBe('next');
    expect(kind('what time is it, Nova?')).toBe('time');
    expect(kind('Jarvis, mute')).toBe('mute');
    expect(kind('Nova')).toBeNull();
    expect(kind('Nova, tell me a joke')).toBeNull();
    expect(withoutName('novak volume up')).toBe('novak volume up');
  });

  it('drops a chosen name with "please" around it, in either order (HS-08)', () => {
    setAssistantName('Nova');
    expect(kind('Nova, please gaan ta thamao')).toBe('play_pause');
    expect(kind('please mute, Nova')).toBe('mute');
    expect(kind('Nova please')).toBeNull();
    expect(kind('Nova, please tell me about this song')).toBeNull();
  });

  it('keeps a command whose words are the chosen name', () => {
    setAssistantName('Google');
    expect(kind('open google')).toBe('site:google');
    expect(kind('google, mute')).toBe('mute');
  });
});

describe('a typed line while Jarvis works on the screen (the engine: agent_service.py, on_screen)', () => {
  const run = (...actions: ChatAction[]) => actions.reduce(chatReducer, initialChatState);
  const asked: ChatAction = { type: 'user-typed', id: 'u1', text: 'fill in the form', at: 1 };

  it('is screen work only while the turn runs and its latest step is a screen tool', () => {
    const clicking: ChatAction = { type: 'tool-start', id: 't1', label: 'Clicking', tool: 'left_click', at: 2, screen: true };
    expect(onScreenWork(run(asked))).toBe(false);
    expect(onScreenWork(run(asked, clicking))).toBe(true);
    // A screen step that is done still counts while the turn runs (the engine looks at the last tool used).
    expect(onScreenWork(run(asked, clicking, { type: 'tool-done', id: 't1', ok: true }))).toBe(true);
    // A later step that is not a screen tool (a web search, a recall) is not screen work.
    expect(onScreenWork(run(asked, clicking, { type: 'tool-start', id: 't2', label: 'Searching', tool: 'web_search', at: 3 }))).toBe(false);
    // The built-in browser is not the screen either, as in the engine.
    expect(onScreenWork(run(asked, { type: 'tool-start', id: 't3', label: 'Opening', tool: 'browse_open', at: 2 }))).toBe(false);
    expect(onScreenWork(run(asked, clicking, { type: 'turn-idle' }))).toBe(false);
  });
});
