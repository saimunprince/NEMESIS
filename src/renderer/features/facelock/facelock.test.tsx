import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { App } from '../../app/App';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { LockScreen } from './LockScreen';
import { FaceLockSection } from './FaceLockSection';
import { attemptsText, cleanPin, newPinProblem, readStatus, replyMessage, waitText } from './logic';

const LOCKED = { supported: true, enabled: true, locked: true, templateCount: 5, attemptsLeft: 5, maxAttempts: 5, lockoutMs: 0, pinLength: 6 };

describe('face lock logic', () => {
  it('reads a status safely: broken answers are "off", never locked', () => {
    expect(readStatus(null)).toMatchObject({ enabled: false, locked: false, pinLength: 6 });
    expect(readStatus({ locked: true })).toMatchObject({ locked: false }); // not enabled → not locked
    expect(readStatus(LOCKED)).toMatchObject({ enabled: true, locked: true, templateCount: 5 });
  });

  it('PIN input keeps digits only, up to the length', () => {
    expect(cleanPin('12a3 4567', 6)).toBe('123456');
  });

  it('tries left and lockout come from the status', () => {
    const s = readStatus(LOCKED);
    expect(attemptsText(s)).toBe('');
    expect(attemptsText({ ...s, attemptsLeft: 3 })).toBe('3 tries left before a wait.');
    expect(attemptsText({ ...s, attemptsLeft: 1 })).toBe('1 try left before a wait.');
    expect(attemptsText({ ...s, attemptsLeft: 0, lockoutMs: 30_000 })).toBe('Too many wrong tries. Wait 30 seconds.');
    expect(waitText(90_000)).toBe('2 minutes');
  });

  it('failure reasons become plain words', () => {
    expect(replyMessage({ ok: false, reason: 'wrong_pin' })).toBe('That PIN is not right.');
    expect(replyMessage({ ok: false, reason: 'lockout' })).toBe('Too many wrong tries.');
    expect(replyMessage({ ok: false })).toBe('That did not work. Try again.');
  });

  it('checks a new PIN before sending it', () => {
    expect(newPinProblem('123', '123', 6)).toBe('The PIN must be exactly 6 digits.');
    expect(newPinProblem('111111', '111111', 6)).toMatch(/too easy/);
    expect(newPinProblem('482913', '482914', 6)).toBe('The two new PINs are not the same.');
    expect(newPinProblem('482913', '482913', 6)).toBe('');
  });
});

describe('lock screen', () => {
  function setup(answers: Record<string, unknown>, status = readStatus(LOCKED)) {
    const ipc = fakeBridge(answers);
    const onStatus = vi.fn();
    render(<LockScreen ipc={createIpcClient(ipc.bridge)} status={status} onStatus={onStatus} />);
    return { ipc, onStatus };
  }

  it('masks the PIN, sends it once, empties the box and never shows it back', async () => {
    const user = userEvent.setup();
    const { ipc, onStatus } = setup({ 'facelock:verify-pin': { ok: false, reason: 'wrong_pin', status: { ...LOCKED, attemptsLeft: 4 } } });
    const box = screen.getByLabelText('PIN') as HTMLInputElement;
    expect(box.type).toBe('password');
    await user.type(box, '482913');
    expect(document.body.textContent).not.toContain('482913');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-pin', { pin: '482913', purpose: 'unlock' });
    await screen.findByText('That PIN is not right.');
    expect(box.value).toBe('');
    expect(document.body.textContent).not.toContain('482913');
    expect(onStatus).toHaveBeenCalledWith({ ...LOCKED, attemptsLeft: 4 });
  });

  it('shows tries left and blocks input during a lockout', () => {
    setup({}, readStatus({ ...LOCKED, attemptsLeft: 0, lockoutMs: 60_000 }));
    expect(screen.getByText('Too many wrong tries. Wait 1 minute.')).toBeTruthy();
    expect((screen.getByLabelText('PIN') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a locked app shows only the lock screen; unlocking brings the app back', async () => {
    const user = userEvent.setup();
    // As main answers: locked until the PIN was right, open after it.
    let open = false;
    const ipc = fakeBridge({
      'facelock:status': () => ({ ...LOCKED, locked: !open }),
      'facelock:verify-pin': () => {
        open = true;
        return { ok: true, status: { ...LOCKED, locked: false } };
      },
    });
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    await screen.findByRole('heading', { name: 'Jarvis is locked' });
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    // N8: locked at the start, nothing of the shell is mounted, so the page asks main only what the
    // sign-in gate and the lock screen need (electron/services/held-channels.js refuses the rest).
    await new Promise((r) => setTimeout(r, 50));
    const asked = [...new Set(ipc.invoke.mock.calls.map((c) => String(c[0])))].sort();
    expect(asked).toEqual(['auth-get-profile', 'cloud-account:status', 'facelock:status']);
    await user.type(screen.getByLabelText('PIN'), '482913');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('button', { name: 'Settings' });
    expect(screen.queryByText('Jarvis is locked')).toBeNull();
  });

  it('a lock event from main locks the open app', async () => {
    const ipc = fakeBridge({ 'facelock:status': { ...LOCKED, locked: false } });
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('[]')) }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    await screen.findByRole('button', { name: 'Settings' });
    act(() => ipc.emit('facelock:event', { type: 'locked', status: LOCKED }));
    await screen.findByText('Jarvis is locked');
    // The shell stays mounted behind it (hidden): what was on screen is there again after the unlock.
    expect(document.querySelector('.nx-app')?.hasAttribute('hidden')).toBe(true);
    act(() => ipc.emit('facelock:event', { type: 'unlocked', status: { ...LOCKED, locked: false } }));
    await screen.findByRole('button', { name: 'Settings' });
    expect(document.querySelectorAll('.nx-lock').length).toBe(0);
  });
});

describe('face lock settings', () => {
  it('change PIN: current PIN → ticket → new PIN; fields are emptied', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'facelock:status': { ...LOCKED, locked: false },
      'facelock:verify-pin': { ok: true, ticket: 'tk1', status: { ...LOCKED, locked: false } },
      'facelock:change-pin': { ok: true, status: { ...LOCKED, locked: false } },
    });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} />);
    await user.click(await screen.findByRole('button', { name: 'Change PIN' }));
    await user.type(screen.getByLabelText('Current PIN'), '482913');
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('New PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save the new PIN' }));
    await screen.findByText('PIN changed.');
    expect(ipc.invoke).toHaveBeenCalledWith('facelock:verify-pin', { pin: '482913', purpose: 'manage' });
    expect(ipc.invoke).toHaveBeenCalledWith('facelock:change-pin', { pin: '730185', ticket: 'tk1' });
  });

  it('turn off is refused with a wrong PIN', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'facelock:status': { ...LOCKED, locked: false },
      'facelock:verify-pin': { ok: false, reason: 'wrong_pin', status: { ...LOCKED, locked: false, attemptsLeft: 4 } },
    });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} />);
    await user.click(await screen.findByRole('button', { name: 'Turn off' }));
    await user.type(screen.getByLabelText('Current PIN'), '111222');
    await user.click(screen.getByRole('button', { name: 'Turn Face Lock off' }));
    await screen.findByText('That PIN is not right.');
    expect(ipc.invoke).not.toHaveBeenCalledWith('facelock:disable', expect.anything());
  });

  it('off, with no face reader: says that setup needs a face scan', async () => {
    const ipc = fakeBridge({ 'facelock:status': { supported: true, enabled: false } });
    render(<FaceLockSection ipc={createIpcClient(ipc.bridge)} />);
    await waitFor(() => expect(screen.getByText(/the face reader is not available right now/)).toBeTruthy());
  });
});
