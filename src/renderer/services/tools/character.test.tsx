import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { activeCharacter, saveTouch, findCharacter } from '../persona';
import { RECAST_DONE_EVENT, RECAST_EVENT, RECAST_FOLD_MS, RECAST_OPEN_MS, releaseSpeaker, speakingAs, type RecastDetail } from '../recast';
import { CharacterSwitchFx } from '../../features/character/CharacterSwitchFx';
import { findByWords, switchCharacter } from './character';
import type { ToolContext } from './types';

function ctxWith(answer: unknown = { ok: true }) {
  const invoke = vi.fn(async () => answer);
  const ctx = { ipc: { invoke } as unknown as ToolContext['ipc'], fetchImpl: async () => new Response(), now: () => 0 } as ToolContext;
  return { ctx, invoke };
}

/** The finished switches (the call opens again on these). */
function heard(name = RECAST_DONE_EVENT) {
  const got: RecastDetail[] = [];
  const fn = (e: Event) => got.push((e as CustomEvent<RecastDetail>).detail);
  window.addEventListener(name, fn);
  return { got, off: () => window.removeEventListener(name, fn) };
}

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe('switch_character', () => {
  it('finds a character by role, short word or a name the user gave', () => {
    const by = (w: string) => {
      const r = findByWords(w);
      return 'entry' in r ? r.entry.id : r.problem;
    };
    expect(by('Girlfriend')).toBe('female_girlfriend');
    expect(by('gf')).toBe('female_girlfriend');
    expect(by('BRO')).toBe('male_bro');
    expect(by('best friend')).toBe('female_bestie');
    expect(by('jarvis')).toBe('male_jarvis');
    expect(by('nobody at all')).toBe('none');
    expect(by('')).toBe('none');
    saveTouch(findCharacter('female_girlfriend')!, { name: 'Riya' });
    expect(by('riya')).toBe('female_girlfriend');
  });

  it('switch: puts the character in use and asks for the call to open again with it', async () => {
    const { ctx, invoke } = ctxWith();
    const ear = heard();
    const res = await switchCharacter.run({ action: 'switch', who: 'gf' }, ctx);
    ear.off();
    expect(res.ok).toBe(true);
    expect(res.summary).toBe('Switched to Girlfriend');
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'female_girlfriend' });
    expect(activeCharacter().id).toBe('female_girlfriend');
    expect(ear.got).toEqual([{ fromName: 'Jarvis', fromGender: 'male', toId: 'female_girlfriend', toName: 'Girlfriend', toGender: 'female' }]);
    // Until the call opens again, the old character's last words keep its name.
    expect(speakingAs()).toBe('Jarvis');
    releaseSpeaker();
    expect(speakingAs()).toBeNull();
  });

  it('back again, the same way', async () => {
    const { ctx } = ctxWith();
    await switchCharacter.run({ action: 'switch', who: 'girlfriend' }, ctx);
    const ear = heard();
    const res = await switchCharacter.run({ action: 'switch', who: 'Jarvis' }, ctx);
    ear.off();
    expect(res.ok).toBe(true);
    expect(activeCharacter().id).toBe('male_jarvis');
    expect(ear.got[0]).toMatchObject({ fromName: 'Girlfriend', toName: 'Jarvis', toGender: 'male' });
  });

  it('the one in use already: nothing changes, no restart', async () => {
    const { ctx, invoke } = ctxWith();
    const ear = heard();
    const res = await switchCharacter.run({ action: 'switch', who: 'jarvis' }, ctx);
    ear.off();
    expect(res.ok).toBe(true);
    expect(res.summary).toBe('Already Jarvis');
    expect(invoke).not.toHaveBeenCalled();
    expect(ear.got).toEqual([]);
  });

  it('unknown or refused: not switched, no restart, the list is offered', async () => {
    const ear = heard();
    const started = heard(RECAST_EVENT);
    const unknown = await switchCharacter.run({ action: 'switch', who: 'Batman' }, ctxWith().ctx);
    expect(unknown.ok).toBe(false);
    expect(unknown.text).toContain('Girlfriend');
    const refused = await switchCharacter.run({ action: 'switch', who: 'bro' }, ctxWith({ ok: false, code: 'locked' }).ctx);
    ear.off();
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('locked');
    expect(speakingAs()).toBeNull();
    expect(activeCharacter().id).toBe('male_jarvis');
    expect(ear.got).toEqual([]);
    started.off();
    // Only the refused one began to fold (the unknown name never did); its orb opens again by itself.
    expect(started.got.map((d) => d.toId)).toEqual(['male_bro']);
  });

  it('list: every character, the one in use marked', async () => {
    const res = await switchCharacter.run({ action: 'list' }, ctxWith().ctx);
    expect(res.ok).toBe(true);
    expect(res.text).toMatch(/Jarvis: male, .*\[in use now\]/);
    expect(res.text).toContain('Mentor');
  });
});

describe('the switch on screen', () => {
  const detail = { fromName: 'Jarvis', fromGender: 'male', toId: 'female_girlfriend', toName: 'Riya', toGender: 'female' };
  const root = () => document.documentElement.dataset.recast;

  it('the orb folds, opens out when the new character is in, and it all goes away by itself', () => {
    vi.useFakeTimers();
    render(<CharacterSwitchFx />);
    act(() => {
      window.dispatchEvent(new CustomEvent(RECAST_EVENT, { detail }));
    });
    expect(root()).toBe('fold');
    expect(screen.getByRole('status').textContent).toContain('Riya');
    act(() => {
      window.dispatchEvent(new CustomEvent(RECAST_DONE_EVENT, { detail }));
    });
    expect(root()).toBe('open');
    act(() => {
      vi.advanceTimersByTime(RECAST_OPEN_MS + 200);
    });
    expect(root()).toBeUndefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a switch that never finishes: the same orb opens out again', () => {
    vi.useFakeTimers();
    render(<CharacterSwitchFx />);
    act(() => {
      window.dispatchEvent(new CustomEvent(RECAST_EVENT, { detail }));
    });
    act(() => {
      vi.advanceTimersByTime(RECAST_FOLD_MS + 1600);
    });
    expect(root()).toBe('open');
    act(() => {
      vi.advanceTimersByTime(RECAST_OPEN_MS + 200);
    });
    expect(root()).toBeUndefined();
  });
});
