import { describe, expect, it, beforeEach } from 'vitest';
import { setWakeCommandEnabled, wakeCommandEnabled, wakeCommandOf } from './wakeCommand';

describe('wake command (plan S5)', () => {
  beforeEach(() => window.localStorage.clear());

  it('is off until switched on', () => {
    expect(wakeCommandEnabled()).toBe(false);
    setWakeCommandEnabled(true);
    expect(wakeCommandEnabled()).toBe(true);
    setWakeCommandEnabled(false);
    expect(wakeCommandEnabled()).toBe(false);
  });

  it('takes the words after the name, never a bare wake or a stray word', () => {
    expect(wakeCommandOf({ type: 'WAKE_WORD', text: 'hey jarvis', command: '  open   my mail ' })).toBe('open my mail');
    expect(wakeCommandOf({ type: 'WAKE_WORD', text: 'jarvis', command: '' })).toBe('');
    expect(wakeCommandOf({ type: 'WAKE_WORD', command: 'uh' })).toBe('');
    expect(wakeCommandOf(undefined)).toBe('');
    expect(wakeCommandOf({ command: 42 })).toBe('');
  });
});
