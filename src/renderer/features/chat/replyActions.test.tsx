import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { createIpcClient } from '../../services/ipc';
import type { Message } from '../../state/chatMachine';
import { fakeBridge } from '../../test/fakes';
import { MessageList } from './MessageList';
import { retryTarget } from './retry';
import { withAttachments } from '../../services/attachments';

const user1: Message = { id: 'u1', role: 'user', text: 'Show me a list', via: 'typed', at: 1000 };
const reply = (text: string, extra: Partial<Message> = {}): Message => ({ id: 'a1', role: 'assistant', text, at: 2000, ...extra });

function setup(messages: Message[], props: Partial<Parameters<typeof MessageList>[0]> = {}, answers: Record<string, unknown> = { 'clipboard-write': { success: true }, 'open-external-link': { success: true } }) {
  const bridge = fakeBridge(answers);
  const user = userEvent.setup();
  const ipc = createIpcClient(bridge.bridge);
  const view = render(
    <SessionDepsContext.Provider value={{ ipc }}>
      <MessageList messages={messages} {...props} />
    </SessionDepsContext.Provider>,
  );
  return { bridge, user, view, ipc };
}

describe('retry target', () => {
  it('is the last reply, with the last message the user sent', () => {
    expect(retryTarget([user1, reply('Here.')])).toEqual({ rowId: 'a1', text: 'Show me a list' });
    expect(retryTarget([user1, reply('Here.'), { id: 'e1', role: 'error', text: 'Lost the line', at: 3 }])).toEqual({ rowId: 'e1', text: 'Show me a list' });
  });

  it('is nothing before a reply, or when the message carried files', () => {
    expect(retryTarget([])).toBeNull();
    expect(retryTarget([user1])).toBeNull();
    expect(retryTarget([reply('Hello'), user1])).toBeNull();
    const withFile: Message = { ...user1, text: withAttachments('Read this', [{ name: 'a.txt', path: 'D:/stage/a.txt' }]) };
    expect(retryTarget([withFile, reply('ok')])).toBeNull();
  });
});

describe('reply actions', () => {
  it('renders lists, code and bold as elements, never as HTML from the reply', () => {
    setup([user1, reply('Sure:\n\n- **one**\n- two\n\n```\nnpm run build\n```\n<img src=x onerror=alert(1)>')]);
    const log = screen.getByRole('log');
    expect(within(log).getAllByRole('listitem').some((li) => li.textContent === 'one')).toBe(true);
    expect(log.querySelector('strong')?.textContent).toBe('one');
    expect(log.querySelector('pre code')?.textContent).toBe('npm run build');
    expect(log.querySelector('img')).toBeNull();
  });

  it('keeps the line breaks of a plain reply', () => {
    setup([user1, reply('line one\nline two')]);
    expect(screen.getByRole('log').querySelector('.nx-md p')?.textContent).toBe('line one\nline two');
  });

  it('opens a link through the app, not in the page', async () => {
    const { bridge, user } = setup([user1, reply('See [the docs](https://example.com/docs) and [bad](javascript:alert(1)).')]);
    await user.click(screen.getByRole('link', { name: 'the docs' }));
    // R4-URL-12: with the link's visible text, and its real host shown when pointed at.
    expect(bridge.invoke).toHaveBeenCalledWith('open-external-link', { url: 'https://example.com/docs', text: 'the docs' });
    expect(screen.getByRole('link', { name: 'the docs' }).getAttribute('title')).toBe('example.com\nhttps://example.com/docs');
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
  });

  it('links a plain https address, but never inside code', async () => {
    const { bridge, user } = setup([user1, reply('[warm] Read https://example.com/a_b. Then run `curl https://example.com/x`:\n```\nhttps://example.com/in-code\n```')]);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    await user.click(links[0]);
    expect(bridge.invoke).toHaveBeenCalledWith('open-external-link', { url: 'https://example.com/a_b', text: 'https://example.com/a_b' });
    expect(screen.getByRole('log').querySelector('pre code')?.textContent).toBe('https://example.com/in-code');
    expect(screen.getByRole('log').textContent).not.toContain('warm');
  });

  it('copies a reply as shown (voice directions left out) and says Copied', async () => {
    const { bridge, user } = setup([user1, reply('[smiling] The answer is **42**.')]);
    await user.click(screen.getByRole('button', { name: 'Copy this reply' }));
    expect(bridge.invoke).toHaveBeenCalledWith('clipboard-write', { text: 'The answer is **42**.' });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Copied/ })).toBeTruthy());
  });

  it('copies a code block on its own', async () => {
    const { bridge, user } = setup([user1, reply('Run:\n```\npnpm ui:test\n```')]);
    await user.click(screen.getByRole('button', { name: 'Copy this code' }));
    expect(bridge.invoke).toHaveBeenCalledWith('clipboard-write', { text: 'pnpm ui:test' });
  });

  it('says so when the clipboard refused', async () => {
    const { user } = setup([user1, reply('Hello')], {}, { 'clipboard-write': { error: 'denied' } });
    await user.click(screen.getByRole('button', { name: 'Copy this reply' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Could not copy/ })).toBeTruthy());
  });

  it('has no actions on a reply that is still streaming', () => {
    setup([user1, reply('Thinking', { live: true })], { retryId: 'a1', onRetry: () => {} });
    expect(screen.queryByRole('button', { name: 'Copy this reply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('puts Retry only under the chosen reply; it waits while Jarvis is busy', async () => {
    const onRetry = vi.fn();
    const messages = [user1, reply('First'), { ...user1, id: 'u2', text: 'Again' }, reply('Second', { id: 'a2' })];
    const { user, view, ipc } = setup(messages, { retryId: 'a2', onRetry, retryBusy: true });
    const retry = screen.getAllByRole('button', { name: 'Retry' });
    expect(retry).toHaveLength(1);
    expect((retry[0] as HTMLButtonElement).disabled).toBe(true);
    view.rerender(
      <SessionDepsContext.Provider value={{ ipc }}>
        <MessageList messages={messages} retryId="a2" onRetry={onRetry} retryBusy={false} />
      </SessionDepsContext.Provider>,
    );
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows "Jump to latest" after scrolling up, and goes back down', () => {
    setup([user1, reply('Hello')]);
    const scroller = screen.getByLabelText('Conversation with Jarvis') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    act(() => {
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
    });
    const jump = screen.getByRole('button', { name: 'Jump to latest' });
    fireEvent.click(jump);
    expect(scroller.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });
});
