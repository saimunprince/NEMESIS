import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOT_QUICK, quickCommand } from './quick';
import { setQuickCommandsOn } from '../quickCommands';

function ctx(answer: unknown = { ok: true }) {
  const invoke = vi.fn(async () => answer);
  return { invoke, ctx: { ipc: { invoke } as never, fetchImpl: fetch, now: () => 0 } };
}
afterEach(() => localStorage.removeItem('jarvis-next:quick-commands'));

describe('the quick_command tool the engine asks', () => {
  it('is not offered to the brain', () => {
    expect(quickCommand.offered).toBe(false);
  });

  it('does a quick command and answers what was done', async () => {
    const { invoke, ctx: c } = ctx();
    const result = await quickCommand.run({ line: 'next song' }, c);
    expect(invoke).toHaveBeenCalledWith('quick:run', { action: 'key', id: 'next' });
    expect(result).toMatchObject({ ok: true, text: 'Next track.' });
  });

  it('answers NOT_QUICK for any other line, and does nothing', async () => {
    const { invoke, ctx: c } = ctx();
    expect(await quickCommand.run({ line: 'what is the capital of Peru' }, c)).toEqual({ ok: false, text: NOT_QUICK });
    expect(await quickCommand.run({}, c)).toEqual({ ok: false, text: NOT_QUICK });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('switched off in Settings: every line goes to the brain', async () => {
    setQuickCommandsOn(false);
    const { invoke, ctx: c } = ctx();
    expect(await quickCommand.run({ line: 'volume up' }, c)).toEqual({ ok: false, text: NOT_QUICK });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a command that failed is answered plainly, not passed to the brain to guess about', async () => {
    const { ctx: c } = ctx({ ok: false, code: 'locked' });
    expect(await quickCommand.run({ line: 'open youtube' }, c)).toMatchObject({ ok: true, text: 'Jarvis is locked. Unlock it first.' });
  });
});
