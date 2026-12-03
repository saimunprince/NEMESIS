import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { ApprovalBanner } from './ApprovalBanner';
import { addAsk, dropAsk, expired, readAsk, secondsLeft } from './logic';

describe('approval logic', () => {
  it('reads a question; bad payloads are ignored; default 90 s', () => {
    expect(readAsk({ id: 'a1', summary: '  Shut   down the PC ' }, 0)).toEqual({ id: 'a1', summary: 'Shut down the PC', endsAt: 90_000 });
    expect(readAsk({ id: '', summary: 'x' }, 0)).toBeNull();
    expect(readAsk({ id: 'a', summary: '' }, 0)).toBeNull();
    expect(readAsk({ id: 'a', summary: 'x', timeoutSecs: 5 }, 1000)?.endsAt).toBe(6000);
  });

  it('adds, replaces, drops and expires', () => {
    const a = readAsk({ id: 'a', summary: 'one', timeoutSecs: 10 }, 0)!;
    const b = readAsk({ id: 'b', summary: 'two', timeoutSecs: 20 }, 0)!;
    let list = addAsk(addAsk([], a), b);
    list = addAsk(list, { ...a, summary: 'one again' });
    expect(list.map((x) => x.id)).toEqual(['b', 'a']);
    expect(dropAsk(list, 'a').map((x) => x.id)).toEqual(['b']);
    expect(dropAsk(list, null)).toEqual([]);
    expect(secondsLeft(a, 3_500)).toBe(7);
    expect(expired(list, 10_000).map((x) => x.id)).toEqual(['a']);
  });
});

describe('approval banner', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    const ipc = fakeBridge({ 'voice-beta:approve-answer': { ok: true, delivered: true } });
    render(<ApprovalBanner ipc={createIpcClient(ipc.bridge)} />);
    return ipc;
  }

  it('shows the question and sends Approve', async () => {
    const ipc = setup();
    act(() => ipc.emit('voice-beta:approve', { id: 'q1', summary: 'Delete the folder Old photos', timeoutSecs: 60 }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('Delete the folder Old photos')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' }));
    act(() => screen.getByRole('button', { name: 'Approve' }).click());
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:approve-answer', { id: 'q1', approved: true });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('no answer in time = Deny, sent once', async () => {
    vi.useFakeTimers();
    const ipc = setup();
    act(() => ipc.emit('voice-beta:approve', { id: 'q2', summary: 'Restart the PC', timeoutSecs: 3 }));
    expect(screen.getByText('3s')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(ipc.invoke).toHaveBeenCalledWith('voice-beta:approve-answer', { id: 'q2', approved: false });
    expect(ipc.invoke.mock.calls.filter((c) => c[0] === 'voice-beta:approve-answer')).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('closes when answered elsewhere, and on a close-all', () => {
    const ipc = setup();
    act(() => {
      ipc.emit('voice-beta:approve', { id: 'q3', summary: 'One' });
      ipc.emit('voice-beta:approve', { id: 'q4', summary: 'Two' });
    });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(2);
    act(() => ipc.emit('voice-beta:approve-closed', { id: 'q3' }));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    act(() => ipc.emit('voice-beta:approve-closed', { id: null }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(ipc.invoke).not.toHaveBeenCalledWith('voice-beta:approve-answer', expect.anything());
  });
});
