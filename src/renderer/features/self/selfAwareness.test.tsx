// Settings → AI brain → Self-awareness (docs/SELF_AWARENESS_PLAN.md): the master switch reads and saves through IPC only.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { clearSelfRecords, readSelfPart, SELF_TABLES } from '../../services/selfAwareness';
import { fakeBridge } from '../../test/fakes';
import { SELF_BN, SELF_EN, SelfAwarenessGroup } from './SelfAwarenessGroup';

afterEach(cleanup);

const PARTS = { identity: true, environment: true, capabilities: true, memory: true, behaviour: true, goals: true, storage: true };
const state = (enabled: boolean) => ({ ok: true, enabled, parts: PARTS, job: { lastRollUpAt: null, lastPruneAt: null } });

describe('Self-awareness switch', () => {
  it('shows the saved state off and turns on through self:set-enabled', async () => {
    let on = false;
    const { bridge, invoke } = fakeBridge({
      'self:get-state': () => state(on),
      'self:set-enabled': (args: unknown) => {
        on = (args as { enabled: boolean }).enabled;
        return state(on);
      },
    });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    const toggle = await screen.findByRole('checkbox', { name: new RegExp(SELF_EN.label) });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('self:set-enabled', { enabled: true });
  });

  it('a failed read offers a retry instead of a guessed state', async () => {
    const { bridge } = fakeBridge({ 'self:get-state': { ok: false, code: 'failed' } });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    expect(await screen.findByText(SELF_EN.failed)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('locked: no switch, and the reason is said', async () => {
    const { bridge } = fakeBridge({ 'self:get-state': { ok: false, code: 'locked' } });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    expect(await screen.findByText(SELF_EN.locked)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a refused save leaves the switch where it was and says who may change it', async () => {
    const { bridge } = fakeBridge({ 'self:get-state': state(false), 'self:set-enabled': { ok: false, code: 'not_allowed' } });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    const toggle = await screen.findByRole('checkbox', { name: new RegExp(SELF_EN.label) });
    await userEvent.click(toggle);
    expect(await screen.findByText(SELF_EN.notAllowed)).toBeTruthy();
    expect((toggle as HTMLInputElement).checked).toBe(false);
  });

  it('says it is not conscious, and has every string in Bangla too, with no name written in', () => {
    expect(SELF_EN.hint).toMatch(/not conscious and has no feelings/);
    expect(Object.keys(SELF_BN).sort()).toEqual(Object.keys(SELF_EN).sort());
    for (const text of [...Object.values(SELF_BN), ...Object.values(SELF_EN)]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/Jarvis|জার্ভিস/);
    }
  });
});

describe('Self-awareness records: Clear', () => {
  it('asks first; "no" deletes nothing; "yes" calls self:clear and says the real number', async () => {
    const { bridge, invoke } = fakeBridge({
      'self:get-state': state(false),
      'self:clear': { ok: true, table: 'all', deleted: { self_metrics: 12, self_events: 3 }, total: 15, recorded: false },
    });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    await userEvent.click(await screen.findByRole('button', { name: SELF_EN.clear }));
    expect(screen.getByText(SELF_EN.clearAsk)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: SELF_EN.clearNo }));
    expect(invoke).not.toHaveBeenCalledWith('self:clear', expect.anything());

    await userEvent.click(screen.getByRole('button', { name: SELF_EN.clear }));
    await userEvent.click(screen.getByRole('button', { name: SELF_EN.clearYes }));
    expect(await screen.findByText(SELF_EN.cleared.replace('{count}', '15'))).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('self:clear', { table: 'all' });
  });

  it('nothing kept is said as that, not as a number', async () => {
    const { bridge } = fakeBridge({ 'self:get-state': state(true), 'self:clear': { ok: true, table: 'all', deleted: {}, total: 0, recorded: true } });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    await userEvent.click(await screen.findByRole('button', { name: SELF_EN.clear }));
    await userEvent.click(screen.getByRole('button', { name: SELF_EN.clearYes }));
    expect(await screen.findByText(SELF_EN.clearedNone)).toBeTruthy();
  });

  it('a refused or failed clear says so and claims nothing was deleted', async () => {
    for (const [answer, text] of [
      [{ ok: false, code: 'not_allowed' }, SELF_EN.notAllowed],
      [{ ok: false, code: 'failed' }, SELF_EN.clearFailed],
      [{ ok: true }, SELF_EN.clearFailed], // an answer without a count is not a success
    ] as const) {
      const { bridge } = fakeBridge({ 'self:get-state': state(true), 'self:clear': answer });
      render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
      await userEvent.click(await screen.findByRole('button', { name: SELF_EN.clear }));
      await userEvent.click(screen.getByRole('button', { name: SELF_EN.clearYes }));
      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.queryByText(SELF_EN.clearedNone)).toBeNull();
      cleanup();
    }
  });

  it('a person who may not see it gets no switch and no Clear, with the reason', async () => {
    const { bridge, invoke } = fakeBridge({ 'self:get-state': { ok: false, code: 'not_allowed' } });
    render(<SelfAwarenessGroup ipc={createIpcClient(bridge)} conversationLive={false} />);
    expect(await screen.findByText(SELF_EN.notAllowedSee)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: SELF_EN.clear })).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('self:clear', expect.anything());
  });

  it('clearSelfRecords: one table or all, and the six table names are the app\'s', async () => {
    const { bridge, invoke } = fakeBridge({ 'self:clear': { ok: true, table: 'self_metrics', deleted: { self_metrics: 2 }, total: 2, recorded: true } });
    const ipc = createIpcClient(bridge);
    expect(await clearSelfRecords(ipc, 'self_metrics')).toEqual({ ok: true, table: 'self_metrics', deleted: { self_metrics: 2 }, total: 2, recorded: true });
    expect(invoke).toHaveBeenCalledWith('self:clear', { table: 'self_metrics' });
    await clearSelfRecords(ipc);
    expect(invoke).toHaveBeenCalledWith('self:clear', { table: 'all' });
    expect([...SELF_TABLES]).toEqual(['self_snapshots', 'self_decisions', 'self_reflections', 'self_metrics', 'self_proposals', 'self_events']);
  });
});

describe('readSelfPart', () => {
  it('hands a part that was not read through as it is, never as an empty value', async () => {
    const { bridge, invoke } = fakeBridge({ 'self:read': { ok: true, part: 'environment', data: { at: 5, ok: false, reason: 'off' } } });
    const res = await readSelfPart(createIpcClient(bridge), 'environment');
    expect(res).toEqual({ ok: true, part: 'environment', data: { at: 5, ok: false, reason: 'off' } });
    expect(invoke).toHaveBeenCalledWith('self:read', { part: 'environment' });
  });

  it('a refusal keeps its code', async () => {
    const { bridge } = fakeBridge({ 'self:read': { ok: false, code: 'not_allowed', message: 'This person may not do this.' } });
    expect(await readSelfPart(createIpcClient(bridge), 'goals')).toEqual({ ok: false, code: 'not_allowed', message: 'This person may not do this.' });
  });
});
