/**
 * Plan D7, "typing as good as voice": a typed line does what the same spoken line does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachInterpreter, interpreterState, reportInterpreter, resetInterpreterForTests, stopInterpreterIfAsked, wantsInterpreterStop } from './interpreter';
import { parseQuickCommand, withoutName } from './quickCommands';
import { setAssistantName } from '../i18n/name';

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

  it('keeps a command whose words are the chosen name', () => {
    setAssistantName('Google');
    expect(kind('open google')).toBe('site:google');
    expect(kind('google, mute')).toBe('mute');
  });
});
