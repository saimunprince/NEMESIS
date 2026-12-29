import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { Chat } from '../../state/chats';
import { chatAsText, chatFileName, chatMatches, normalizeChats, renamePastChat, resetRenamesForTests } from './pastChats';
import { HistoryRail } from './HistoryRail';
import { PastChatView } from './PastChatView';

const file = [
  { id: 'a', title: 'Trip plan', extra: 'kept', messages: [{ role: 'user', text: 'Plan a trip to Sylhet', timestamp: 100 }, { role: 'assistant', text: 'Day one: tea gardens.', timestamp: 200 }] },
  { id: 'b', messages: [{ role: 'user', text: 'Wi-Fi keeps dropping', timestamp: 500 }] },
];

beforeEach(() => resetRenamesForTests());

describe('chat search', () => {
  it('matches the title or any message, every word, case ignored', () => {
    const [b, a] = normalizeChats(file);
    expect(chatMatches(a, 'TEA day')).toBe(true);
    expect(chatMatches(a, 'trip')).toBe(true);
    expect(chatMatches(a, 'tea wifi')).toBe(false);
    expect(chatMatches(b, '   ')).toBe(true);
  });

  it('narrows this session and the earlier chats as you type', async () => {
    const user = userEvent.setup();
    const session: Chat[] = [{ id: 's1', title: 'Recipe for bhuna', updatedAt: 1, messages: [{ id: 'm', role: 'user', text: 'Recipe for bhuna', at: 1 }] }];
    render(<HistoryRail chats={session} activeChatId="other" currentMessages={[]} onOpen={() => {}} past={normalizeChats(file)} />);
    await user.type(screen.getByLabelText('Search chats'), 'tea');
    expect(screen.getByText('No chat of this session matches.')).toBeTruthy();
    const earlier = screen.getByRole('list', { name: 'Earlier' });
    expect(within(earlier).getByText('Trip plan')).toBeTruthy();
    expect(within(earlier).queryByText('Wi-Fi keeps dropping')).toBeNull();
    await user.clear(screen.getByLabelText('Search chats'));
    await user.type(screen.getByLabelText('Search chats'), 'zzz');
    expect(screen.getByText('No earlier chat matches.')).toBeTruthy();
  });
});

describe('rename an earlier chat', () => {
  // BL-07: one request to main, which changes the stored list itself (chat-store.js rename marks it titleSet).
  it('asks main to rename the one chat and never writes the whole list back', async () => {
    const { bridge, invoke } = fakeBridge({ 'load-chats': file, 'save-chats': { success: true }, 'chats:rename': { success: true, title: 'Sylhet weekend' } });
    const res = await renamePastChat(createIpcClient(bridge), 'a', '  Sylhet   weekend ');
    expect(res).toEqual({ ok: true, title: 'Sylhet weekend' });
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['chats:rename']);
    expect(invoke).toHaveBeenCalledWith('chats:rename', { id: 'a', title: 'Sylhet weekend' });
  });

  it('refuses an empty name, an unreadable file and a chat that is gone, without writing', async () => {
    const ok = fakeBridge({ 'chats:rename': { success: false, error: 'not_found' } });
    expect((await renamePastChat(createIpcClient(ok.bridge), 'a', '   ')).ok).toBe(false);
    expect(ok.invoke).not.toHaveBeenCalled();
    expect(await renamePastChat(createIpcClient(ok.bridge), 'nope', 'x')).toEqual({ ok: false, text: 'This chat is no longer in the chat file.' });
    const broken = fakeBridge({ 'chats:rename': { ok: false, code: 'ipc_failed' } });
    expect((await renamePastChat(createIpcClient(broken.bridge), 'a', 'x')).ok).toBe(false);
    for (const b of [ok, broken]) expect(b.invoke.mock.calls.some(([channel]) => channel === 'save-chats')).toBe(false);
  });

  it('renames from the chat page and shows the new name', async () => {
    const user = userEvent.setup();
    const { bridge, invoke } = fakeBridge({ 'load-chats': file, 'chats:rename': (arg: unknown) => ({ success: true, title: (arg as { title: string }).title }) });
    const chat = normalizeChats(file)[1];
    render(<PastChatView ipc={createIpcClient(bridge)} chat={chat} onClose={() => {}} onDeleted={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const box = screen.getByLabelText('Chat name') as HTMLInputElement;
    expect(box.value).toBe('Trip plan');
    await user.clear(box);
    await user.type(box, 'Sylhet weekend{Enter}');
    await waitFor(() => expect(screen.getByText('Renamed.')).toBeTruthy());
    expect(screen.getByRole('heading', { name: 'Sylhet weekend' })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('chats:rename', { id: chat.id, title: 'Sylhet weekend' });
  });
});

describe('copy and export an earlier chat', () => {
  const chat = normalizeChats(file)[1];

  it('writes the chat as text with who said what', () => {
    expect(chatAsText(chat, { you: 'You', jarvis: 'Jarvis' }, (at) => `t${at}`)).toBe('# Trip plan\n\n**You** (t100)\nPlan a trip to Sylhet\n\n**Jarvis** (t200)\nDay one: tea gardens.\n');
  });

  it('makes a safe file name', () => {
    expect(chatFileName('What is 6/7? <now>: "ok".')).toBe('What is 6 7 now ok.md');
    expect(chatFileName('***')).toBe('chat.md');
  });

  it('copies the whole chat through the app', async () => {
    const user = userEvent.setup();
    const { bridge, invoke } = fakeBridge({ 'clipboard-write': { success: true } });
    render(<PastChatView ipc={createIpcClient(bridge)} chat={chat} onClose={() => {}} onDeleted={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Copy chat' }));
    await waitFor(() => expect(screen.getByText('The chat is on the clipboard.')).toBeTruthy());
    const text = (invoke.mock.calls.find(([channel]) => channel === 'clipboard-write')![1] as { text: string }).text;
    expect(text).toContain('# ');
    expect(text).toContain('Day one: tea gardens.');
  });

  it('exports as a file download, or says it cannot', async () => {
    const user = userEvent.setup();
    const { bridge } = fakeBridge();
    render(<PastChatView ipc={createIpcClient(bridge)} chat={chat} onClose={() => {}} onDeleted={() => {}} />);
    // This test page has no way to make a file link: the page must say so, not pretend.
    const had = (URL as { createObjectURL?: unknown }).createObjectURL;
    (URL as { createObjectURL?: unknown }).createObjectURL = undefined;
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('alert').textContent).toMatch(/could not be exported/);

    const made: Blob[] = [];
    (URL as { createObjectURL?: unknown }).createObjectURL = (blob: Blob) => {
      made.push(blob);
      return 'blob:test';
    };
    const revoke = (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    (URL as { revokeObjectURL?: unknown }).revokeObjectURL = () => {};
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(1);
    expect(screen.getByText(/Export started/)).toBeTruthy();
    click.mockRestore();
    (URL as { createObjectURL?: unknown }).createObjectURL = had;
    (URL as { revokeObjectURL?: unknown }).revokeObjectURL = revoke;
  });
});
