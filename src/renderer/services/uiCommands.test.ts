import { describe, expect, it, vi } from 'vitest';
import { onUiCommand, parseUiCommand, sendUiCommand } from './uiCommands';
import { showScreen } from './tools/screen';
import type { ToolContext } from './tools/types';

describe('typed interface commands', () => {
  it('reads a whole-line command in English, Banglish and Bangla', () => {
    expect(parseUiCommand('open memory')).toEqual({ screen: 'memory' });
    expect(parseUiCommand('Show me my notes.')).toEqual({ screen: 'notes' });
    expect(parseUiCommand('go to the settings page')).toEqual({ screen: 'settings' });
    expect(parseUiCommand('open settings')).toEqual({ screen: 'settings' });
    expect(parseUiCommand('open voice settings')).toEqual({ screen: 'settings', part: 'voice' });
    expect(parseUiCommand('show system status')).toEqual({ screen: 'status' });
    expect(parseUiCommand('memory kholo')).toEqual({ screen: 'memory' });
    expect(parseUiCommand('সেটিংস খোলো')).toEqual({ screen: 'settings' });
    expect(parseUiCommand('go back')).toEqual({ screen: 'home' });
    expect(parseUiCommand('close')).toEqual({ screen: 'home' });
  });

  it('leaves ordinary messages for Jarvis', () => {
    for (const text of ['', 'open', 'open the file report.pdf', 'show me how memory works', 'open memory of my trip and tell me about it', 'what is in my notes?', 'open chrome', 'notes', 'close the door', 'remember to open settings tomorrow']) {
      expect(parseUiCommand(text), text).toBeNull();
    }
  });
});

describe('interface command bus and the show_screen tool', () => {
  const ctx = {} as ToolContext;

  it('says so when no interface is listening', async () => {
    expect(sendUiCommand({ screen: 'memory' })).toBe(false);
    expect(await showScreen.run({ screen: 'memory' }, ctx)).toMatchObject({ ok: false });
  });

  it('delivers the command to the app shell and stops after unsubscribe', async () => {
    const seen = vi.fn();
    const off = onUiCommand(seen);
    const res = await showScreen.run({ screen: 'settings', part: 'voice' }, ctx);
    expect(res).toMatchObject({ ok: true, summary: 'Opened Settings' });
    expect(seen).toHaveBeenCalledWith({ screen: 'settings', part: 'voice' });
    await showScreen.run({ screen: 'notes', part: 'voice' }, ctx);
    expect(seen).toHaveBeenLastCalledWith({ screen: 'notes', part: undefined });
    off();
    expect(sendUiCommand({ screen: 'home' })).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
