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

  it('deletes by reading the file again and writing it back without that chat', async () => {
    const latest = [...file, { id: 'd', messages: [{ role: 'user', text: 'newer, written meanwhile' }] }];
    const { bridge, invoke } = fakeBridge({ 'load-chats': () => latest, 'save-chats': { success: true } });
    expect(await deletePastChat(createIpcClient(bridge), 'a')).toEqual({ ok: true });
    const saved = invoke.mock.calls.find((c) => c[0] === 'save-chats')![1] as { id?: string }[];
    expect(saved.map((c) => c.id)).toEqual(['b', 'c', undefined, 'd']);
  });

  it('refuses to delete when the file cannot be read', async () => {
    const { bridge, invoke } = fakeBridge({ 'load-chats': () => {
      throw new Error('disk');
    } });
    const res = await deletePastChat(createIpcClient(bridge), 'a');
    expect(res.ok).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith('save-chats', expect.anything());
  });

  it('lists earlier chats in the rail and opens one read-only, deleting after a confirm', async () => {
    const chats = normalizeChats(file);
    const opened: string[] = [];
    const user = userEvent.setup();
    const { unmount } = render(<HistoryRail chats={[]} activeChatId="x" currentMessages={[]} onOpen={() => {}} past={chats} onOpenPast={(c) => opened.push(c.id)} />);
    await user.click(within(screen.getByRole('list', { name: 'Earlier' })).getByText('What can you do?'));
    expect(opened).toEqual(['a']);
    unmount();

    const { bridge, invoke } = fakeBridge({ 'load-chats': () => file, 'save-chats': { success: true } });
    let deleted = false;
    render(<PastChatView ipc={createIpcClient(bridge)} chat={chats[1]} onClose={() => {}} onDeleted={() => (deleted = true)} />);
    expect(screen.getByText('Lots.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Delete chat/ }));
    await user.click(within(screen.getByRole('group', { name: 'Delete this chat for good?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toBe(true));
    expect(invoke).toHaveBeenCalledWith('save-chats', expect.any(Array));
  });
});
