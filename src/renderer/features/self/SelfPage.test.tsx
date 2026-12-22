// The Self page (docs/SELF_AWARENESS_PLAN.md SW-12): its states (loading, off, locked, not allowed,
// failed, a part not read, nothing recorded) and that every value on it comes from an IPC answer.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createIpcClient } from '../../services/ipc';
import { SCREENS } from '../../services/uiCommands';
import { TopBar } from '../../components/TopBar';
import { fakeBridge } from '../../test/fakes';
import { PAGE_BN, PAGE_EN } from './pageStrings';
import { reasonText, SelfPage } from './SelfPage';

afterEach(cleanup);

const FILE = fileURLToPath(import.meta.url).replace(/\\/g, '/');
const HERE = FILE.slice(0, FILE.lastIndexOf('/') + 1);

const AT = new Date(2026, 11, 20, 12, 0, 0).getTime();
const STATE = { ok: true, enabled: true, parts: {}, job: { lastRollUpAt: null, lastPruneAt: null } };
const notRead = (reason: string) => ({ at: AT, ok: false, reason });

const IDENTITY = {
  at: AT,
  ok: true,
  configured: { at: AT, ok: true, assistantName: 'Nova', purpose: null, character: { chosen: false }, language: 'en', localOnly: false, rulesMode: 'enforce', unread: { purpose: 'not_measured' } },
  actual: { at: AT, ok: true, appVersion: '1.2.3', os: { name: 'windows', arch: 'x64', release: '10.0' }, brain: { provider: 'anthropic', model: 'model-x', basis: 'config' }, engines: [{ name: 'voice', state: 'running', running: true }] },
  persona: { at: AT, ok: true, isRole: true, chosen: false },
};
const ENVIRONMENT = {
  at: AT,
  ok: true,
  system: { at: AT, ok: true, cpu: { percent: 12, cores: 8 }, memory: { totalBytes: 16 * 1024 ** 3, usedBytes: 8 * 1024 ** 3 }, disk: null, online: true, unread: { disk: 'not_measured' } },
  engines: { at: AT, ok: true, items: [{ name: 'voice', state: 'running' }] },
  database: { at: AT, ok: true, enabled: true, open: true },
  internet: notRead('local_only'),
  services: notRead('not_measured'),
  summary: { at: AT, ok: true, state: 'partial', problems: [], attention: [], unread: [{ part: 'doctor', reason: 'not_measured' }] },
};
const PROPOSAL = {
  id: 7,
  kind: 'tool_failing',
  subject: 'send_mail',
  state: 'open',
  title: 'A tool keeps failing: send_mail',
  seen: 'send_mail failed 6 of 14 calls in the last 7 days (42.9 %).',
  suggestion: 'Check what this tool needs.',
  place: 'tools',
  ts: AT,
};
const EMPTY_DECISIONS = { at: AT, ok: true, days: 7, total: 0, counted: 0, partial: false, byKind: {}, byConfidence: {}, byResult: {}, openUnknowns: { records: 0, items: [] }, recent: [] };
const EMPTY_REFLECTIONS = { at: AT, ok: true, days: 7, total: 0, counted: 0, partial: false, byAchieved: {}, withMistakes: 0, recent: [], lastMistake: null };

type Answers = Record<string, unknown>;

/** A bridge that answers like the main process: `parts` by part name, `records` by kind. */
function world({ state = STATE, parts = {}, records = {}, extra = {} }: { state?: unknown; parts?: Answers; records?: Answers; extra?: Answers } = {}) {
  return fakeBridge({
    'self:get-state': state,
    'self:read': (args: unknown) => {
      const part = (args as { part: string }).part;
      const data = parts[part] ?? notRead('not_measured');
      return (data as { code?: string }).code ? data : { ok: true, part, data };
    },
    'self:records': (args: unknown) => {
      const kind = (args as { kind: string }).kind;
      const got = records[kind];
      const data = typeof got === 'function' ? (got as () => unknown)() : (got ?? notRead('not_measured'));
      return { ok: true, kind, data };
    },
    ...extra,
  });
}

const open = async (tab: string) => userEvent.click(await screen.findByRole('tab', { name: tab }));
const row = (id: string) => document.querySelector(`[data-row="${id}"]`) as HTMLElement;

describe('Self page: the page states', () => {
  it('loading first, then the sections once the switch was read', async () => {
    let answer: (v: unknown) => void = () => {};
    const { bridge } = world({ state: () => new Promise((resolve) => (answer = resolve)), parts: { identity: IDENTITY, environment: ENVIRONMENT } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    expect(screen.getByText(PAGE_EN.loading)).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    await act(async () => answer(STATE));
    expect(await screen.findByRole('tab', { name: PAGE_EN.tabOverview })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([PAGE_EN.tabOverview, PAGE_EN.tabAbilities, PAGE_EN.tabMemory, PAGE_EN.tabWork, PAGE_EN.tabThinking, PAGE_EN.tabImprove]);
  });

  it.each([
    ['off', { ...STATE, enabled: false }, PAGE_EN.stateOff],
    ['locked', { ok: false, code: 'locked' }, PAGE_EN.stateLocked],
    ['not allowed', { ok: false, code: 'not_allowed' }, PAGE_EN.stateNotAllowed],
  ])('%s: the reason is said and nothing is read or shown', async (_name, state, text) => {
    const { bridge, invoke } = world({ state, parts: { identity: IDENTITY } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText('Nova')).toBeNull();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['self:get-state']);
  });

  it('a failed read offers a retry, and the retry reads again', async () => {
    let fail = true;
    const { bridge } = world({ state: () => (fail ? { ok: false, code: 'failed' } : STATE), parts: { identity: IDENTITY, environment: ENVIRONMENT } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    expect(await screen.findByText(PAGE_EN.stateFailed)).toBeTruthy();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: PAGE_EN.retry }));
    expect(await screen.findByText('Nova')).toBeTruthy();
  });
});

describe('Self page: real values, and "not measured" where there is none', () => {
  it('identity and system come from the answers; a missing value is never a zero or a default', async () => {
    const { bridge } = world({ parts: { identity: IDENTITY, environment: ENVIRONMENT } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await screen.findByText('Nova');
    expect(row('model').textContent).toContain('anthropic · model-x');
    expect(row('model').textContent).toContain(PAGE_EN.basisConfig);
    expect(row('purpose').textContent).toContain(PAGE_EN.notMeasured);
    expect(row('character').textContent).toContain(PAGE_EN.characterNone);
    expect(row('version').textContent).toContain('1.2.3');
    await waitFor(() => expect(row('cpu')).toBeTruthy());
    expect(row('cpu').textContent).toContain('12 %');
    expect(row('ram').textContent).toContain('8.0 GB');
    expect(row('disk').textContent).toContain(PAGE_EN.notMeasured);
    expect(row('disk').textContent).not.toMatch(/\b0\b/);
    expect(row('internet').textContent).toContain(PAGE_EN.rLocalOnly);
    expect(row('services').textContent).toContain(PAGE_EN.rNotMeasured);
    expect(row('health').textContent).toContain(PAGE_EN.hPartial);
    expect(document.querySelector('[data-unread]')?.textContent).toContain('doctor');
  });

  it('a part that was not read shows why, not an empty table', async () => {
    const { bridge } = world({ parts: { identity: notRead('not_allowed'), environment: notRead('off') } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    expect(await screen.findByText(reasonText('not_allowed'))).toBeTruthy();
    expect(await screen.findByText(reasonText('off'))).toBeTruthy();
    expect(document.querySelector('[data-section="identity"]')).toBeNull();
    // A reason the page does not know is shown as it came.
    expect(reasonText('odd_reason')).toContain('odd_reason');
  });

  it('capabilities: the counts and the reasons as the registry gave them; unknown is not "unavailable"', async () => {
    const capabilities = {
      at: AT,
      ok: true,
      items: [
        { id: 'engine.browser', group: 'engine', label: 'Use the browser', available: true },
        { id: 'tools.mail', group: 'tools', label: 'Send mail', available: false, reason: 'not_connected', alternative: 'Draft it as a note.' },
        { id: 'model.images', group: 'model', label: 'See images', available: null, reason: 'not_measured' },
      ],
      sources: { platform: { ok: false, reason: 'not_measured' } },
      counts: { total: 3, available: 1, unavailable: 1, unknown: 1 },
    };
    const { bridge } = world({ parts: { capabilities } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabAbilities);
    expect((await screen.findByText('Send mail')).closest('li')?.textContent).toContain('not connected');
    expect(document.querySelector('[data-counts]')?.textContent).toBe('1 available, 1 not available, 1 not known');
    expect(within(document.querySelector('[data-section="unknown"]') as HTMLElement).getByText('See images')).toBeTruthy();
    expect(within(document.querySelector('[data-section="unavailable"]') as HTMLElement).queryByText('See images')).toBeNull();
    expect(screen.getByText(/platform/)).toBeTruthy();
  });

  it('memory and work: each list says for itself whether it was read', async () => {
    const memory = {
      at: AT,
      ok: false,
      reason: 'error',
      memory: { at: AT, ok: true, state: 'paused', paused: true },
      counts: { at: AT, ok: true, totals: { live: 3 }, bySource: { user_said: 2, inferred: 1 } },
      pinned: { at: AT, ok: true, count: null, unread: { count: 'not_measured' } },
      lowConfidence: { at: AT, ok: true, count: 1 },
      stale: notRead('error'),
      conflicts: { at: AT, ok: true, count: 0, truncated: false },
    };
    const goals = { at: AT, ok: true, partial: true, unread: ['todos'], totals: { active: 1, pending: 0, blocked: 1, done: 0, finished_unverified: 0, failed: 0, cancelled: 0 }, ownership: { checked: false, reason: 'off' }, items: [{ id: 'wf1', title: 'File the tax form', state: 'blocked', waitsOn: 'your approval', blockedReason: 'waiting_for_approval' }] };
    const behaviour = { at: AT, ok: true, today: { at: AT, ok: true, day: '2026-12-20', rows: [{ measure: 'tasks_done', value: 2, reason: null }, { measure: 'claims_held', value: null, reason: 'not_measured' }] }, patterns: { at: AT, ok: true, windowDays: 7, patterns: [] }, lessons: notRead('not_measured') };
    const { bridge } = world({ parts: { memory, goals, behaviour } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabMemory);
    await waitFor(() => expect(row('live')).toBeTruthy());
    expect(row('state').textContent).toContain(PAGE_EN.memPaused);
    expect(row('live').textContent).toContain('3');
    expect(row('bySource').textContent).toContain('user said 2 · inferred 1');
    expect(row('pinned').textContent).toContain(PAGE_EN.notMeasured);
    expect(row('stale').textContent).toContain(PAGE_EN.rError);
    expect(row('conflicts').textContent).toMatch(/0$/); // a real zero: the list was read and is empty

    await open(PAGE_EN.tabWork);
    expect(await screen.findByText('File the tax form')).toBeTruthy();
    expect(row('blocked').textContent).toMatch(/1$/);
    expect(document.querySelector('[data-unread]')?.textContent).toContain('todos');
    expect(row('tasks_done').textContent).toMatch(/2$/);
    expect(row('claims_held').textContent).toContain(PAGE_EN.notMeasured);
    expect(screen.getByText(PAGE_EN.patternsNone.replace('{days}', '7'))).toBeTruthy();
    expect(screen.getByText(reasonText('not_measured'))).toBeTruthy();
  });

  it('thinking: nothing recorded is said plainly, and "no mistake recorded" is not "no mistake"', async () => {
    const { bridge } = world({ records: { decisions: EMPTY_DECISIONS, reflections: EMPTY_REFLECTIONS } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabThinking);
    expect(await screen.findByText(PAGE_EN.lastMistakeNone)).toBeTruthy();
    expect(screen.getAllByText(PAGE_EN.nothing)).toHaveLength(2);
    expect(document.querySelector('[data-section="decisions"]')).toBeNull();
  });

  it('thinking: the records as kept; a record with no result says so; a turn keeps no words', async () => {
    const decisions = {
      ...EMPTY_DECISIONS,
      total: 2,
      counted: 2,
      byConfidence: { medium: 1, high: 1 },
      openUnknowns: { records: 1, items: [] },
      recent: [
        { id: 2, ts: AT, kind: 'risky_step', objective: 'Use the tool Bash', confidence: 'high', result: 'not_run' },
        { id: 1, ts: AT, kind: 'task_start', objective: 'Collect the three supplier quotes', confidence: 'medium', result: null },
      ],
    };
    const mistake = { id: 4, ts: AT, taskId: 'turn-1-1', objective: null, outcome: 'The turn ended as completed.', achieved: 'some', mistakes: [{ kind: 'tool_failed', tool: 'Read', class: 'not_found' }] };
    const reflections = { ...EMPTY_REFLECTIONS, total: 1, counted: 1, withMistakes: 1, recent: [mistake], lastMistake: mistake };
    const { bridge } = world({ records: { decisions, reflections } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabThinking);
    const first = (await screen.findByText(/Collect the three supplier quotes/)).closest('li') as HTMLElement;
    expect(first.textContent).toContain(PAGE_EN.kTaskStart);
    expect(first.textContent).toContain(PAGE_EN.resNone);
    expect((screen.getByText(/Use the tool Bash/).closest('li') as HTMLElement).textContent).toContain(PAGE_EN.resNotRun);
    expect(row('confidence').textContent).toContain('medium 1 · high 1');
    expect(row('unknowns').textContent).toMatch(/1$/);
    const last = document.querySelector('[data-section="last-mistake"]') as HTMLElement;
    expect(last.textContent).toContain(PAGE_EN.turn);
    expect(last.textContent).toContain('tool failed · Read · not found');
  });
});

describe('Self page: review fixes', () => {
  it('a database part with no "open" field is "not measured", and an empty list is "nothing recorded"', async () => {
    const environment = { ...ENVIRONMENT, database: { at: AT, ok: true, enabled: true }, engines: { at: AT, ok: true, items: [] }, services: { at: AT, ok: true, items: [] } };
    const { bridge } = world({ parts: { identity: IDENTITY, environment } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await waitFor(() => expect(row('database')).toBeTruthy());
    // The identity section has an "engines" row of its own: these are the system section's.
    const system = (id: string) => document.querySelector(`[data-section="environment"] [data-row="${id}"]`) as HTMLElement;
    expect(system('database').textContent).toContain(PAGE_EN.notMeasured);
    expect(system('database').textContent).not.toContain(PAGE_EN.dbClosed);
    expect(system('engines').textContent).toBe(`${PAGE_EN.engines}${PAGE_EN.nothing}`);
    expect(system('services').textContent).toBe(`${PAGE_EN.services}${PAGE_EN.nothing}`);
  });

  it('a database the part says is closed is shown as closed', async () => {
    const { bridge } = world({ parts: { identity: IDENTITY, environment: { ...ENVIRONMENT, database: { at: AT, ok: true, enabled: true, open: false } } } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await waitFor(() => expect(row('database')).toBeTruthy());
    expect(row('database').textContent).toContain(PAGE_EN.dbClosed);
  });

  it('a recorded mistake keeps its number and its detail', async () => {
    const mistake = {
      id: 4, ts: AT, taskId: 'turn-1-1', objective: null, outcome: 'The turn ended as completed.', achieved: 'none',
      mistakes: [{ kind: 'step_refused', times: 3 }, { kind: 'task_failed', class: 'other', detail: 'the disk was full' }, { kind: 'tool_failed', tool: 'Read', times: 2, class: null, classReason: 'not_measured' }],
    };
    const reflections = { ...EMPTY_REFLECTIONS, total: 1, counted: 1, withMistakes: 1, recent: [mistake], lastMistake: mistake };
    const { bridge } = world({ records: { decisions: EMPTY_DECISIONS, reflections } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabThinking);
    const last = (await waitFor(() => document.querySelector('[data-section="last-mistake"]') as HTMLElement)) as HTMLElement;
    expect(last.textContent).toContain(`step refused · ${PAGE_EN.times.replace('{count}', '3')}`);
    expect(last.textContent).toContain('task failed · other · the disk was full');
    expect(last.textContent).toContain(`tool failed · Read · ${PAGE_EN.times.replace('{count}', '2')}`);
  });

  it('a proposal says when it was seen and whether the last check still found it', async () => {
    const LATER = AT + 86400000;
    const items = [
      { ...PROPOSAL, id: 1, stillFound: null, stillFoundReason: 'not_rechecked', checkedAt: null, seenNow: null },
      { ...PROPOSAL, id: 2, title: '4 memory conflicts are waiting', stillFound: false, checkedAt: LATER, seenNow: null },
      { ...PROPOSAL, id: 3, stillFound: true, checkedAt: LATER, seenNow: 'send_mail failed 9 of 20 calls in the last 7 days (45 %).' },
      { ...PROPOSAL, id: 4 }, // a record from before the check existed
    ];
    const { bridge } = world({ records: { proposals: { at: AT, ok: true, total: 4, items }, snapshot: { at: AT, ok: true, recorded: false } } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    const check = (id: number) => document.querySelector(`[data-proposal="${id}"] [data-recheck]`) as HTMLElement;
    await waitFor(() => expect(check(1)).toBeTruthy());
    expect([check(1).dataset.recheck, check(1).textContent]).toEqual(['none', PAGE_EN.notRechecked]);
    expect([check(4).dataset.recheck, check(4).textContent]).toEqual(['none', PAGE_EN.notRechecked]);
    expect(check(2).dataset.recheck).toBe('gone');
    expect(check(2).textContent).toBe(PAGE_EN.noLongerFound.replace('{when}', '2026-12-21 12:00'));
    expect(check(3).dataset.recheck).toBe('found');
    expect(check(3).textContent).toContain(PAGE_EN.stillFound.replace('{when}', '2026-12-21 12:00'));
    expect(check(3).textContent).toContain('send_mail failed 9 of 20 calls');
    // The creation time is named as the time it was seen, not left as a bare clock.
    expect((document.querySelector('[data-proposal="2"]') as HTMLElement).textContent).toContain(PAGE_EN.seenOn.replace('{when}', '2026-12-20 12:00'));
  });
});

describe('Self page: proposals, the snapshot and Clear', () => {
  it('Accept is the person\'s own press: one call, and the page says nothing was changed for them', async () => {
    let state = 'open';
    const { bridge, invoke } = world({
      records: { proposals: () => ({ at: AT, ok: true, total: 1, items: [{ ...PROPOSAL, state }] }), snapshot: { at: AT, ok: true, recorded: false } },
      extra: {
        'self:proposal-decide': (args: unknown) => {
          state = (args as { decision: string }).decision;
          return { ok: true, id: 7, state, applied: false };
        },
      },
    });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    expect(await screen.findByText(/send_mail failed 6 of 14 calls/)).toBeTruthy();
    expect(screen.getByText(PAGE_EN.proposalsIntro)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: PAGE_EN.accept }));
    expect(invoke).toHaveBeenCalledWith('self:proposal-decide', { id: 7, decision: 'accepted' });
    expect(await screen.findByText(PAGE_EN.acceptedNote.replace('{place}', PAGE_EN.placeTools))).toBeTruthy();
    // The list was read again: accepted, no Accept button, still dismissable.
    await waitFor(() => expect(document.querySelector('[data-proposal="7"]')?.getAttribute('data-state')).toBe('accepted'));
    expect(screen.queryByRole('button', { name: PAGE_EN.accept })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: PAGE_EN.dismiss }));
    expect(invoke).toHaveBeenCalledWith('self:proposal-decide', { id: 7, decision: 'dismissed' });
    await waitFor(() => expect(screen.queryByRole('button', { name: PAGE_EN.dismiss })).toBeNull());
    // Nothing but the two decisions and reads was ever sent.
    const sent = new Set(invoke.mock.calls.map((c) => c[0]));
    expect([...sent].sort()).toEqual(['self:get-state', 'self:proposal-decide', 'self:read', 'self:records']);
  });

  it('a refused decision is said, and the proposal stays as it was', async () => {
    const { bridge } = world({
      records: { proposals: { at: AT, ok: true, total: 1, items: [PROPOSAL] }, snapshot: { at: AT, ok: true, recorded: false } },
      extra: { 'self:proposal-decide': { ok: false, code: 'not_allowed' } },
    });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    await userEvent.click(await screen.findByRole('button', { name: PAGE_EN.dismiss }));
    expect((await screen.findByRole('alert')).textContent).toBe(PAGE_EN.notAllowed);
    expect(document.querySelector('[data-proposal="7"]')?.getAttribute('data-state')).toBe('open');
  });

  it('no proposals and no snapshot: "nothing recorded"; a snapshot taken too soon says it was not kept', async () => {
    let snap: unknown = { at: AT, ok: true, recorded: false };
    const { bridge, invoke } = world({
      records: { proposals: { at: AT, ok: true, total: 0, items: [] }, snapshot: () => snap },
      extra: { 'self:snapshot-now': () => ({ ok: true, stored: { ok: false, reason: 'too_soon' }, unread: [] }) },
    });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    expect(await screen.findByText(PAGE_EN.snapNone)).toBeTruthy();
    expect(screen.getByText(PAGE_EN.nothing)).toBeTruthy();
    snap = { at: AT, ok: true, recorded: true, id: 1, ts: AT, cause: 'manual', unread: [{ part: 'memory', reason: 'not_allowed' }], parts: {} };
    await userEvent.click(screen.getByRole('button', { name: PAGE_EN.snapNow }));
    expect(invoke).toHaveBeenCalledWith('self:snapshot-now');
    expect(await screen.findByText(PAGE_EN.snapTooSoon)).toBeTruthy();
    await waitFor(() => expect(row('last')).toBeTruthy());
    expect(row('last').textContent).toContain('2026-12-20 12:00');
    expect(row('unread').textContent).toContain('memory (not allowed)');
  });

  it('the records are read again when the main process says they changed', async () => {
    let items: unknown[] = [];
    const { bridge, emit } = world({ records: { proposals: () => ({ at: AT, ok: true, total: items.length, items }), snapshot: { at: AT, ok: true, recorded: false } } });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    await screen.findByText(PAGE_EN.nothing);
    items = [PROPOSAL];
    await act(async () => emit('self:event', { type: 'changed', what: 'decisions' }));
    expect(screen.queryByText(PROPOSAL.title)).toBeNull();
    await act(async () => emit('self:event', { type: 'changed', what: 'proposals' }));
    expect(await screen.findByText(PROPOSAL.title)).toBeTruthy();
  });

  it('Clear asks first, then says the real number', async () => {
    const { bridge, invoke } = world({
      records: { proposals: { at: AT, ok: true, total: 0, items: [] }, snapshot: { at: AT, ok: true, recorded: false } },
      extra: { 'self:clear': { ok: true, table: 'all', deleted: { self_decisions: 4, self_events: 1 }, total: 5, recorded: true } },
    });
    render(<SelfPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await open(PAGE_EN.tabImprove);
    await userEvent.click(await screen.findByRole('button', { name: PAGE_EN.clear }));
    expect(invoke).not.toHaveBeenCalledWith('self:clear', expect.anything());
    await userEvent.click(screen.getByRole('button', { name: PAGE_EN.clearYes }));
    expect(invoke).toHaveBeenCalledWith('self:clear', { table: 'all' });
    expect(await screen.findByText(PAGE_EN.cleared.replace('{count}', '5'))).toBeTruthy();
  });
});

describe('Self page: where it is shown, and its words', () => {
  it('the button beside Status is there only when the app says so', () => {
    const { rerender } = render(<TopBar onSettings={() => {}} page={null} onPage={() => {}} />);
    expect(document.querySelector('[data-page="self"]')).toBeNull();
    expect(document.querySelector('[data-page="status"]')).toBeTruthy();
    rerender(<TopBar onSettings={() => {}} page={null} onPage={() => {}} selfPage />);
    const button = document.querySelector('[data-page="self"]') as HTMLElement;
    expect(button.textContent).toBe(PAGE_EN.nav);
    expect(button.previousElementSibling?.getAttribute('data-page')).toBe('status');
  });

  it('the brain\'s show_screen list does not gain the page', () => {
    expect((SCREENS as readonly string[]).includes('self')).toBe(false);
  });

  it('every string is in Bangla too, names no assistant, and claims no inner life', () => {
    expect(Object.keys(PAGE_BN).sort()).toEqual(Object.keys(PAGE_EN).sort());
    for (const text of [...Object.values(PAGE_BN), ...Object.values(PAGE_EN)]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/Jarvis|জার্ভিস/);
    }
    for (const [key, text] of Object.entries(PAGE_EN)) {
      const holes = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort();
      expect(holes(PAGE_BN[key as keyof typeof PAGE_BN])).toEqual(holes(text));
    }
    expect(PAGE_EN.intro).toMatch(/not conscious and has no feelings/);
    expect(PAGE_BN.intro).toMatch(/সচেতন নয়/);
  });

  it('uses the app\'s own controls: no native select, no corner bracket marks, no literal numbers of its own', () => {
    const source = readFileSync(`${HERE}SelfPage.tsx`, 'utf8');
    expect(source).not.toMatch(/<select\b/);
    expect(source).not.toMatch(/[⌜⌝⌞⌟┌┐└┘「」]|corner/i);
    expect(readFileSync(`${HERE}../../styles/self.css`, 'utf8')).not.toMatch(/corner|::before|::after/);
    // A missing number is never replaced by a zero in the page's own code.
    expect(source).not.toMatch(/\?\?\s*0\b|\|\|\s*0\b/);
  });
});
