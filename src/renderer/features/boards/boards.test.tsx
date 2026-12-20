import { afterEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick, valuesOf } from '../../test/select';
import type { BoardsStatus, BoardView } from '../../services/boards';
import { english, bangla, setLanguage } from '../../i18n';
import { setAssistantName } from '../../i18n/name';
import { BoardsSection, boardsError } from './BoardsSection';
import { SECTIONS } from '../settings/SettingsView';

const BOARD: BoardView = {
  id: 'b0123abcd',
  port: 'COM3',
  name: 'Living room',
  writable: [],
  state: 'ready',
  connected: true,
  since: Date.UTC(2026, 11, 20, 8, 2),
  error: '',
  hello: { board: 'Room board', sensors: ['temp', 'hum'], pins: ['D7', 'D13'] },
  readings: { temp: 23.4, hum: null },
  at: Date.UTC(2026, 11, 20, 8, 5),
  stale: false,
  dropped: 0,
};

function status(extra: Partial<BoardsStatus> = {}): BoardsStatus {
  return { ok: true, available: true, enabled: false, homeAssistant: false, locked: false, maxBoards: 4, staleMs: 30000, boards: [], ...extra };
}

afterEach(() => {
  setLanguage('en');
  setAssistantName('Jarvis');
});

describe('Settings > Devices > Boards', () => {
  it('is its own section in the grouped list, under This PC', () => {
    const s = SECTIONS.find((x) => x.id === 'devices');
    expect(s?.group).toBe('pc');
    expect(s?.label()).toBe('Devices');
  });

  it('every string exists in English and Bangla and none names the assistant literally', () => {
    const keys = Object.keys(english).filter((k) => k.startsWith('boards.'));
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      expect(bangla[k as keyof typeof bangla], k).toBeTruthy();
      expect(english[k as keyof typeof english], k).not.toMatch(/Jarvis/);
      expect(bangla[k as keyof typeof bangla], k).not.toMatch(/জার্ভিস/);
    }
  });

  it('off by default: only the switch shows; switching on asks main', async () => {
    const { bridge, invoke } = fakeBridge({ 'boards:status': status(), 'boards:set-enabled': status({ enabled: true }), 'boards:ports': { ok: true, ports: [] } });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    const toggle = await screen.findByRole('checkbox', { name: 'Use boards on USB' });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText('Add a board')).toBeNull();
    fireEvent.click(toggle);
    await screen.findByText('Add a board');
    expect(invoke).toHaveBeenCalledWith('boards:set-enabled', { enabled: true });
    expect(screen.getByText(/No serial port was found/)).toBeTruthy();
  });

  it('uses the chosen assistant name', async () => {
    setAssistantName('Nova');
    const { bridge } = fakeBridge({ 'boards:status': status() });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    await screen.findByRole('checkbox', { name: 'Use boards on USB' });
    expect(screen.getByText(/Nova never tries other ports/)).toBeTruthy();
  });

  it('adds the port the user picks with the app\'s own drop-down', async () => {
    const added = status({ enabled: true, boards: [{ ...BOARD, state: 'opening', connected: false, hello: null, readings: {}, at: 0 }] });
    const { bridge, invoke } = fakeBridge({
      'boards:status': status({ enabled: true }),
      'boards:ports': { ok: true, ports: [{ path: 'COM3', label: 'USB-SERIAL CH340 (COM3)', vendorId: '1a86', productId: '7523', inUse: false }, { path: 'COM9', label: 'COM9', vendorId: '', productId: '', inUse: true }] },
      'boards:add': added,
    });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    const trigger = await screen.findByRole('combobox', { name: 'Port' });
    await waitFor(() => expect(valuesOf(trigger)).toEqual(['', 'COM3', 'COM9']));
    expect(document.querySelector('select')).toBeNull();
    pick(trigger, 'COM3');
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: 'Living room' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText('Added. The board connects in a few seconds.');
    expect(invoke).toHaveBeenCalledWith('boards:add', { port: 'COM3', name: 'Living room' });
    expect(screen.getByText('Opening the port…')).toBeTruthy();
    expect(screen.getByText('The pins show once the board is connected.')).toBeTruthy();
  });

  it('shows live values, takes new ones from the event, and keeps pins read-only until ticked', async () => {
    const { bridge, invoke, emit } = fakeBridge({
      'boards:status': status({ enabled: true, boards: [BOARD] }),
      'boards:ports': { ok: true, ports: [] },
      'boards:update': (args: unknown) => status({ enabled: true, boards: [{ ...BOARD, writable: (args as { writable: string[] }).writable }] }),
    });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    const card = (await screen.findByText('Living room')).closest('li') as HTMLElement;
    expect(within(card).getByText('Connected')).toBeTruthy();
    expect(within(card).getByText('23.4')).toBeTruthy();
    expect(within(card).getByText('not read')).toBeTruthy();
    expect(within(card).getByText('The board calls itself “Room board”.')).toBeTruthy();
    act(() => emit('boards:event', { type: 'reading', id: BOARD.id, readings: { temp: 24.1, hum: 50 }, at: BOARD.at + 5000 }));
    expect(within(card).getByText('24.1')).toBeTruthy();
    const d7 = within(card).getByRole('checkbox', { name: 'Allow switching D7' }) as HTMLInputElement;
    const d13 = within(card).getByRole('checkbox', { name: 'Allow switching D13' }) as HTMLInputElement;
    expect(d7.checked).toBe(false);
    expect(d13.checked).toBe(false);
    fireEvent.click(d7);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('boards:update', { id: BOARD.id, writable: ['D7'] }));
    await waitFor(() => expect((within(card).getByRole('checkbox', { name: 'Allow switching D7' }) as HTMLInputElement).checked).toBe(true));
  });

  it('says since when a board is not connected, and why', async () => {
    const lost: BoardView = { ...BOARD, state: 'closed', connected: false, error: 'unplugged', stale: true };
    const { bridge } = fakeBridge({ 'boards:status': status({ enabled: true, boards: [lost] }), 'boards:ports': { ok: true, ports: [] } });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    await screen.findByText(/^Not connected since /);
    expect(screen.getByText('The board was unplugged. It reconnects by itself when it is back.')).toBeTruthy();
    expect(screen.getByText('No new values for a while: these may be out of date.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Read now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Forget asks first', async () => {
    const { bridge, invoke } = fakeBridge({ 'boards:status': status({ enabled: true, boards: [BOARD] }), 'boards:ports': { ok: true, ports: [] }, 'boards:forget': status({ enabled: true }) });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
    expect(invoke).not.toHaveBeenCalledWith('boards:forget', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Yes, forget it' }));
    await screen.findByText('No board added yet.');
    expect(invoke).toHaveBeenCalledWith('boards:forget', { id: BOARD.id });
  });

  it('locked: nothing to change', async () => {
    const { bridge } = fakeBridge({ 'boards:status': status({ locked: true }) });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    await screen.findByText('Unlock Jarvis to change these settings.');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('Bangla', async () => {
    setLanguage('bn');
    const { bridge } = fakeBridge({ 'boards:status': status() });
    render(<BoardsSection ipc={createIpcClient(bridge)} />);
    await screen.findByRole('checkbox', { name: 'ইউএসবি বোর্ড ব্যবহার করুন' });
  });

  it('error codes have words', () => {
    expect(boardsError({ code: 'port_missing' })).toBe('That port is not there any more. Press Look again.');
    expect(boardsError({ code: 'weird' })).toBe('It did not work. Try again.');
  });
});
