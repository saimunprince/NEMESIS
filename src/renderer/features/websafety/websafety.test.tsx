import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { checkSecurityLog, getWebSafety, setWebSafety } from '../../services/webSafety';
import { fakeBridge } from '../../test/fakes';
import { LogCheckLine } from './LogCheckLine';
import { WebSafetyGroup } from './WebSafetyGroup';
import { WS_BN, WS_EN } from './strings';

const client = (answers: Record<string, unknown>) => {
  const fake = fakeBridge(answers);
  return { ipc: createIpcClient(fake.bridge), invoke: fake.invoke };
};

describe('strings', () => {
  it('Bangla has every key, in Bengali script', () => {
    expect(Object.keys(WS_BN).sort()).toEqual(Object.keys(WS_EN).sort());
    for (const value of Object.values(WS_BN)) expect(value).toMatch(/[ঀ-৿]/);
  });
});

describe('services/webSafety', () => {
  it('reads settings and refuses a malformed answer', async () => {
    expect(await getWebSafety(client({ 'web-safety:get': { ok: true, settings: { askBeforeImportant: true, redactPageText: false } } }).ipc)).toEqual({ askBeforeImportant: true, redactPageText: false });
    expect(await getWebSafety(client({ 'web-safety:get': { ok: true, settings: { askBeforeImportant: 'yes' } } }).ipc)).toBeNull();
    expect(await getWebSafety(client({}).ipc)).toBeNull();
    const failed = await setWebSafety(client({ 'web-safety:set': { ok: false, code: 'locked', message: 'Jarvis is locked.' } }).ipc, { askBeforeImportant: false });
    expect(failed).toEqual({ ok: false, message: 'Jarvis is locked.' });
  });

  it('reads the log check into three cases', async () => {
    expect(await checkSecurityLog(client({ 'security:verify': { ok: true, intact: true, entries: 12, chained: 10, legacy: 2 } }).ipc)).toEqual({ kind: 'intact', entries: 12, legacy: 2 });
    expect(await checkSecurityLog(client({ 'security:verify': { ok: true, intact: false, entries: 4, brokenAt: 3, reason: 'edited', ts: '2026-12-09T08:00:00.000Z' } }).ipc)).toEqual({ kind: 'changed', at: 3, ts: '2026-12-09T08:00:00.000Z', cut: false });
    expect(await checkSecurityLog(client({ 'security:verify': { ok: false, code: 'unavailable' } }).ipc)).toEqual({ kind: 'unavailable' });
    expect(await checkSecurityLog(client({}).ipc)).toEqual({ kind: 'unavailable' });
  });
});

describe('WebSafetyGroup', () => {
  it('shows both switches on by default and saves a change', async () => {
    let saved: unknown = null;
    const { ipc } = client({
      'web-safety:get': { ok: true, settings: { askBeforeImportant: true, redactPageText: true } },
      'web-safety:set': (patch: unknown) => {
        saved = patch;
        return { ok: true, settings: { askBeforeImportant: false, redactPageText: true } };
      },
    });
    render(<WebSafetyGroup ipc={ipc} />);
    const ask = await screen.findByRole('checkbox', { name: WS_EN['ws.ask'] });
    const redact = screen.getByRole('checkbox', { name: WS_EN['ws.redact'] });
    expect((ask as HTMLInputElement).checked).toBe(true);
    expect((redact as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(WS_EN['ws.askHint'])).toBeTruthy();
    await userEvent.click(ask);
    await waitFor(() => expect((ask as HTMLInputElement).checked).toBe(false));
    expect(saved).toEqual({ askBeforeImportant: false });
  });

  it('says so when the settings cannot be read (never shows a guessed state)', async () => {
    render(<WebSafetyGroup ipc={client({}).ipc} />);
    expect(await screen.findByText(WS_EN['ws.failed'])).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('LogCheckLine', () => {
  it('Log intact', async () => {
    render(<LogCheckLine ipc={client({ 'security:verify': { ok: true, intact: true, entries: 7, chained: 7, legacy: 0 } }).ipc} />);
    expect(await screen.findByText('Log intact · 7 entries checked')).toBeTruthy();
  });

  it('Log was changed at entry N, as an alert; check again re-runs', async () => {
    const { ipc, invoke } = client({ 'security:verify': { ok: true, intact: false, entries: 9, brokenAt: 4, reason: 'missing_or_reordered' } });
    render(<LogCheckLine ipc={ipc} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Log was changed at entry 4');
    await userEvent.click(screen.getByRole('button', { name: WS_EN['log.again'] }));
    await waitFor(() => expect(invoke.mock.calls.filter((c) => c[0] === 'security:verify').length).toBe(2));
  });

  it('cut off at the end, and unavailable', async () => {
    const { unmount } = render(<LogCheckLine ipc={client({ 'security:verify': { ok: true, intact: false, entries: 2, brokenAt: 3, reason: 'cut_at_end' } }).ipc} />);
    expect((await screen.findByRole('alert')).textContent).toContain(WS_EN['log.cut']);
    unmount();
    render(<LogCheckLine ipc={client({}).ipc} />);
    expect(await screen.findByText(WS_EN['log.unavailable'])).toBeTruthy();
  });
});
