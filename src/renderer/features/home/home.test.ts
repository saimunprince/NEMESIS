import { describe, expect, it } from 'vitest';
import { hudGauges, hudLayout } from './gauges';
import { turnWords } from '../stage/Stage';
import type { ChatState } from '../../state/chatMachine';
import type { SystemMetrics } from '../../types/ipc';

const words = { live: (n: number) => `${n} running`, ready: () => 'Idle', turns: (n: number) => `${n} turns`, free: (v: string) => `${v} free` };
const label = (key: string) => key;

describe('the readings round the orb', () => {
  it('shows N/A (null) for everything this PC has not answered', () => {
    const g = hudGauges({ metrics: null, memories: null, toolsLive: 0, toolsReady: 0, turns: 0 }, label, words);
    expect(g.left.map((x) => x.value)).toEqual([null, null, null, null]);
    expect(g.right.find((x) => x.key === 'memories')).toMatchObject({ value: null, fill: null });
    expect(g.right.find((x) => x.key === 'tools')?.value).toBe('Idle');
    expect(g.right.find((x) => x.key === 'context')?.value).toBe('0 turns');
  });

  it('uses the real numbers when they are there', () => {
    const metrics = { ok: true, cpu: { percent: 37.4 }, memory: { usedBytes: 4 * 2 ** 30, totalBytes: 8 * 2 ** 30 }, disk: null, battery: null, app: null } as unknown as SystemMetrics;
    const g = hudGauges({ metrics, memories: 12, toolsLive: 2, toolsReady: 0, turns: 3 }, label, words);
    expect(g.left.find((x) => x.key === 'cpu')).toMatchObject({ value: '37%', fill: 0.374 });
    expect(g.left.find((x) => x.key === 'memory')?.fill).toBe(0.5);
    expect(g.left.find((x) => x.key === 'power')?.value).toBeNull();
    expect(g.right.find((x) => x.key === 'memories')?.value).toBe('12');
    expect(g.right.find((x) => x.key === 'tools')?.value).toBe('2 running');
  });

  it('lays out one arc per gauge, with a value arc only where there is a reading', () => {
    const g = hudGauges({ metrics: null, memories: 5, toolsLive: 0, toolsReady: 0, turns: 1 }, label, words);
    const arcs = hudLayout(g, 400, 300, 200);
    expect(arcs).toHaveLength(8);
    expect(arcs.filter((a) => a.value).map((a) => a.gauge.key).sort()).toEqual(['context', 'memories']);
  });
});

describe('the words of the turn', () => {
  const state = (messages: { role: string; text: string }[], hearing = '') => ({ messages, hearing }) as unknown as ChatState;

  it('gives the last thing the user said and the reply after it', () => {
    expect(turnWords(state([{ role: 'user', text: 'one' }, { role: 'assistant', text: 'first' }, { role: 'user', text: 'two' }, { role: 'assistant', text: 'second' }]))).toEqual({ you: 'two', say: 'second' });
  });

  it('shows no old reply while a new message waits for its answer', () => {
    expect(turnWords(state([{ role: 'user', text: 'one' }, { role: 'assistant', text: 'first' }, { role: 'user', text: 'two' }]))).toEqual({ you: 'two', say: '' });
  });

  it('prefers the words being heard, and keeps the end of a long reply', () => {
    const long = 'x'.repeat(400);
    const w = turnWords(state([{ role: 'user', text: 'one' }, { role: 'assistant', text: long }], 'hello th'));
    expect(w.you).toBe('hello th');
    expect(w.say).toHaveLength(281);
    expect(w.say.startsWith('…')).toBe(true);
  });

  it('leaves out voice directions and starts a cut reply at a word', () => {
    expect(turnWords(state([{ role: 'user', text: 'hi' }, { role: 'assistant', text: '[composed] Everything alright?' }])).say).toBe('Everything alright?');
    const w = turnWords(state([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'word '.repeat(100).trim() }]));
    expect(w.say.startsWith('…word ')).toBe(true);
    expect(w.say.length).toBeLessThanOrEqual(281);
  });
});
