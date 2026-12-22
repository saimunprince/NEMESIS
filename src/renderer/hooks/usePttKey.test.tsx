import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createIpcClient } from '../services/ipc';
import { fakeBridge } from '../test/fakes';
import { pttKeyAction, usePttKey } from './usePttKey';
import type { Jarvis } from './useJarvis';

// QA-INV-03: the whole-PC push-to-talk key (Settings > Voice) reached no page code.

function jarvisWith(voice: 'on' | 'off', listenMode: 'conversation' | 'ptt') {
  return { state: { voice, listenMode }, talk: vi.fn() } as unknown as Jarvis & { talk: ReturnType<typeof vi.fn> };
}

function setup(voice: 'on' | 'off', listenMode: 'conversation' | 'ptt', locked = false) {
  const f = fakeBridge();
  const ipc = createIpcClient(f.bridge);
  const jarvis = jarvisWith(voice, listenMode);
  const hook = renderHook(({ j, l }) => usePttKey(ipc, j, l), { initialProps: { j: jarvis, l: locked } });
  return { ...f, jarvis, hook };
}

describe('the push-to-talk key', () => {
  it('press opens a talk turn, letting go ends it', () => {
    const { emit, jarvis } = setup('on', 'ptt');
    emit('ptt:event', { type: 'press', at: 1 });
    emit('ptt:event', { type: 'hold', at: 2 });
    expect(jarvis.talk.mock.calls).toEqual([[true]]);
    emit('ptt:event', { type: 'release', at: 3 });
    expect(jarvis.talk.mock.calls).toEqual([[true], [false]]);
  });

  it('a short tap (a press already let go) also ends the turn, so the microphone is not left open', () => {
    const { emit, jarvis } = setup('on', 'ptt');
    emit('ptt:event', { type: 'press' });
    emit('ptt:event', { type: 'tap' });
    expect(jarvis.talk.mock.calls).toEqual([[true], [false]]);
  });

  it('does nothing unless the voice is on and push-to-talk was chosen (off by default)', () => {
    for (const [voice, mode] of [['off', 'ptt'], ['on', 'conversation'], ['off', 'conversation']] as const) {
      const { emit, jarvis } = setup(voice, mode);
      emit('ptt:event', { type: 'press' });
      emit('ptt:event', { type: 'release' });
      expect(jarvis.talk).not.toHaveBeenCalled();
    }
  });

  it('behind the lock screen the key opens nothing', () => {
    const { emit, jarvis } = setup('on', 'ptt', true);
    emit('ptt:event', { type: 'press' });
    emit('ptt:event', { type: 'hold' });
    expect(jarvis.talk).not.toHaveBeenCalled();
  });

  it('an unknown signal or a release with no open turn does nothing', () => {
    const { emit, jarvis } = setup('on', 'ptt');
    emit('ptt:event', { type: 'release' });
    emit('ptt:event', { type: 'oops' });
    emit('ptt:event', {});
    expect(jarvis.talk).not.toHaveBeenCalled();
  });

  it('a page that goes while the key is down lets go', () => {
    const { emit, jarvis, hook } = setup('on', 'ptt');
    emit('ptt:event', { type: 'press' });
    hook.unmount();
    expect(jarvis.talk.mock.calls).toEqual([[true], [false]]);
  });

  it('the rule, on its own', () => {
    const base = { voiceOn: true, listenMode: 'ptt' as const, locked: false, held: false };
    expect(pttKeyAction('press', base)).toBe('start');
    expect(pttKeyAction('hold', base)).toBe('start');
    expect(pttKeyAction('press', { ...base, held: true })).toBeNull();
    expect(pttKeyAction('release', { ...base, held: true })).toBe('end');
    expect(pttKeyAction('release', { ...base, held: true, locked: true })).toBe('end');
    expect(pttKeyAction('tap', base)).toBeNull();
  });

  it('the main window listens for it', () => {
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const app = readFileSync(`${here.slice(0, here.lastIndexOf('/hooks/'))}/app/App.tsx`, 'utf8');
    expect(app).toMatch(/usePttKey\(ipc, jarvis, isLocked\)/);
  });
});
