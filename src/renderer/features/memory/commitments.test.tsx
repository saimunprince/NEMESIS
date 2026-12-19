import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { resetProactive } from '../../services/proactive';
import type { Commitment } from '../../types/ipc';
import { MemoryCommitments, commitmentError, dueLine, fromLocalInput, localInputValue, originLine, whoKey } from './MemoryCommitments';

const NOW = Date.now();
const HOUR = 60 * 60_000;

function item(over: Partial<Commitment> = {}): Commitment {
  const id = over.id ?? 1;
  return {
    id,
    uid: `i_${String(id).padStart(16, 'a')}`,
    what: 'kal dentist-ke phone korbo',
    whatEn: 'call the dentist',
    whoFor: '',
    dueTs: NOW + 2 * HOUR,
    due: false,
    nudged: false,
    by: 'digest',
    quote: 'kal dentist-ke phone korbo',
    createdAt: NOW - HOUR,
    from: { chat: 'Evening chat', channel: 'voice', day: NOW - HOUR },
    ...over,
  };
}

type Setup = { enabled?: boolean; items?: Commitment[]; state?: boolean; list?: () => unknown; forget?: (a: { id: number; uid: string }) => unknown };
function setup({ enabled = false, items = [item()], state = true, list, forget }: Setup = {}) {
  let on = enabled;
  let rows = items;
  const bridge = fakeBridge({
    'commitments:state': state ? () => ({ ok: true, settings: { enabled: on }, held: on ? '' : 'off' }) : undefined,
    'commitments:set': ({ enabled: next }: { enabled: boolean }) => {
      on = next;
      return { ok: true, settings: { enabled: on } };
    },
    'commitments:list': list ?? (() => (on ? { ok: true, items: rows } : { ok: false, code: 'off' })),
    'commitments:done': ({ id }: { id: number }) => {
      rows = rows.filter((r) => r.id !== id);
      return { ok: true };
    },
    'commitments:forget':
      forget ??
      (({ id }: { id: number }) => {
        rows = rows.filter((r) => r.id !== id);
        return { ok: true, id };
      }),
    'commitments:time': ({ id, dueTs }: { id: number; dueTs: number }) => {
      rows = rows.map((r) => (r.id === id ? { ...r, dueTs, nudged: false } : r));
      return { ok: true, id, dueTs };
    },
    'proactive:state': () => ({ ok: true, quiet: null, silenced: [], followUps: { enabled: true }, factors: { awareness: 1 } }),
    'proactive:dismiss': () => ({ ok: true, suppressed: false, opened: false }),
  });
  const user = userEvent.setup();
  render(<MemoryCommitments ipc={createIpcClient(bridge.bridge)} />);
  return { ...bridge, user };
}

afterEach(() => resetProactive());

describe('commitments helpers', () => {
  it('turns a datetime-local value into this PC\'s time and back', () => {
    const ms = new Date(2026, 11, 20, 9, 5).getTime();
    expect(localInputValue(ms)).toBe('2026-12-20T09:05');
    expect(fromLocalInput('2026-12-20T09:05')).toBe(ms);
    expect(fromLocalInput('tomorrow')).toBeNull();
  });

  it('says when it is due and where it came from', () => {
    expect(dueLine({ dueTs: null })).toBe('No time set');
    expect(dueLine({ dueTs: NOW + HOUR }, NOW)).toMatch(/^Due /);
    expect(dueLine({ dueTs: NOW - HOUR }, NOW)).toMatch(/^Was due /);
    expect(originLine({ from: { chat: 'Evening chat', channel: 'voice', day: NOW } })).toMatch(/^From “Evening chat”, /);
    expect(originLine({ from: { chat: '', channel: 'voice', day: NOW } })).toMatch(/^From a chat on /);
    expect(originLine({ from: { chat: '', channel: '', day: null } })).toBe('');
  });

  it('words refusals: switch off, lock, the memory scope\'s own sentence', () => {
    expect(commitmentError({ ok: true })).toBe('');
    expect(commitmentError({ ok: false, code: 'off' })).toBe('Commitments are off.');
    expect(commitmentError({ ok: false, code: 'locked' })).toMatch(/^Unlock/);
    expect(commitmentError({ ok: false, reason: 'bad_time' })).toBe('Pick a time in the future.');
    expect(commitmentError({ ok: false, reason: 'not_found' })).toMatch(/not in this memory any more/);
    expect(commitmentError({ ok: false, enabled: false, reason: 'not_private', message: 'Someone else may be here, so I will not use memory right now.' })).toMatch(/Someone else/);
  });
});

describe('whose list', () => {
  it('keys the person at the screen, the "one memory each" switch and who else is there', () => {
    const at = (profileId: string, present: string[], personMemory = true) => ({ type: 'state' as const, status: { enabled: true, personMemory, state: { profileId, present } } });
    expect(whoKey(null)).toBe('');
    expect(whoKey({ type: 'changed' })).toBe('');
    expect(whoKey(at('a', ['a']))).toBe(whoKey(at('a', ['a'])));
    expect(whoKey(at('a', ['a']))).not.toBe(whoKey(at('b', ['b'])));
    expect(whoKey(at('a', ['a']))).not.toBe(whoKey(at('a', ['a', 'b'])));
    expect(whoKey(at('a', ['a']))).not.toBe(whoKey(at('a', ['a'], false)));
    expect(whoKey(at('a', ['b', 'a']))).toBe(whoKey(at('a', ['a', 'b'])));
  });
});

describe('Commitments card', () => {
  it('shows nothing when the switch cannot be read', async () => {
    const { invoke } = setup({ state: false });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('commitments:state'));
    expect(screen.queryByText('Commitments')).toBeNull();
  });

  it('is off by default: a switch and no list', async () => {
    const { invoke } = setup();
    expect(await screen.findByRole('checkbox', { name: /Keep track of commitments/ })).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /Keep track of commitments/ }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText('kal dentist-ke phone korbo')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('commitments:list', expect.anything());
  });

  it('turned on: lists each commitment with its due time, where it came from, and who noted it', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByRole('checkbox', { name: /Keep track of commitments/ }));
    expect(invoke).toHaveBeenCalledWith('commitments:set', { enabled: true });
    const list = await screen.findByRole('list', { name: 'Commitments' });
    expect(within(list).getByText('kal dentist-ke phone korbo')).toBeTruthy();
    expect(within(list).getByText(/^Due .* · From “Evening chat”, /)).toBeTruthy();
    expect(within(list).getByText('Noticed in a chat')).toBeTruthy();
    expect(within(list).getByText('You said: “kal dentist-ke phone korbo”')).toBeTruthy();
  });

  it('Done, Change time and Forget (after asking) reach the channels', async () => {
    const two = [item(), item({ id: 2, what: 'send the invoice', quote: '', dueTs: null, by: 'voice', from: { chat: '', channel: 'voice', day: NOW } })];
    const { user, invoke } = setup({ enabled: true, items: two });
    const list = await screen.findByRole('list', { name: 'Commitments' });
    expect(within(list).getByText(/^No time set · From a chat on /)).toBeTruthy();
    expect(within(list).getByText('You asked for a reminder')).toBeTruthy();

    // Change time: a past time is refused here, a future one is sent.
    const rows = within(list).getAllByRole('listitem');
    await user.click(within(rows[0]).getByRole('button', { name: 'Change time' }));
    const field = within(rows[0]).getByLabelText('New time') as HTMLInputElement;
    await user.clear(field);
    await user.type(field, '2020-01-01T10:00');
    await user.click(within(rows[0]).getByRole('button', { name: 'Save time' }));
    expect(await screen.findByText('Pick a time in the future.')).toBeTruthy();
    const later = new Date(NOW + 3 * HOUR);
    later.setSeconds(0, 0);
    await user.clear(field);
    await user.type(field, localInputValue(later.getTime()));
    await user.click(within(rows[0]).getByRole('button', { name: 'Save time' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('commitments:time', { id: 1, uid: item().uid, dueTs: later.getTime() }));

    // Done.
    await user.click(within(rows[0]).getByRole('button', { name: /Done/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('commitments:done', { id: 1, uid: item().uid }));
    await waitFor(() => expect(screen.queryByText('kal dentist-ke phone korbo')).toBeNull());

    // Forget asks first.
    const left = within(await screen.findByRole('list', { name: 'Commitments' })).getAllByRole('listitem')[0];
    await user.click(within(left).getByRole('button', { name: 'Forget' }));
    expect(invoke).not.toHaveBeenCalledWith('commitments:forget', expect.anything());
    expect(screen.getByText(/Forget this commitment for good\?/)).toBeTruthy();
    const yes = screen.getAllByRole('button', { name: 'Forget' });
    await user.click(yes[yes.length - 1]);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('commitments:forget', { id: 2, uid: item({ id: 2 }).uid }));
    expect(await screen.findByText('No open commitments.')).toBeTruthy();
  });

  it('someone else at the screen: the list on screen goes at once and is read again', async () => {
    let whose = 'owner';
    const list = () => ({ ok: true, items: whose === 'owner' ? [item({ what: 'send the tax papers', quote: '' })] : [item({ id: 7, what: 'chemistry notes Tania-ke dibo', quote: '' })] });
    const { emit, invoke } = setup({ enabled: true, list });
    const status = (profileId: string) => ({ enabled: true, personMemory: true, state: { state: 'recognized' as const, profileId, present: [profileId] } });
    await screen.findByText('send the tax papers');
    act(() => emit('identity:event', { type: 'state', status: status('p_owner') }));
    await waitFor(() => expect(screen.getByText('send the tax papers')).toBeTruthy());
    const reads = invoke.mock.calls.filter(([c]) => c === 'commitments:list').length;
    // The same person again: nothing is read.
    act(() => emit('identity:event', { type: 'state', status: status('p_owner') }));
    expect(invoke.mock.calls.filter(([c]) => c === 'commitments:list').length).toBe(reads);
    // Rina sits down: the Owner's line is taken away before anything else, then hers is read.
    whose = 'rina';
    act(() => emit('identity:event', { type: 'state', status: status('p_rina') }));
    expect(screen.queryByText('send the tax papers')).toBeNull();
    expect(await screen.findByText('chemistry notes Tania-ke dibo')).toBeTruthy();
  });

  it('a row that is not there any more is refused and the list is read again', async () => {
    let rows = [item({ what: 'send the tax papers', quote: '' })];
    const forget = ({ uid }: { id: number; uid: string }) => {
      expect(uid).toBe(item().uid);
      rows = [];
      return { ok: false, reason: 'not_found' };
    };
    const { user, invoke } = setup({ enabled: true, list: () => ({ ok: true, items: rows }), forget });
    const list = await screen.findByRole('list', { name: 'Commitments' });
    await user.click(within(list).getByRole('button', { name: 'Forget' }));
    const yes = screen.getAllByRole('button', { name: 'Forget' });
    await user.click(yes[yes.length - 1]);
    expect(await screen.findByText(/not in this memory any more/)).toBeTruthy();
    expect(await screen.findByText('No open commitments.')).toBeTruthy();
    expect(invoke.mock.calls.filter(([c]) => c === 'commitments:list').length).toBeGreaterThanOrEqual(2);
  });

  it('a reminded commitment can be turned down (nudge learning)', async () => {
    const { user, invoke } = setup({ enabled: true, items: [item({ nudged: true, due: true, dueTs: NOW - HOUR })] });
    const list = await screen.findByRole('list', { name: 'Commitments' });
    expect(within(list).getByText('Reminded')).toBeTruthy();
    await user.click(within(list).getByRole('button', { name: 'Not helpful' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('proactive:dismiss', { kind: 'commitment' }));
    expect(await screen.findByText(/three times in a week/)).toBeTruthy();
  });
});
