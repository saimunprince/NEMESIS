import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { deletePastChat, loadPastChats, normalizeChat, normalizeChats } from './pastChats';
import { HistoryRail } from './HistoryRail';
import { PastChatView } from './PastChatView';

const file = [
  { id: 'a', title: 'What can you do?', messages: [{ role: 'user', text: 'What can you do?', timestamp: 100 }, { role: 'assistant', text: 'Lots.', timestamp: 200, source: 'voice' }] },
  { id: 'b', messages: [{ role: 'user', text: 'Second chat question', timestamp: 500 }, { role: 'tool', text: 'ignored' }] },
  { id: 'c', messages: [{ role: 'system', text: 'nothing to show' }] },
  { nope: true },
];

describe('earlier chats', () => {
  it('normalizes the chat file: newest first, empty and broken chats left out', () => {
    const chats = normalizeChats(file);
    expect(chats.map((c) => c.id)).toEqual(['b', 'a']);
    expect(chats[0].title).toBe('Second chat question');
    expect(chats[0].messages).toHaveLength(1);
    expect(chats[1].messages[1]).toMatchObject({ role: 'assistant', voice: true, at: 200 });
    expect(normalizeChat({ id: 'x', messages: [] })).toBeNull();
    expect(normalizeChats('nope')).toEqual([]);
  });

  it('treats a missing chat file as no chats', async () => {
    const { bridge } = fakeBridge({ 'load-chats': null });
    expect(await loadPastChats(createIpcClient(bridge))).toEqual({ ok: true, chats: [] });
  });

  // BL-07: the page asks main to delete the one chat; it never reads the list and writes it back whole.
  it('deletes with one request to main and never writes the whole list back', async () => {
    const { bridge, invoke } = fakeBridge({ 'load-chats': () => file, 'save-chats': { success: true }, 'chats:delete': { success: true, removed: true } });
    expect(await deletePastChat(createIpcClient(bridge), 'a')).toEqual({ ok: true });
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['chats:delete']);
    expect(invoke).toHaveBeenCalledWith('chats:delete', { id: 'a' });
  });

  it('says so when main could not read or write the chat file', async () => {
    const unread = fakeBridge({ 'chats:delete': { success: false, error: 'read_failed' } });
    expect(await deletePastChat(createIpcClient(unread.bridge), 'a')).toEqual({ ok: false, text: 'Could not read the chat file, so nothing was deleted.' });
    const unwritten = fakeBridge({ 'chats:delete': { success: false, error: 'write_failed' } });
    expect((await deletePastChat(createIpcClient(unwritten.bridge), 'a')).ok).toBe(false);
    const thrown = fakeBridge({ 'chats:delete': () => {
      throw new Error('disk');
    } });
    expect((await deletePastChat(createIpcClient(thrown.bridge), 'a')).ok).toBe(false);
    for (const b of [unread, unwritten, thrown]) expect(b.invoke).not.toHaveBeenCalledWith('save-chats', expect.anything());
  });

  it('lists earlier chats in the rail and opens one read-only, deleting after a confirm', async () => {
    const chats = normalizeChats(file);
    const opened: string[] = [];
    const user = userEvent.setup();
    const { unmount } = render(<HistoryRail chats={[]} activeChatId="x" currentMessages={[]} onOpen={() => {}} past={chats} onOpenPast={(c) => opened.push(c.id)} />);
    await user.click(within(screen.getByRole('list', { name: 'Earlier' })).getByText('What can you do?'));
    expect(opened).toEqual(['a']);
    unmount();

    const { bridge, invoke } = fakeBridge({ 'load-chats': () => file, 'chats:delete': { success: true, removed: true } });
    let deleted = false;
    render(<PastChatView ipc={createIpcClient(bridge)} chat={chats[1]} onClose={() => {}} onDeleted={() => (deleted = true)} />);
    expect(screen.getByText('Lots.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Delete chat/ }));
    await user.click(within(screen.getByRole('group', { name: 'Delete this chat for good?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toBe(true));
    expect(invoke).toHaveBeenCalledWith('chats:delete', { id: chats[1].id });
    expect(invoke).not.toHaveBeenCalledWith('save-chats', expect.anything());
  });
});
