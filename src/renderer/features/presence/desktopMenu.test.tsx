import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DesktopMenu, wallStatusText, wallUnsupportedText } from './DesktopMenu';
import type { PresenceState } from './protocol';
import type { IpcClient } from '../../services/ipc';

const state = (over: object = {}, wallpaper = true) => ({
  prefs: { enabled: false, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, ...over },
  supported: { overlay: true, wallpaper },
  overlay: false,
  wallpaper: { status: wallpaper ? 'off' : 'unsupported', error: null },
});

function setup(wallpaper = true, fail = false) {
  const invoke = vi.fn(async (channel: string, arg?: { enabled?: boolean; wallpaper?: boolean }) => {
    if (fail) return { ok: false, code: 'x' };
    if (channel === 'presence:set-prefs') return state(arg, wallpaper);
    if (channel === 'presence:go-desktop') return state({ enabled: true }, wallpaper);
    return state({}, wallpaper);
  });
  const ipc = { invoke, on: () => () => {} } as unknown as IpcClient;
  render(<DesktopMenu ipc={ipc} />);
  return invoke;
}

afterEach(cleanup);

describe('Jarvis on the desktop', () => {
  it('opens from the top bar and shows what the app answered', async () => {
    const invoke = setup();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Jarvis on the desktop' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('presence:get-state');
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, false]);
    fireEvent.click(boxes[1]);
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('presence:set-prefs', { wallpaper: true });
    expect((screen.getAllByRole('checkbox')[1] as HTMLInputElement).checked).toBe(true);
  });

  it('goes to the desktop and closes', async () => {
    const invoke = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Jarvis on the desktop' }));
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Go to the desktop' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('presence:go-desktop');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when this PC has no living wallpaper, or when nothing answers', async () => {
    setup(false);
    fireEvent.click(screen.getByRole('button', { name: 'Jarvis on the desktop' }));
    await act(async () => {});
    expect(screen.getByText('Not available on this PC.')).toBeTruthy();
    expect((screen.getAllByRole('checkbox')[1] as HTMLInputElement).disabled).toBe(true);
    cleanup();
    setup(true, true);
    fireEvent.click(screen.getByRole('button', { name: 'Jarvis on the desktop' }));
    await act(async () => {});
    expect(screen.getByText('Not available: the app did not answer.')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('GNOME: the toggle shows where the shell extension stands', async () => {
    const gnome = (host: string | null, status: string, wallpaper = true) => ({
      ...state({ wallpaper }, true),
      wallpaper: { status, error: null, host, reason: '' },
    }) as unknown as PresenceState;
    expect(wallStatusText(gnome('needs-logout', 'waiting'))).toBe('Log out and back in once to finish turning on the living wallpaper.');
    expect(wallStatusText(gnome('disabled', 'waiting'))).toMatch(/extension is turned off/);
    expect(wallStatusText(gnome('active', 'on'))).toMatch(/^On:/);
    expect(wallStatusText(gnome('error', 'error', false))).toMatch(/could not start/);
    // Switched off, or Windows (no host): nothing to add.
    expect(wallStatusText(gnome('needs-logout', 'off', false))).toBeNull();
    expect(wallStatusText(gnome(null, 'on'))).toBeNull();

    const ipc = { invoke: vi.fn(async () => gnome('needs-logout', 'waiting')), on: () => () => {} } as unknown as IpcClient;
    render(<DesktopMenu ipc={ipc} />);
    fireEvent.click(screen.getByRole('button', { name: 'Jarvis on the desktop' }));
    await act(async () => {});
    expect(screen.getByRole('status').textContent).toBe('Log out and back in once to finish turning on the living wallpaper.');
  });

  it('says why there is no wallpaper on a Linux desktop that is not GNOME', () => {
    expect(wallUnsupportedText('not-gnome')).toBe('On Linux it needs the GNOME desktop.');
    expect(wallUnsupportedText('no-tool')).toMatch(/gnome-extensions/);
    expect(wallUnsupportedText('not-linux')).toBe('Not available on this PC.');
    expect(wallUnsupportedText(undefined)).toBe('Not available on this PC.');
  });
});
