import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { BRIEF_SYSTEM, briefPrompt, briefStep, loadBrief, parseBrief, saveBrief, type BriefRun } from '../../services/world/brief';
import { feedView, profileIsEmpty, relativeTime } from './logic';
import { WorldPage } from './WorldPage';
import { loadPicks } from './picks';

const SOURCES = [
  { uri: 'https://news.example/a', title: 'Example News' },
  { uri: 'https://other.example/b', title: 'Other' },
];

describe('the brief', () => {
  it('maps source numbers to the real links and drops numbers it does not know', () => {
    const raw = 'Sure:\n```json\n{"greeting":"Morning.","items":[{"title":"Rain in Dhaka","summary":"Heavy rain.","why":"You commute.","refs":[2,9,"1",2]},{"title":"Your dentist","summary":"Thursday at 4."}]}\n```';
    const brief = parseBrief(raw, SOURCES);
    expect(brief.greeting).toBe('Morning.');
    expect(brief.items[0].sources.map((s) => s.uri)).toEqual(['https://other.example/b', 'https://news.example/a']);
    expect(brief.items[1].sources).toEqual([]);
    expect(brief.plain).toBe('');
  });

  it('an answer that is not the JSON asked for is kept as plain text', () => {
    const brief = parseBrief('Here is your day: nothing much.', SOURCES);
    expect(brief.items).toEqual([]);
    expect(brief.plain).toBe('Here is your day: nothing much.');
  });

  it('steps through a run and ignores other runs', () => {
    const running: BriefRun = { phase: 'running', run: 'w1', steps: [], memory: null, startedAt: 0 };
    let s = briefStep(running, { run: 'w1', kind: 'started', memory: true }, 1);
    s = briefStep(s, { run: 'w1', kind: 'step', tool: 'search', detail: 'Dhaka weather' }, 2);
    expect(s).toMatchObject({ memory: true, steps: ['Searching: Dhaka weather'] });
    expect(briefStep(s, { run: 'other', kind: 'done', status: 'done', text: '{}' }, 3)).toBe(s);
    const done = briefStep(s, { run: 'w1', kind: 'done', status: 'done', text: '{"items":[{"title":"A","summary":"B","refs":[1]}]}', sources: SOURCES }, 4);
    expect(done).toMatchObject({ phase: 'done', memory: true, brief: { items: [{ title: 'A' }] } });
    expect(briefStep(s, { run: 'w1', kind: 'done', status: 'failed', error: 'no_credit' }, 4)).toMatchObject({ phase: 'failed', error: expect.stringMatching(/no credit/) });
    expect(briefStep(s, { run: 'w1', kind: 'done', status: 'done', text: '' }, 4)).toMatchObject({ phase: 'failed' });
  });

  it('keeps today’s brief for the day only', () => {
    const brief = parseBrief('{"items":[{"title":"A","summary":"B"}]}', []);
    const at = new Date(2026, 11, 3, 8).getTime();
    saveBrief(brief, at, true);
    expect(loadBrief(new Date(2026, 11, 3, 20))).toMatchObject({ at, memory: true });
    expect(loadBrief(new Date(2026, 11, 4, 8))).toBeNull();
  });

  it('the instructions are ours and fit the engine limit', () => {
    expect(BRIEF_SYSTEM.length).toBeLessThan(20_000);
    expect(BRIEF_SYSTEM).toMatch(/"refs"/);
    expect(briefPrompt(new Date(2026, 11, 3))).toMatch(/^Today is Thursday,? 3 December 2026/);
  });
});

describe('headlines and profile', () => {
  it('a failed refresh keeps the list on screen, marked out of date', () => {
    const ready = feedView({ ok: true, items: [{ id: '1', title: 'T', url: 'https://x.example/1', source: 'X' }, { id: '2', title: 'bad', url: 'http://x.example' }], fetchedAt: 5, stale: false, refreshing: false }, { kind: 'loading' });
    expect(ready).toMatchObject({ kind: 'ready', feed: { items: [{ id: '1' }] } });
    expect(feedView({ ok: false, error: 'offline' }, ready)).toMatchObject({ kind: 'ready', feed: { stale: true } });
    expect(feedView({ ok: false, error: 'offline' }, { kind: 'loading' })).toEqual({ kind: 'error', text: 'Headlines could not be loaded: offline' });
  });

  it('knows when Jarvis knows nothing about the user yet', () => {
    expect(profileIsEmpty({ ok: true, enabled: true, stats: { memories: 0 } })).toBe(true);
    expect(profileIsEmpty({ ok: true, enabled: true, stats: { memories: 4 } })).toBe(false);
    expect(profileIsEmpty({ ok: false, enabled: false })).toBe(true);
    expect(profileIsEmpty({ ok: false, code: 'ipc_failed' })).toBeNull();
    expect(relativeTime(0, 30_000)).toBe('just now');
    expect(relativeTime(0, 2 * 3600_000)).toBe('2 hours ago');
  });
});

describe('the Your world page', () => {
  // The day's count of brief runs is kept in localStorage (picks.ts): each test starts a new day.
  beforeEach(() => localStorage.clear());

  const FEED = { ok: true, items: [{ id: 'h1', title: 'Storm reaches the coast', url: 'https://news.example/storm', source: 'Example News', publishedAt: Date.now() - 3600_000 }], fetchedAt: Date.now(), stale: false, refreshing: false, attribution: 'GDELT Project' };

  it('lists headlines that open in the browser, and shows the onboarding hint when memory is empty', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED, 'world-feed:open': { ok: true }, 'memory:status': { ok: true, enabled: true, ready: true, stats: { memories: 0 } } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(await screen.findByRole('button', { name: /Storm reaches the coast/ }));
    expect(fake.invoke).toHaveBeenCalledWith('world-feed:open', 'https://news.example/storm');
    expect(await screen.findByText('Tell Jarvis about yourself.')).toBeTruthy();
    expect(screen.getByText(/No brief yet today/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    expect(fake.invoke).toHaveBeenCalledWith('world-feed:get', { force: true });
  });

  it('writes a brief: steps while it runs, then items with source links', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED, 'memory:status': { ok: true, enabled: true, ready: true, stats: { memories: 3 } }, 'voice-beta:world-run': { ok: true, run: 'x', memory: true }, 'open-external-link': { success: true } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Write my brief/ }));
    const call = fake.invoke.mock.calls.find(([c]) => c === 'voice-beta:world-run')!;
    const run = (call[1] as { run: string; system: string }).run;
    expect((call[1] as { system: string }).system).toBe(BRIEF_SYSTEM);
    act(() => fake.emit('voice-beta:world', { run, kind: 'step', tool: 'read', detail: 'MEMORY.md' }));
    expect(screen.getByText('Reading your notes: MEMORY.md')).toBeTruthy();
    act(() => fake.emit('voice-beta:world', { run, kind: 'done', status: 'done', text: '{"greeting":"Good morning.","items":[{"title":"Rain today","summary":"Take an umbrella.","refs":[1]}]}', sources: SOURCES }));
    expect(await screen.findByText('Good morning.')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Example News' })[0]);
    expect(screen.getByText('All sources the brief found (2)')).toBeTruthy();
    expect(fake.invoke).toHaveBeenCalledWith('open-external-link', 'https://news.example/a');
    expect(screen.queryByText('Tell Jarvis about yourself.')).toBeNull();
  });

  it('Stop pressed while the brief is still starting is sent again once main knows the run', async () => {
    let started: (v: unknown) => void = () => {};
    const fake = fakeBridge({ 'world-feed:get': FEED, 'voice-beta:world-run': () => new Promise((resolve) => (started = resolve)), 'voice-beta:world-stop': { ok: true, stopped: false } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Write my brief/ }));
    const run = (fake.invoke.mock.calls.find(([c]) => c === 'voice-beta:world-run')![1] as { run: string }).run;
    await userEvent.click(screen.getByRole('button', { name: /Stop/ }));
    const stops = () => fake.invoke.mock.calls.filter(([c]) => c === 'voice-beta:world-stop');
    expect(stops()).toEqual([['voice-beta:world-stop', { run }]]);
    await act(async () => started({ ok: true, run, memory: true }));
    await waitFor(() => expect(stops()).toHaveLength(2));
    expect(stops()[1]).toEqual(['voice-beta:world-stop', { run }]);
  });

  it('closing the page mid-brief does not stop it: it is written on, kept, and shown when the page opens again the same day', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED, 'voice-beta:world-run': { ok: true, run: 'x', memory: true }, 'voice-beta:world-stop': { ok: true, stopped: true } });
    const ipc = createIpcClient(fake.bridge);
    const page = render(<WorldPage ipc={ipc} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Write my brief/ }));
    const run = (fake.invoke.mock.calls.find(([c]) => c === 'voice-beta:world-run')![1] as { run: string }).run;
    await screen.findByRole('button', { name: /Stop/ });
    act(() => fake.emit('voice-beta:world', { run, kind: 'step', tool: 'search', detail: 'Dhaka weather' }));
    page.unmount();
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-stop', expect.anything());
    // Opened again while it is still being written: the same run with its steps, not a new one.
    const again = render(<WorldPage ipc={ipc} onClose={() => {}} onTalk={() => {}} />);
    expect(screen.getByText('Searching: Dhaka weather')).toBeTruthy();
    again.unmount();
    // Closed again; the brief arrives while no page is open: it is kept as today's.
    act(() => fake.emit('voice-beta:world', { run, kind: 'done', status: 'done', text: '{"greeting":"Good morning.","items":[{"title":"Rain today","summary":"Take an umbrella."}]}', sources: [] }));
    expect(loadBrief(new Date())).toMatchObject({ brief: { greeting: 'Good morning.' } });
    render(<WorldPage ipc={ipc} onClose={() => {}} onTalk={() => {}} />);
    expect(await screen.findByText('Good morning.')).toBeTruthy();
    expect(screen.queryByText('Writing your brief…')).toBeNull();
    // Refresh to rewrite it on purpose.
    expect(screen.getByRole('button', { name: /Get fresh picks/ })).toBeTruthy();
    expect(fake.invoke.mock.calls.filter(([c]) => c === 'voice-beta:world-run')).toHaveLength(1);
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-stop', expect.anything());
  });

  it('UI-03: a brief stopped before main started it is neither a try nor a failure', async () => {
    let started: (v: unknown) => void = () => {};
    const fake = fakeBridge({ 'world-feed:get': FEED, 'voice-beta:world-run': () => new Promise((resolve) => (started = resolve)), 'voice-beta:world-stop': { ok: true, stopped: true } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Write my brief/ }));
    const run = (fake.invoke.mock.calls.find(([c]) => c === 'voice-beta:world-run')![1] as { run: string }).run;
    await userEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(fake.invoke).toHaveBeenCalledWith('voice-beta:world-stop', { run });
    // Main remembered the stop and did not start the run (voice-beta/world.js).
    await act(async () => started({ ok: false, code: 'stopped' }));
    const count = loadPicks(new Date());
    expect(count.manual).toBe(0);
    expect(count.auto).toBe(0);
    expect(count.failedAt).toBeUndefined();
  });

  it('a GDELT 429 is said in plain words, over the last news or with none yet', async () => {
    const fake = fakeBridge({ 'world-feed:get': { ...FEED, stale: true, error: 'rate-limited' } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    expect(await screen.findByText(/The free news source asked us to slow down; showing the last news/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Storm reaches the coast/ })).toBeTruthy();
    expect(screen.queryByText(/429/)).toBeNull();
    expect(feedView({ ok: true, items: [], fetchedAt: null, stale: true, refreshing: false, error: 'rate-limited' }, { kind: 'loading' })).toMatchObject({ kind: 'ready', feed: { error: 'rate-limited' } });
    expect(feedView({ ok: false, error: 'GDELT rate limit (429)' }, { kind: 'loading' })).toEqual({ kind: 'error', text: 'The free news source asked us to slow down; trying again in a few minutes.' });
  });

  it('no headlines yet and rate-limited: the plain words, not "could not be loaded"', async () => {
    const fake = fakeBridge({ 'world-feed:get': { ok: true, items: [], fetchedAt: null, stale: true, refreshing: false, error: 'rate-limited' } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    expect(await screen.findByText('The free news source asked us to slow down; trying again in a few minutes.')).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it('closing the page with no brief running stops nothing', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED });
    const page = render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await screen.findByRole('button', { name: /Storm reaches the coast/ });
    page.unmount();
    expect(fake.invoke).not.toHaveBeenCalledWith('voice-beta:world-stop', expect.anything());
  });

  it('says plainly why a brief could not start', async () => {
    const fake = fakeBridge({ 'world-feed:get': FEED, 'voice-beta:world-run': { ok: false, code: 'brain_not_claude' } });
    render(<WorldPage ipc={createIpcClient(fake.bridge)} onClose={() => {}} onTalk={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Write my brief/ }));
    await waitFor(() => expect(screen.getByText(/The brief could not be written\. The brain chosen in Settings cannot do this/)).toBeTruthy());
  });
});
