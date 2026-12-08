import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DesktopMenu } from './DesktopMenu';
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
});
