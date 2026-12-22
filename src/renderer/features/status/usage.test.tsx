// Plan I4 and I10 on the Status page: usage per provider, per model and per kind of work, an
// estimate that is always marked as one, "not known" instead of $0, and the brain of the last turn.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { StatusPage } from './StatusPage';
import { UsageSection } from './UsageSection';
import { costNotes, costText, kindLabel, kindRows, lastTurnLine, modelRows, providerUsageRows } from './usageView';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { en } from '../../i18n/en';
import { bn } from '../../i18n/bn';
import { enScreens } from '../../i18n/en-screens';
import { bnScreens } from '../../i18n/bn-screens';
import type { UsageTotals } from '../../types/ipc';

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

afterEach(() => {
  cleanup();
  setLanguage('en');
});

/** The shape of jarvis_voice/usage.py `totals()`. */
const TOTALS: UsageTotals = {
  calls: 9,
  ok: 8,
  input_tokens: 12000,
  output_tokens: 3400,
  cache_read_tokens: 56000,
  cost_usd: 0.0312,
  est_cost_usd: 0.0061,
  unpriced_calls: 3,
  prices_as_of: '2026-12-20',
  by_provider: {
    anthropic: { calls: 4, input_tokens: 6000, output_tokens: 1500, cache_read_tokens: 56000, cost_usd: 0.0312, est_cost_usd: null, unpriced_calls: 0 },
    gemini: { calls: 2, input_tokens: 4000, output_tokens: 1200, cache_read_tokens: 0, cost_usd: null, est_cost_usd: 0.0061, unpriced_calls: 0 },
    ollama: { calls: 3, input_tokens: 2000, output_tokens: 700, cache_read_tokens: 0, cost_usd: null, est_cost_usd: null, unpriced_calls: 3 },
  },
  by_model: {
    'anthropic:claude-haiku-5-5': { provider: 'anthropic', model: 'claude-haiku-5-5', calls: 4, input_tokens: 6000, output_tokens: 1500, cache_read_tokens: 56000, cost_usd: 0.0312, est_cost_usd: null },
    'gemini:gemini-3.5-flash-lite': { provider: 'gemini', model: 'gemini-3.5-flash-lite', calls: 2, input_tokens: 4000, output_tokens: 1200, cache_read_tokens: 0, cost_usd: null, est_cost_usd: 0.0061 },
    'ollama:qwen3:8b': { provider: 'ollama', model: 'qwen3:8b', calls: 3, input_tokens: 2000, output_tokens: 700, cache_read_tokens: 0, cost_usd: null, est_cost_usd: null, unpriced_calls: 3 },
  },
  by_kind: {
    voice_turn: { calls: 5, input_tokens: 7000, output_tokens: 2000, cache_read_tokens: 56000, cost_usd: 0.03, est_cost_usd: null },
    research: { calls: 2, input_tokens: 4000, output_tokens: 1200, cost_usd: null, est_cost_usd: 0.0061 },
    memory_digest: { calls: 1, input_tokens: 500, output_tokens: 100, cost_usd: 0.0012, est_cost_usd: null },
    made_up_kind: { calls: 1, input_tokens: 500, output_tokens: 100, cost_usd: null, est_cost_usd: null },
  },
  last_turn: { ts: 1_800_000_000, provider: 'ollama', model: 'qwen3:8b', kind: 'voice_turn', ok: true, rung: 1 },
};

describe('the words for a cost (plan I4)', () => {
  it('a reported cost is a plain figure', () => {
    expect(costText({ cost_usd: 0.0312, est_cost_usd: null })).toBe('$0.0312');
  });

  it('an estimate always says it is one', () => {
    expect(costText({ cost_usd: null, est_cost_usd: 0.0061 })).toBe('about $0.0061 (estimate)');
  });

  it('both are shown apart, never as one sum', () => {
    expect(costText({ cost_usd: 1.5, est_cost_usd: 0.25 })).toBe('$1.50 reported + about $0.2500 (estimate)');
  });

  it('no figure is "not known", never $0', () => {
    for (const bucket of [{ cost_usd: null, est_cost_usd: null }, {}, null, undefined, { cost_usd: Number.NaN }]) {
      expect(costText(bucket as never)).toBe('not known');
    }
    // A real zero that the provider reported stays a zero.
    expect(costText({ cost_usd: 0 })).toBe('$0.0000');
  });
});

describe('the rows (plan I4)', () => {
  it('per model: provider and model, most calls first, with the cache and the marked cost', () => {
    const rows = modelRows(TOTALS);
    expect(rows.map((row) => row.name)).toEqual(['anthropic · claude-haiku-5-5', 'ollama · qwen3:8b', 'gemini · gemini-3.5-flash-lite']);
    expect(rows[0].line).toBe('anthropic · claude-haiku-5-5 — 4 calls · 6,000 in / 1,500 out / 56,000 cached tokens · cost $0.0312');
    expect(rows[1].line).toContain('cost not known');
    expect(rows[2].line).toContain('cost about $0.0061 (estimate)');
  });

  it('a model entry without its names is read from its key', () => {
    expect(modelRows({ by_model: { 'ollama:qwen3:8b': { calls: 1 } } })[0].name).toBe('ollama · qwen3:8b');
  });

  it('per kind: named in words; an unknown kind is "Other"', () => {
    const rows = kindRows(TOTALS);
    expect(rows.map((row) => row.name)).toEqual(['Voice turns', 'Deep research', 'Other', 'Memory digest']);
    expect(kindLabel('reflection')).toBe('Awareness thoughts');
    expect(kindLabel('<b>x</b>')).toBe('Other');
    // Plan I14: the engine's "recall_rephrase" calls (recall_retry.py) are named, not lumped under "Other".
    expect(kindLabel('recall_rephrase')).toBe('Memory search, other words');
  });

  it('per provider keeps the reported and the estimated cost apart', () => {
    const lines = providerUsageRows(TOTALS).map((row) => row.line);
    expect(lines[0]).toContain('anthropic — 4 calls');
    expect(lines.find((line) => line.startsWith('gemini'))).toContain('about $0.0061 (estimate)');
  });

  it('nothing to show is an empty list, not a crash', () => {
    expect(modelRows(null)).toEqual([]);
    expect(kindRows({})).toEqual([]);
    expect(providerUsageRows({ by_provider: { broken: null as never } })).toEqual([]);
  });
});

describe('the notes and the last turn (plan I4, I10)', () => {
  it('the estimate carries its date and says what it is not', () => {
    const [estimate, unpriced] = costNotes(TOTALS);
    expect(estimate).toContain('list prices as of 2026-12-20');
    expect(estimate).toContain('It is not a bill');
    expect(unpriced).toBe('3 calls have no cost figure: a local brain, the cloud plan, or a model that is not on the price list.');
  });

  it('no estimate and nothing unpriced: no note', () => {
    expect(costNotes({ cost_usd: 0.5, est_cost_usd: null, unpriced_calls: 0 })).toEqual([]);
    expect(costNotes(null)).toEqual([]);
    expect(costNotes({ unpriced_calls: 1 })).toEqual(['1 call has no cost figure: a local brain, the cloud plan, or a model that is not on the price list.']);
  });

  it('the last turn names the brain and its place on the ladder', () => {
    const when = () => '5 min ago';
    expect(lastTurnLine(TOTALS, when)).toBe('Last brain turn: ollama · qwen3:8b · spare brain 1 · 5 min ago');
    expect(lastTurnLine({ last_turn: { provider: 'anthropic', model: 'claude-haiku-5-5', rung: 0, ok: true, ts: 1 } }, when)).toBe('Last brain turn: anthropic · claude-haiku-5-5 · your main brain · 5 min ago');
    // An older line has no rung: nothing is guessed about the ladder.
    expect(lastTurnLine({ last_turn: { provider: 'gemini', model: 'gemini-3.8-flash', rung: null, ok: true } }, when)).toBe('Last brain turn: gemini · gemini-3.8-flash');
    expect(lastTurnLine({ last_turn: { provider: 'gemini', model: 'm', rung: 0, ok: false } }, when)).toBe('Last brain turn failed on gemini · m · your main brain');
    expect(lastTurnLine({ last_turn: null }, when)).toBe('');
    expect(lastTurnLine({}, when)).toBe('');
  });
});

describe('the usage block (plan I4, I10)', () => {
  const cell = (id: string) => document.querySelector(`[data-usage-total="${id}"] dd`)?.textContent;

  it('shows totals, the cache, both costs apart, the notes, and the three groupings', () => {
    render(<UsageSection totals={TOTALS} />);
    expect(cell('calls')).toBe('9');
    expect(cell('cached')).toBe('56,000');
    expect(cell('cost')).toBe('$0.0312');
    expect(cell('estimate')).toBe('about $0.0061 (estimate)');
    expect(document.querySelectorAll('[data-usage="note"]').length).toBe(2);
    expect(document.querySelector('[data-usage="last-turn"]')?.textContent).toContain('ollama · qwen3:8b · spare brain 1');
    expect(document.querySelectorAll('[data-usage="provider"]').length).toBe(3);
    expect(document.querySelectorAll('[data-usage="model"]').length).toBe(3);
    expect(document.querySelectorAll('[data-usage="kind"]').length).toBe(4);
    expect(document.querySelector('[data-usage-key="ollama:qwen3:8b"]')?.textContent).toContain('cost not known');
  });

  it('with no estimate there is no estimate cell, and an unknown cost is not a zero', () => {
    render(<UsageSection totals={{ calls: 2, ok: 2, input_tokens: 10, output_tokens: 2, cost_usd: null, est_cost_usd: null, unpriced_calls: 2 }} />);
    expect(cell('cost')).toBe('not known');
    expect(document.querySelector('[data-usage-total="estimate"]')).toBeNull();
    expect(document.body.textContent).not.toContain('$0');
    expect(document.querySelector('[data-usage="last-turn"]')).toBeNull();
  });

  it('an older engine answer (no new fields) still renders', () => {
    render(<UsageSection totals={{ calls: 1, ok: 1, input_tokens: 5, output_tokens: 1, cost_usd: 0.01, by_provider: { anthropic: { calls: 1, cost_usd: 0.01 } } }} />);
    expect(cell('cost')).toBe('$0.0100');
    expect(cell('cached')).toBe('0');
    expect(document.querySelectorAll('[data-usage="model"]').length).toBe(0);
  });

  it('is on the Status page, from voice-beta:usage', async () => {
    const answers = { 'voice-beta:usage': { ok: true, usage: TOTALS, health: null }, 'sidecars:status': { ok: true, sidecars: [] } };
    render(<StatusPage ipc={createIpcClient(fakeBridge(answers).bridge)} onClose={() => {}} />);
    await settle();
    expect(document.querySelector('[data-usage-key="gemini:gemini-3.5-flash-lite"]')?.textContent).toContain('(estimate)');
    expect(document.querySelector('[data-usage="last-turn"]')).not.toBeNull();
  });

  it('reads in Bangla', () => {
    setLanguage('bn');
    render(<UsageSection totals={TOTALS} />);
    expect(cell('estimate')).toContain('আনুমানিক');
    expect(document.querySelector('[data-usage="last-turn"]')?.textContent).toContain('বাড়তি ব্রেইন');
  });
});

describe('the strings (plan I4, I10)', () => {
  const english: Record<string, string> = { ...en, ...enScreens };
  const bangla: Record<string, string> = { ...bn, ...bnScreens };
  const keys = Object.keys(english).filter((key) => /^status\.(kind\.|usage\.|lastTurn|cost|tokensCached|estimateNote|unpriced|usageLine)/.test(key) || key.startsWith('route.'));

  it('the summary hint says who writes it when the local brain fails, and the status line says "brain turn"', () => {
    expect(english['route.summary.hint']).toContain('fails before it has written anything, the main brain writes it');
    expect(bangla['route.summary.hint']).toContain('ব্যর্থ হলে, মূল ব্রেইন লেখে');
    // Classic's spoken answers come from the live voice model, which is not logged: no "last answer".
    expect(english['status.lastTurn']).toBe('Last brain turn: {brain}');
    expect(bangla['status.lastTurn']).toContain('{brain}');
    expect(bangla['status.lastTurn']).not.toContain('উত্তর');
  });

  it('every new English string has a Bangla one', () => {
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) expect(bangla[key], key).toBeTruthy();
  });

  it('none of them names the assistant', () => {
    for (const key of keys) {
      expect(english[key], key).not.toMatch(/jarvis/i);
      expect(bangla[key], key).not.toMatch(/jarvis/i);
    }
  });
});
