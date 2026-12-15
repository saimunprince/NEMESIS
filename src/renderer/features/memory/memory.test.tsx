import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { MemoryRow } from '../../types/ipc';
import { MemoryPage } from './MemoryPage';
import { applyFilter, confidenceText, embeddingLine, embeddingPercent, errorOf, fromRecall, fromRow, isMaybe, listArgs, marksFrom, reasonText } from './logic';

function row(over: Partial<MemoryRow> = {}): MemoryRow {
  return {
    id: 1,
    uid: 'm_1',
    type: 'preference',
    text_original: 'Prefers tea over coffee',
    origin: 'stated',
    source: 'user_said',
    confidence: 1,
    status: 'active',
    pinned: 0,
    recorded_at: Date.UTC(2026, 10, 2),
    updated_at: Date.UTC(2026, 10, 3),
    superseded_by: null,
    ...over,
  };
}

const status = (over: Record<string, unknown> = {}) => ({
  ok: true,
  enabled: true,
  ready: true,
  paused: false,
  stats: { memories: 2, candidates: 1, pinned: 0, sessions: 4, turns: 30, openIntentions: 0 },
  pinned: { count: 0, chars: 0, max: 12, maxChars: 1200 },
  embeddings: { enabled: true, state: 'ready', model: 'nomic-embed-text', indexed: 3, total: 4, lastError: '' },
  ...over,
});

describe('memory logic', () => {
  it('maps origin to a source when an old row has none', () => {
    expect(fromRow(row({ source: null, origin: 'manual' })).source).toBe('user_said');
    expect(fromRow(row({ source: null, origin: 'assistant_tool' })).source).toBe('tool');
    expect(fromRow(row({ source: null, origin: 'imported' })).source).toBe('imported');
    expect(fromRow(row({ source: null, origin: 'weird' })).source).toBe('legacy');
    expect(fromRow(row({ pinned: 1 })).pinned).toBe(true);
  });

  it('treats inferred and candidate memories as maybe', () => {
    expect(isMaybe(fromRow(row({ source: 'inferred' })))).toBe(true);
    expect(isMaybe(fromRow(row({ status: 'candidate', source: 'tool' })))).toBe(true);
    expect(isMaybe(fromRow(row()))).toBe(false);
    const items = [fromRow(row()), fromRow(row({ id: 2, source: 'inferred' }))];
    expect(applyFilter(items, 'maybe').map((m) => m.id)).toEqual([2]);
    expect(applyFilter(items, 'current')).toHaveLength(2);
  });

  it('builds list arguments per filter', () => {
    expect(listArgs('pinned')).toMatchObject({ status: ['active'], pinned: true });
    expect(listArgs('replaced')).toMatchObject({ status: ['superseded'] });
    expect(listArgs('current').status).toEqual(['active', 'candidate']);
  });

  it('keeps only memories from a recall', () => {
    expect(fromRecall({ kind: 'turn', id: 3, text: 'x' })).toBeNull();
    expect(fromRecall({ kind: 'memory', id: 4, text: 'y', source: 'inferred', past: true })).toMatchObject({ id: 4, status: 'superseded', source: 'inferred' });
  });

  it('marks contradiction and replacement from the history', () => {
    const m = fromRow(row());
    expect(marksFrom([], m)).toEqual({ contradicted: false, replaced: false });
    expect(marksFrom([{ id: 1, ts: 1, actor: 'system', op: 'contradiction' }], m).contradicted).toBe(true);
    expect(marksFrom([], fromRow(row({ status: 'superseded', superseded_by: 9 }))).replaced).toBe(true);
  });

  it('turns reason codes into sentences', () => {
    expect(reasonText('pin_limit_count:12')).toContain('12');
    expect(reasonText('paused')).toMatch(/paused/i);
    expect(errorOf({ ok: true })).toBe('');
    expect(errorOf({ ok: false, reason: 'error', error: 'disk full' })).toBe('disk full');
    expect(errorOf({ ok: false, code: 'no_bridge', message: 'No app' })).toBe('No app');
  });

  it('describes embeddings', () => {
    expect(confidenceText(0.6)).toBe('60%');
    expect(embeddingLine({ enabled: true, state: 'ready', model: 'm', indexed: 3, total: 4 })).toBe('Ready · 3 of 4 indexed');
    expect(embeddingLine({ enabled: false, state: 'off', model: 'm', indexed: 0, total: 0 })).toMatch(/^Off/);
    expect(embeddingPercent({ enabled: true, state: 'ready', model: 'm', indexed: 3, total: 4 })).toBe(75);
    expect(embeddingPercent(undefined)).toBe(0);
  });
});

function setup(answers: Record<string, unknown> = {}) {
  let rows = [row(), row({ id: 2, text_original: 'Probably works night shifts', source: 'inferred', status: 'candidate', confidence: 0.6 })];
  const bridge = fakeBridge({
    'memory:status': () => status(),
    'memory:list': () => ({ ok: true, items: rows }),
    'memory:detail': ({ id }: { id: number }) => ({
      ok: true,
      memory: rows.find((r) => r.id === id),
      evidence: [{ id: 1, quote: 'I like tea more', turn_ts: Date.UTC(2026, 10, 2) }],
      history: [
        { id: 2, ts: Date.UTC(2026, 10, 2), actor: 'system', op: 'contradiction', cause: 'subject_key' },
        { id: 1, ts: Date.UTC(2026, 10, 1), actor: 'voice', op: 'add' },
      ],
    }),
    'memory:forget': ({ id }: { id: number }) => {
      rows = rows.filter((r) => r.id !== id);
      return { ok: true };
    },
    'memory:pin': () => ({ ok: true }),
    'memory:update': () => ({ ok: true, id: 1 }),
    'memory:remember': () => ({ ok: true, id: 3, message: 'Saved to memory.' }),
    'memory:recall': () => ({ ok: true, semantic: true, items: [{ kind: 'memory', id: 1, text: 'Prefers tea over coffee', source: 'user_said' }, { kind: 'turn', id: 7, text: 'talk' }] }),
    'memory:set-paused': ({ paused }: { paused: boolean }) => ({ ok: true, paused }),
    'memory:embed-reindex': () => ({ indexed: 1 }),
    ...answers,
  });
  const user = userEvent.setup();
  render(<MemoryPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
  return { ...bridge, user };
}

describe('Memory page', () => {
  it('lists memories with provenance, confidence and status', async () => {
    setup();
    expect(await screen.findByText('Prefers tea over coffee')).toBeTruthy();
    const list = screen.getByRole('list');
    expect(within(list).getByText('You said')).toBeTruthy();
    expect(within(list).getByText('Inferred (maybe)')).toBeTruthy();
    expect(within(list).getByText('60% sure')).toBeTruthy();
    expect(screen.getByText('Ready · 3 of 4 indexed')).toBeTruthy();
  });

  it('opens a memory with its quote, history and contradiction mark, then forgets it after confirming', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByText('Prefers tea over coffee'));
    expect(await screen.findByText(/I like tea more/)).toBeTruthy();
    expect(screen.getByText('Contradicted')).toBeTruthy();
    expect(screen.getByText('A newer memory says something different')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Forget$/ }));
    expect(invoke).not.toHaveBeenCalledWith('memory:forget', expect.anything());
    await user.click(within(screen.getByRole('group', { name: 'Forget this?' })).getByRole('button', { name: 'Forget' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:forget', { id: 1, hard: false }));
    await waitFor(() => expect(screen.queryByText('Prefers tea over coffee')).toBeNull());
  });

  it('edits and pins through the memory service', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByText('Prefers tea over coffee'));
    await user.click(await screen.findByRole('button', { name: /Edit/ }));
    const box = screen.getByLabelText('Memory text');
    await user.clear(box);
    await user.type(box, 'Prefers green tea');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:update', { id: 1, patch: { text: 'Prefers green tea' } }));
    await user.click(screen.getByRole('button', { name: /Pin/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:pin', { id: 1, pinned: true }));
  });

  it('adds a memory as something the user said', async () => {
    const { user, invoke } = setup();
    await user.type(await screen.findByLabelText('Something Jarvis should know'), 'My sister is Rina');
    await user.click(screen.getByRole('button', { name: /Remember/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:remember', { text: 'My sister is Rina', source: 'user', pin: false }));
    expect(await screen.findByText('Saved to memory.')).toBeTruthy();
  });

  it('searches with hybrid recall and shows only memories', async () => {
    const { user, invoke } = setup();
    await user.type(await screen.findByLabelText('Search memories'), 'tea');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:recall', expect.objectContaining({ query: 'tea', kinds: ['memory'] })));
    expect(await screen.findByText(/1 found for “tea” · by words and meaning/)).toBeTruthy();
  });

  it('shows memory upkeep spend and changes the monthly limit', async () => {
    const digest = { enabled: true, hasModel: true, spentThisMonthUsd: 0.0123, monthlyCapUsd: 1 };
    const { user, invoke } = setup({
      'memory:status': () => status({ digest }),
      'memory:set-digest-cap': ({ usd }: { usd: number }) => ({ ok: true, monthlyCapUsd: usd }),
    });
    expect(await screen.findByText(/Spent this month: \$0\.0123/)).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Monthly limit for memory upkeep' }));
    await user.click(screen.getByRole('option', { name: '$2.00' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-digest-cap', { usd: 2 }));
    expect(await screen.findByText('Limit saved.')).toBeTruthy();
  });

  it('pauses memory and reindexes', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByLabelText('Pause memory'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-paused', { paused: true }));
    await user.click(screen.getByRole('button', { name: /Index now/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:embed-reindex'));
    expect(await screen.findByText('Indexed 1 more.')).toBeTruthy();
  });

  it('backs up now and names the file; a failed backup is said plainly', async () => {
    const { user, invoke } = setup({ 'memory:backup': { ok: true, file: 'C:\\data\\memory\\backups\\memory-2026-12-14.db', size: 4096 } });
    await user.click(await screen.findByRole('button', { name: 'Back up now' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:backup'));
    expect(await screen.findByText(/Backup saved: .*memory-2026-12-14\.db/)).toBeTruthy();
  });

  it('does not claim a backup that was not made', async () => {
    const { user } = setup({ 'memory:backup': { ok: false, reason: 'disk full' } });
    await user.click(await screen.findByRole('button', { name: 'Back up now' }));
    expect(await screen.findByText('The backup could not be made.')).toBeTruthy();
    expect(screen.queryByText(/Backup saved/)).toBeNull();
  });

  it('imports a file and says how many were new; a file with nothing in it is said plainly', async () => {
    const { user, invoke } = setup({ 'memory:import': { ok: true, added: 3, skipped: 2, kind: 'text' } });
    await user.click(await screen.findByRole('button', { name: 'Import…' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:import'));
    expect(await screen.findByText('Imported: 3 new, 2 already there.')).toBeTruthy();
  });

  it('says so when the chosen file holds nothing to remember', async () => {
    const { user } = setup({ 'memory:import': { ok: false, reason: 'bad_file' } });
    await user.click(await screen.findByRole('button', { name: 'Import…' }));
    expect(await screen.findByText('Nothing to remember was found in that file.')).toBeTruthy();
  });

  it('says so plainly when memory is off', async () => {
    setup({ 'memory:status': { ok: true, enabled: false, ready: false, reason: 'not_initialised' } });
    expect(await screen.findByText(/Memory is not running in this app/)).toBeTruthy();
  });
});
