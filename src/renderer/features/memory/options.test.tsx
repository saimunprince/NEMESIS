import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { MemoryPage } from './MemoryPage';

// Intelligence plan I1 and I2: two memory options, both off until the owner turns them on.

function setup(start = { stateCard: false, corrections: false }) {
  const current = { ...start };
  const bridge = fakeBridge({
    'memory:status': () => ({
      ok: true,
      enabled: true,
      ready: true,
      paused: false,
      stats: { memories: 0, candidates: 0, pinned: 0, sessions: 1, turns: 4, openIntentions: 0 },
      pinned: { count: 0, chars: 0, max: 20, maxChars: 1400 },
      embeddings: { enabled: false, state: 'off', model: 'nomic-embed-text', indexed: 0, total: 0, lastError: '' },
      stateCard: { enabled: current.stateCard },
      corrections: { enabled: current.corrections },
    }),
    'memory:list': () => ({ ok: true, items: [] }),
    'memory:set-option': ({ name, enabled }: { name: 'stateCard' | 'corrections'; enabled: boolean }) => {
      current[name] = enabled;
      return { ok: true, enabled };
    },
  });
  const user = userEvent.setup();
  render(<MemoryPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
  return { ...bridge, user };
}

afterEach(() => setLanguage('en'));

describe('memory options (intelligence plan I1, I2)', () => {
  it('both are off by default; each is turned on by its own switch and says so', async () => {
    const { user, invoke } = setup();
    const card = (await screen.findByLabelText('Start each conversation with what matters')) as HTMLInputElement;
    const fixes = screen.getByLabelText('Corrections and unconfirmed notes') as HTMLInputElement;
    expect(card.checked).toBe(false);
    expect(fixes.checked).toBe(false);
    // The long help is folded behind "Learn more" (first sentence visible) until opened.
    expect(screen.queryByText(/It is not used while each person has their own memory/)).toBeNull();
    for (const more of screen.getAllByRole('button', { name: 'Learn more' })) await user.click(more);
    expect(screen.getByText(/It is not used while each person has their own memory/)).toBeTruthy();
    expect(screen.getByText(/is marked unconfirmed until you say it or edit it/)).toBeTruthy();

    await user.click(card);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-option', { name: 'stateCard', enabled: true }));
    expect(await screen.findByText('The brain now starts with your memory card.')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Start each conversation with what matters') as HTMLInputElement).checked).toBe(true));
    expect(invoke).not.toHaveBeenCalledWith('memory:set-option', { name: 'corrections', enabled: true });

    await user.click(screen.getByLabelText('Corrections and unconfirmed notes'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-option', { name: 'corrections', enabled: true }));
    expect(await screen.findByText('Corrections are on.')).toBeTruthy();
  });

  it('turning one off again says so', async () => {
    const { user, invoke } = setup({ stateCard: true, corrections: true });
    const fixes = (await screen.findByLabelText('Corrections and unconfirmed notes')) as HTMLInputElement;
    expect(fixes.checked).toBe(true);
    await user.click(fixes);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-option', { name: 'corrections', enabled: false }));
    expect(await screen.findByText('Corrections are off.')).toBeTruthy();
  });

  it('a store that does not report the options shows no switch for them', async () => {
    const bridge = fakeBridge({
      'memory:status': () => ({
        ok: true,
        enabled: true,
        ready: true,
        paused: false,
        stats: { memories: 0, candidates: 0, pinned: 0, sessions: 1, turns: 4, openIntentions: 0 },
        pinned: { count: 0, chars: 0, max: 20, maxChars: 1400 },
        embeddings: { enabled: false, state: 'off', model: 'nomic-embed-text', indexed: 0, total: 0, lastError: '' },
      }),
      'memory:list': () => ({ ok: true, items: [] }),
    });
    render(<MemoryPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
    await screen.findByLabelText('Pause memory');
    expect(screen.queryByLabelText('Start each conversation with what matters')).toBeNull();
    expect(screen.queryByLabelText('Corrections and unconfirmed notes')).toBeNull();
  });

  it('has Bangla labels', async () => {
    setLanguage('bn');
    setup();
    expect(await screen.findByLabelText('প্রতিটি কথোপকথন জরুরি বিষয় দিয়ে শুরু')).toBeTruthy();
    expect(screen.getByLabelText('সংশোধন আর অনিশ্চিত নোট')).toBeTruthy();
    // Counts in Bangla digits ("০ / ২০" pinned, "১" conversation), formal Bangla, and a wider column's help folded.
    const stats = document.querySelector('.nx-mem-stats')?.textContent ?? '';
    expect(stats).toContain('০/২০');
    expect(stats).toContain('১');
    expect(stats).not.toMatch(/[0-9]/);
    expect(screen.getByRole('button', { name: 'মনে রাখুন' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'আরও জানুন' }).length).toBeGreaterThan(0);
  });
});

// Version 1: the second copy of each memory backup has a switch here, on unless turned off.
describe('memory backup mirror (version 1)', () => {
  function withMirror(mirror: { enabled: boolean; folder: string } | null) {
    const current = { on: mirror?.enabled ?? false };
    const bridge = fakeBridge({
      'memory:status': () => ({
        ok: true,
        enabled: true,
        ready: true,
        paused: false,
        stats: { memories: 0, candidates: 0, pinned: 0, sessions: 1, turns: 4, openIntentions: 0 },
        pinned: { count: 0, chars: 0, max: 20, maxChars: 1400 },
        embeddings: { enabled: false, state: 'off', model: 'nomic-embed-text', indexed: 0, total: 0, lastError: '' },
        ...(mirror ? { mirror: { enabled: current.on, folder: mirror.folder } } : {}),
      }),
      'memory:list': () => ({ ok: true, items: [] }),
      'memory:set-option': ({ name, enabled }: { name: string; enabled: boolean }) => {
        if (name === 'backupMirror') current.on = enabled;
        return { ok: true, enabled };
      },
    });
    const user = userEvent.setup();
    render(<MemoryPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
    return { ...bridge, user };
  }

  it('is on, names the folder, and can be turned off and on again', async () => {
    const { user, invoke } = withMirror({ enabled: true, folder: 'D:\\Docs\\Jarvis Data\\memory-backups\\local' });
    const copy = (await screen.findByLabelText('Keep a second copy of memory backups')) as HTMLInputElement;
    expect(copy.checked).toBe(true);
    for (const more of screen.getAllByRole('button', { name: 'Learn more' })) await user.click(more);
    expect(screen.getByText(/also copied to D:\\Docs\\Jarvis Data\\memory-backups\\local/)).toBeTruthy();
    expect(screen.getByText(/synced to a cloud drive, they are synced too/)).toBeTruthy();

    await user.click(copy);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-option', { name: 'backupMirror', enabled: false }));
    expect(await screen.findByText('Backups are no longer copied to the second folder.')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Keep a second copy of memory backups') as HTMLInputElement).checked).toBe(false));

    await user.click(screen.getByLabelText('Keep a second copy of memory backups'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-option', { name: 'backupMirror', enabled: true }));
    expect(await screen.findByText('Backups are now also copied to the second folder.')).toBeTruthy();
  });

  it('a store with no second folder shows no switch', async () => {
    withMirror(null);
    await screen.findByText(/Memories/i, {}, { timeout: 3000 }).catch(() => null);
    await waitFor(() => expect(screen.queryByLabelText('Keep a second copy of memory backups')).toBeNull());
  });

  it('the Bangla words are there too', async () => {
    setLanguage('bn');
    withMirror({ enabled: true, folder: 'X' });
    expect(await screen.findByLabelText('মেমরি ব্যাকআপের দ্বিতীয় কপি রাখুন')).toBeTruthy();
  });
});
