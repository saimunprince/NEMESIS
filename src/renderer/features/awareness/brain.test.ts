import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AwarenessBrain, isNeed, momentPrompt, parseDecision } from './brain';
import { awarenessView, readThoughts, resetAwarenessForTests } from '../../services/awareness';
import { fakeAwarenessIpc, settle } from './fakeIpc';

const persona = async () => ({ id: 'male_jarvis', name: 'Jarvis', prompt: 'Calm and brief.' });

function make(over: Parameters<typeof fakeAwarenessIpc>[0] = {}, opts: { locked?: () => boolean; busy?: () => boolean; cue?: (text: string) => Promise<boolean> } = {}) {
  const bridge = fakeAwarenessIpc(over);
  const cue = vi.fn(opts.cue ?? (async () => true));
  const brain = new AwarenessBrain({ ipc: bridge.ipc, locked: opts.locked ?? (() => false), busy: opts.busy ?? (() => false), cue, persona, wait: async () => {} });
  return { ...bridge, brain, cue };
}

const tick = (over: object = {}) => ({ type: 'tick' as const, idleSeconds: 2, away: false, locked: false, micInCallBy: null, ...over });

beforeEach(() => resetAwarenessForTests());

describe('reading the brain\'s reply', () => {
  it('takes a decision out of the JSON, and anything else is silence', () => {
    expect(parseDecision('{"action":"speak","say":"Tea?","note":"long stretch","mood":"warm"}')).toEqual({ action: 'speak', say: 'Tea?', note: 'long stretch', mood: 'warm', topic: 'other' });
    expect(parseDecision('Here you go: {"action":"look_screen","note":"curious"}').action).toBe('look_screen');
    expect(parseDecision('{"action":"speak","say":""}').action).toBe('silent');
    expect(parseDecision('no idea')).toEqual({ action: 'silent', say: '', note: '', mood: '', topic: 'other' });
  });

  it('knows which refusals mean something must be set up', () => {
    expect(isNeed('openrouter_key_missing')).toBe(true);
    expect(isNeed('no_memory')).toBe(true);
    expect(isNeed('timeout')).toBe(false);
  });

  it('never puts the title of a private window in the prompt', () => {
    const text = momentPrompt({ ok: true, running: true, now: 0, idleSeconds: 0, away: false, locked: false, watching: false, onBattery: false, active: { app: 'KeePass', title: '(private)', private: true }, micInCallBy: null, activeStretchMinutes: 1, appOpenMinutes: 1, digest: [], recentDays: [] }, { kind: 'heartbeat' }, { canLook: false, canSpeak: true, looked: false });
    expect(text).toContain('a private window');
    expect(text).toContain('You cannot look at the screen');
  });
});

describe('the mind of Awareness', () => {
  it('switches the senses on, thinks on a tick and keeps the thought', async () => {
    const { brain, calls, emit } = make({ replies: ['{"action":"silent","note":"deep in code","mood":"calm"}'] });
    await brain.start({ fresh: true });
    expect(calls('awareness:configure')).toEqual([{ enabled: true }]);
    expect(awarenessView()).toMatchObject({ enabled: true, running: true, phase: 'on' });
    emit('awareness:event', tick());
    await settle();
    const asked = calls('voice-beta:soul-think');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ mode: 'moment', images: [] });
    expect(String(asked[0].prompt)).toContain('Code: notes.md');
    expect(calls('awareness:screenshot')).toHaveLength(0);
    expect(readThoughts('male_jarvis')).toMatchObject([{ kind: 'quiet', text: 'deep in code', mood: 'calm' }]);
    expect(awarenessView()).toMatchObject({ phase: 'on', route: 'anthropic', mood: 'calm' });
    expect(calls('awareness:log').some((l) => l.message === 'Awareness: stayed quiet.')).toBe(true);
    // The next tick is too soon for another thought.
    emit('awareness:event', tick());
    await settle();
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
  });

  it('looks at the screen only when the brain asks, once, and then speaks', async () => {
    const { brain, calls, emit, cue } = make({ replies: ['{"action":"look_screen","note":"stuck?"}', '{"action":"speak","say":"Need a hand with that error?","note":"an error on screen"}'] });
    await brain.start({ fresh: true });
    emit('awareness:event', tick());
    await settle(12);
    expect(calls('awareness:screenshot')).toHaveLength(1);
    const asked = calls('voice-beta:soul-think');
    expect(asked).toHaveLength(2);
    expect(asked[1].images).toEqual(['data:image/jpeg;base64,AAAA']);
    expect(cue).toHaveBeenCalledTimes(1);
    expect(cue.mock.calls[0][0]).toContain('Need a hand with that error?');
    expect(readThoughts('male_jarvis')).toMatchObject([{ kind: 'said', say: 'Need a hand with that error?', looked: true }]);
  });

  it('does not look at a private window even when asked', async () => {
    const { brain, calls, emit } = make({ replies: ['{"action":"look_screen","note":"curious"}'], snapshot: { active: { app: 'Bank', title: '(private)', private: true, own: false } } });
    await brain.start({ fresh: true });
    emit('awareness:event', tick());
    await settle();
    expect(calls('awareness:screenshot')).toHaveLength(0);
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
  });

  it('does nothing while Jarvis is locked, Windows is locked, or the user is on a call', async () => {
    let locked = true;
    const { brain, calls, emit } = make({}, { locked: () => locked });
    await brain.start({ fresh: true });
    emit('awareness:event', tick());
    await settle();
    expect(awarenessView().phase).toBe('locked');
    locked = false;
    emit('awareness:event', tick({ locked: true }));
    await settle();
    expect(awarenessView().phase).toBe('locked');
    emit('awareness:event', tick({ micInCallBy: 'zoom' }));
    await settle();
    expect(awarenessView().phase).toBe('call');
    expect(calls('awareness:snapshot')).toHaveLength(0);
    expect(calls('voice-beta:soul-think')).toHaveLength(0);
  });

  it('waits while a conversation turn is under way, and holds a line it cannot deliver', async () => {
    let busy = true;
    const { brain, calls, emit, cue } = make({ replies: ['{"action":"speak","say":"Hello again","note":"back"}'] }, { busy: () => busy, cue: async () => false });
    await brain.start({ fresh: true });
    emit('awareness:event', tick());
    await settle();
    expect(calls('voice-beta:soul-think')).toHaveLength(0);
    busy = false;
    emit('awareness:event', tick());
    await settle(12);
    expect(cue).toHaveBeenCalledTimes(3);
    expect(readThoughts('male_jarvis')).toMatchObject([{ kind: 'held', say: 'Hello again' }]);
  });

  it('says what is missing when the brain refuses, and tries again when asked', async () => {
    const { brain, calls, emit } = make({ refuse: 'openrouter_key_missing' });
    await brain.start({ fresh: true });
    emit('awareness:event', tick());
    await settle();
    expect(awarenessView()).toMatchObject({ phase: 'needs', code: 'openrouter_key_missing' });
    expect(readThoughts('male_jarvis')).toEqual([]);
    emit('awareness:event', tick());
    await settle();
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
    brain.retry();
    emit('awareness:event', tick());
    await settle();
    expect(calls('voice-beta:soul-think')).toHaveLength(2);
  });

  it('says so when the app does not answer, and stops the senses when switched off', async () => {
    const dead = make({ configure: null });
    await dead.brain.start();
    expect(awarenessView()).toMatchObject({ enabled: true, running: false, phase: 'unavailable' });
    resetAwarenessForTests();
    const { brain, calls, emit } = make();
    await brain.start({ fresh: true });
    await brain.stop();
    expect(calls('awareness:configure')).toEqual([{ enabled: true }, { enabled: false }]);
    expect(awarenessView()).toMatchObject({ enabled: false, running: false, phase: 'off' });
    emit('awareness:event', tick());
    await settle();
    expect(calls('voice-beta:soul-think')).toHaveLength(0);
  });
});
