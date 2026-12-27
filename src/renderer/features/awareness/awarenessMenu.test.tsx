import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AwarenessFlag, AwarenessMenu } from './AwarenessMenu';
import { useAwarenessMind } from './useAwarenessMind';
import type { IpcClient } from '../../services/ipc';
import { addThought, resetAwarenessForTests } from '../../services/awareness';
import { fakeAwarenessIpc, settle } from './fakeIpc';

/** As in the app: the shell keeps the mind, the menu is handed it. */
function Shell({ ipc, locked, menu = true, onOpenKeys = () => {} }: { ipc: IpcClient; locked: boolean; menu?: boolean; onOpenKeys?: () => void }) {
  const mind = useAwarenessMind(ipc, { locked, busy: false, cue: async () => true });
  return (
    <div className="nx-app">
      <AwarenessFlag />
      {menu && <AwarenessMenu ipc={ipc} mind={mind} onOpenKeys={onOpenKeys} />}
    </div>
  );
}

function setup(over: Parameters<typeof fakeAwarenessIpc>[0] = {}, locked = false) {
  resetAwarenessForTests();
  const bridge = fakeAwarenessIpc(over);
  const onOpenKeys = vi.fn();
  render(<Shell ipc={bridge.ipc} locked={locked} onOpenKeys={onOpenKeys} />);
  return { ...bridge, onOpenKeys };
}

const open = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Awareness' }));
  await act(async () => {});
};

beforeEach(() => resetAwarenessForTests());

describe('Awareness in the top bar', () => {
  it('is off until the user says yes, and says first what it captures and where it goes', async () => {
    const { calls } = setup();
    await act(async () => {});
    expect(calls('awareness:configure')).toEqual([{ enabled: false }]);
    expect(screen.queryByText('Awareness on')).toBeNull();
    await open();
    expect(screen.getByText('Off — Jarvis only speaks when you talk to it.')).toBeTruthy();
    expect(screen.getByText('Jarvis notices your day and may speak first.')).toBeTruthy();
    const box = screen.getByRole('switch', { name: 'Stay aware' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(screen.getByRole('dialog', { name: 'Turn on Awareness?' })).toBeTruthy();
    expect(screen.getByText(/is sent to Claude to decide whether to speak/)).toBeTruthy();
    expect(screen.getByText(/takes one picture of your screen/)).toBeTruthy();
    expect(calls('awareness:configure')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await act(async () => {});
    expect(calls('awareness:configure')[1]).toEqual({ enabled: true });
    expect(localStorage.getItem('jarvis_awareness_enabled')).toBe('true');
    expect((screen.getByRole('switch', { name: 'Stay aware' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('On — Jarvis may speak first.')).toBeTruthy();
    // The privacy flag is up for as long as it runs.
    expect(screen.getByText('Awareness on')).toBeTruthy();
  });

  it('starts from the saved setting, and the switch really stops it', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    localStorage.setItem('jarvis_awareness_consent', 'true');
    const { calls } = setup();
    await act(async () => {});
    expect(calls('awareness:configure')).toEqual([{ enabled: true }]);
    expect(screen.getByText('Awareness on')).toBeTruthy();
    await open();
    fireEvent.click(screen.getByRole('switch', { name: 'Stay aware' }));
    await act(async () => {});
    expect(calls('awareness:configure')[1]).toEqual({ enabled: false });
    expect(localStorage.getItem('jarvis_awareness_enabled')).toBe('false');
    expect(screen.queryByText('Awareness on')).toBeNull();
  });

  it('says which key is missing and opens AI keys', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    const { emit, onOpenKeys } = setup({ refuse: 'openrouter_key_missing' });
    await act(async () => {});
    await act(async () => {
      emit('awareness:event', { type: 'tick', away: false, locked: false, micInCallBy: null });
      await settle();
    });
    await open();
    expect(screen.getByText('Needs your OpenRouter key — add it under AI keys.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open AI keys' }));
    expect(onOpenKeys).toHaveBeenCalled();
  });

  it('shows it is paused behind the lock screen, and when the app does not answer', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    setup({}, true);
    await act(async () => {});
    await open();
    expect(screen.getByText('Paused while Jarvis is locked.')).toBeTruthy();
  });

  it('opens the thoughts: a plain empty state, then the stored thoughts, newest first', async () => {
    setup();
    await act(async () => {});
    await open();
    fireEvent.click(screen.getByRole('button', { name: /Thoughts/ }));
    await act(async () => {});
    expect(screen.getByRole('dialog', { name: "Jarvis's thoughts" })).toBeTruthy();
    expect(screen.getByText(/Nothing yet, and Awareness is off/)).toBeTruthy();
    act(() => {
      addThought('male_jarvis', { t: 1000, kind: 'quiet', text: 'deep in a spreadsheet' });
      addThought('male_jarvis', { t: 2000, kind: 'said', text: 'two hours without a break', say: 'Stretch your legs?', looked: true, files: [{ file: 'notes/habits.md', action: 'created' }] });
    });
    const items = screen.getAllByRole('listitem').filter((el) => el.className === 'nx-thought');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Spoke up');
    expect(items[0].textContent).toContain('Stretch your legs?');
    expect(items[0].textContent).toContain('Looked at the screen');
    expect(items[0].textContent).toContain('habits');
    expect(items[1].textContent).toContain('Noticed, stayed quiet');
  });
});

describe('the Awareness mind belongs to the shell (Wave 0 R13)', () => {
  const tick = { type: 'tick', away: false, locked: false, micInCallBy: null };

  it('runs with no menu on screen, and stops when the shell goes', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    resetAwarenessForTests();
    const { ipc, calls, emit } = fakeAwarenessIpc();
    const { unmount } = render(<Shell ipc={ipc} locked={false} menu={false} />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Awareness' })).toBeNull();
    expect(calls('awareness:configure')).toEqual([{ enabled: true }]);
    expect(screen.getByText('Awareness on')).toBeTruthy();
    await act(async () => {
      emit('awareness:event', tick);
      await settle();
    });
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
    unmount();
    await act(async () => {
      emit('awareness:event', tick);
      await settle();
    });
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
  });

  it('stays off with no menu on screen when the saved setting is off', async () => {
    const { ipc, calls, emit } = fakeAwarenessIpc();
    render(<Shell ipc={ipc} locked={false} menu={false} />);
    await act(async () => {
      emit('awareness:event', tick);
      await settle();
    });
    expect(calls('awareness:configure')).toEqual([{ enabled: false }]);
    expect(calls('voice-beta:soul-think')).toHaveLength(0);
  });

  it('is one mind when the menu is on screen too, also after the menu comes and goes', async () => {
    localStorage.setItem('jarvis_awareness_enabled', 'true');
    resetAwarenessForTests();
    const { ipc, calls, emit } = fakeAwarenessIpc();
    const { rerender } = render(<Shell ipc={ipc} locked={false} />);
    await act(async () => {});
    rerender(<Shell ipc={ipc} locked={false} menu={false} />);
    rerender(<Shell ipc={ipc} locked={false} />);
    await act(async () => {});
    expect(calls('awareness:configure')).toEqual([{ enabled: true }]);
    await act(async () => {
      emit('awareness:event', tick);
      await settle();
    });
    expect(calls('voice-beta:soul-think')).toHaveLength(1);
  });
});

describe('Awareness menu and the keyboard (plan D14)', () => {
  it('Escape from a control inside closes it and hands the focus back to its button', async () => {
    setup();
    await open();
    const box = screen.getByRole('switch', { name: 'Stay aware' });
    box.focus();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('switch', { name: 'Stay aware' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Awareness' }));
  });
});
