import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t, type MessageKey } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { initialChatState } from '../../state/chatMachine';
import { Composer } from '../chat/Composer';
import { saveBrief } from '../../services/world/brief';
import { resetAwarenessForTests, setAwarenessView } from '../../services/awareness';
import { WorldPage } from './WorldPage';
import { askLine, fillComposer } from './ask';
import { AUTO_RUNS_A_DAY, RETRY_AFTER_MS, autoDue, loadPicks, savePicks } from './picks';
import * as picks from './picks';

const tx = (key: string) => t(key as MessageKey);
const FEED = { ok: true, items: [{ id: 'h1', title: 'Storm reaches the coast', url: 'https://news.example/storm', source: 'Example News' }], fetchedAt: Date.now(), stale: false, refreshing: false };
const KNOWN = { ok: true, enabled: true, ready: true, stats: { memories: 5 } };

beforeEach(() => localStorage.clear());

describe('Ask on a headline or a pick', () => {
  it('writes one plain question from the title', () => {
    expect(askLine('  Storm \n reaches the coast ')).toBe('Tell me more about: Storm reaches the coast');
  });

  it('fills the real chat box without sending, and says no when the box is not there', async () => {
    expect(fillComposer('x')).toBe(false);
    const onSend = vi.fn();
    render(<Composer state={initialChatState} onSend={onSend} onStop={() => {}} />);
    let filled = false;
    act(() => {
      filled = fillComposer('Tell me more about: Storm reaches the coast');
    });
    expect(filled).toBe(true);
    const box = document.getElementById('nx-input') as HTMLTextAreaElement;
    expect(box.value).toBe('Tell me more about: Storm reaches the coast');
    expect(document.activeElement).toBe(box);
    expect(onSend).not.toHaveBeenCalled();
    // React holds the text too: Enter sends exactly it.
    await userEvent.type(box, '{Enter}');
    expect(onSend).toHaveBeenCalledWith('Tell me more about: Storm reaches the coast');
  });

  it('each headline has Ask; the story still opens from its own button', async () => {
    const onAsk = vi.fn();
    const fake = fakeBridge({ 'world-feed:get': FEED, 'world-feed:open': { ok: true }, 'memory:status': KNOWN });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} onAsk={onAsk} />);
    await userEvent.click(await screen.findByRole('button', { name: `${tx('world.askAbout')}: Storm reaches the coast` }));
    expect(onAsk).toHaveBeenCalledWith('Tell me more about: Storm reaches the coast');
    expect(fake.invoke).not.toHaveBeenCalledWith('world-feed:open', expect.anything());
    await userEvent.click(screen.getByRole('button', { name: /^Storm/ }));
    expect(fake.invoke).toHaveBeenCalledWith('world-feed:open', 'https://news.example/storm');
  });

  it('each pick in the brief has Ask; without onAsk there are no Ask buttons', async () => {
    saveBrief({ greeting: 'Hi.', items: [{ title: 'Rain today', summary: 'Take an umbrella.', why: '', sources: [] }], sources: [], plain: '' } as never, Date.now(), true);
    const onAsk = vi.fn();
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN });
    const page = render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} onAsk={onAsk} />);
    await userEvent.click(await screen.findByRole('button', { name: `${tx('world.askAbout')}: Rain today` }));
    expect(onAsk).toHaveBeenCalledWith('Tell me more about: Rain today');
    page.unmount();
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await screen.findByRole('button', { name: /^Storm/ });
    expect(screen.queryByText(tx('world.ask'))).toBeNull();
  });
});

describe('daily picks', () => {
  const now = new Date(2026, 11, 8, 10, 0).getTime();
  const base = { awareness: true, hasBrief: false, knowsUser: true, visible: true, count: { day: 'd', auto: 0, manual: 0 }, now };

  it('are due once a day only with Awareness on, and wait after a failure', () => {
    expect(autoDue(base)).toBe(true);
    expect(autoDue({ ...base, awareness: false })).toBe(false);
    expect(autoDue({ ...base, hasBrief: true })).toBe(false);
    expect(autoDue({ ...base, knowsUser: false })).toBe(false);
    expect(autoDue({ ...base, visible: false })).toBe(false);
    expect(autoDue({ ...base, count: { day: 'd', auto: AUTO_RUNS_A_DAY, manual: 0 } })).toBe(false);
    expect(autoDue({ ...base, count: { day: 'd', auto: 1, manual: 0, failedAt: now - 60_000 } })).toBe(false);
    expect(autoDue({ ...base, count: { day: 'd', auto: 1, manual: 0, failedAt: now - RETRY_AFTER_MS - 1 } })).toBe(true);
  });

  it('count per day and start again the next day', () => {
    const today = new Date(2026, 11, 8, 10, 0);
    savePicks({ ...loadPicks(today), manual: 2, auto: 1 });
    expect(loadPicks(today)).toMatchObject({ auto: 1, manual: 2 });
    expect(loadPicks(new Date(2026, 11, 9, 9, 0))).toMatchObject({ auto: 0, manual: 0 });
  });

  it('with Awareness off nothing is written until the user asks', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN, 'voice-beta:world-run': { ok: true, run: 'x' } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await screen.findByRole('button', { name: /^Storm/ });
    expect(screen.getByText(tx('world.dailyOff'))).toBeTruthy();
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-run', expect.anything());
  });

  it('with Awareness on, today’s picks are written once without asking, and not again on the next visit', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN, 'voice-beta:world-run': { ok: true, run: 'x', memory: true }, 'voice-beta:world-stop': { ok: true } });
    const runs = () => fake.invoke.mock.calls.filter(([c]) => c === 'voice-beta:world-run');
    const page = render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await waitFor(() => expect(runs()).toHaveLength(1));
    expect(screen.getByText(tx('world.dailyOn'))).toBeTruthy();
    const run = (runs()[0][1] as { run: string }).run;
    act(() => fake.emit('voice-beta:world', { run, kind: 'done', status: 'done', text: '{"greeting":"Good morning.","items":[{"title":"Rain today","summary":"Take an umbrella."}]}', sources: [] }));
    expect(await screen.findByText('Good morning.')).toBeTruthy();
    expect(loadPicks(new Date())).toMatchObject({ auto: 1, manual: 0 });
    page.unmount();
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await screen.findByText('Good morning.');
    await screen.findByRole('button', { name: /^Storm/ });
    expect(runs()).toHaveLength(1);
  });

  it('Awareness switched on but paused (locked, out of quota, …): not "Awareness is on", and no picks by themselves', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    setAwarenessView({ enabled: true, phase: 'capped' });
    try {
      const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN, 'voice-beta:world-run': { ok: true, run: 'x' } });
      render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
      await screen.findByRole('button', { name: /^Storm/ });
      expect(screen.getByText(tx('world.dailyHeld'))).toBeTruthy();
      expect(screen.queryByText(tx('world.dailyOn'))).toBeNull();
      await new Promise((r) => setTimeout(r, 20));
      expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-run', expect.anything());
      act(() => setAwarenessView({ phase: 'on' }));
      expect(screen.getByText(tx('world.dailyOn'))).toBeTruthy();
    } finally { resetAwarenessForTests(); }
  });

  it('with Awareness on but nothing known about the user, it does not start by itself', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': { ok: true, enabled: true, ready: true, stats: { memories: 0 } }, 'voice-beta:world-run': { ok: true, run: 'x' } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    expect(await screen.findByText('Tell Jarvis about yourself.')).toBeTruthy();
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-run', expect.anything());
  });

  it('fresh picks by hand have no daily limit (owner, 9 Dec 2026)', async () => {
    expect('MANUAL_RUNS_A_DAY' in picks).toBe(false);
    expect('manualLeft' in picks).toBe(false);
    saveBrief({ greeting: 'Hi.', items: [{ title: 'Rain today', summary: '', why: '', sources: [] }], sources: [], plain: '' } as never, Date.now(), true);
    savePicks({ ...loadPicks(new Date()), manual: 50 });
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN, 'voice-beta:world-run': { ok: true, run: 'x', memory: true }, 'voice-beta:world-stop': { ok: true } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    const fresh = (await screen.findByRole('button', { name: tx('world.fresh') })) as HTMLButtonElement;
    expect(fresh.disabled).toBe(false);
    await userEvent.click(fresh);
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('voice-beta:world-run', expect.anything()));
    await userEvent.click(await screen.findByRole('button', { name: /Stop/ }));
    const write = (await screen.findByRole('button', { name: /Write my brief/ })) as HTMLButtonElement;
    expect(write.disabled).toBe(false);
    expect(loadPicks(new Date()).manual).toBe(51);
  });

  it('one run at a time: a double click starts one brief', async () => {
    let answer: (value: unknown) => void = () => {};
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': KNOWN, 'voice-beta:world-run': () => new Promise((resolve) => (answer = resolve)), 'voice-beta:world-stop': { ok: true } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    const write = await screen.findByRole('button', { name: /Write my brief/ });
    act(() => {
      fireEvent.click(write);
      fireEvent.click(write);
    });
    const runs = () => fake.invoke.mock.calls.filter(([c]) => c === 'voice-beta:world-run');
    await waitFor(() => expect(runs()).toHaveLength(1));
    await act(async () => {
      answer({ ok: true, run: 'x', memory: true });
      await Promise.resolve();
    });
    expect(runs()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Write my brief/ })).toBeNull();
  });

});
