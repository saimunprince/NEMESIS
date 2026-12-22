import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeCharacter, findCharacter } from './persona';
import { RECAST_DONE_EVENT, RECAST_EVENT, speakingAs } from './recast';
import { switchCharacter } from './characterSwitch';
import type { IpcClient } from './ipc';

const ipcWith = (answer: unknown) => ({ invoke: vi.fn(async () => answer) }) as unknown as IpcClient;

function events() {
  const got: string[] = [];
  const a = () => got.push('fold');
  const b = () => got.push('done');
  window.addEventListener(RECAST_EVENT, a);
  window.addEventListener(RECAST_DONE_EVENT, b);
  return { got, off: () => (window.removeEventListener(RECAST_EVENT, a), window.removeEventListener(RECAST_DONE_EVENT, b)) };
}

afterEach(() => localStorage.clear());

describe('switching now (Character page and chat alike)', () => {
  it('folds, puts the character in use, then says done, so the call opens again without a reload', async () => {
    const ev = events();
    const res = await switchCharacter(ipcWith({ ok: true }), findCharacter('male_bro')!, undefined, 0);
    ev.off();
    expect(res.ok).toBe(true);
    expect(activeCharacter().id).toBe('male_bro');
    expect(ev.got).toEqual(['fold', 'done']);
  });

  it('refused: nothing changes, the old name is let go, no restart', async () => {
    const ev = events();
    const res = await switchCharacter(ipcWith({ ok: false, code: 'locked' }), findCharacter('male_bro')!, undefined, 0);
    ev.off();
    expect(res.ok).toBe(false);
    expect(activeCharacter().id).toBe('male_jarvis');
    expect(ev.got).toEqual(['fold']);
    expect(speakingAs()).toBeNull();
  });

  it('the same character: saved as before, no switch on screen', async () => {
    const ev = events();
    await switchCharacter(ipcWith({ ok: true }), findCharacter('male_jarvis')!, undefined, 0);
    ev.off();
    expect(ev.got).toEqual([]);
  });
});
