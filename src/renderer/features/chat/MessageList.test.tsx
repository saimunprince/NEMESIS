import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageList, SHOWN_ROWS } from './MessageList';
import type { Message } from '../../state/chatMachine';

describe('message list', () => {
  it('never shows voice directions, and shows a tool result under its line', () => {
    render(
      <MessageList
        messages={[
          { id: 'a', role: 'assistant', text: '[smiling] মনে রেখেছি, স্যার।', at: 1 },
          { id: 't', role: 'tool', tool: 'remember', text: 'Saving to memory', detail: 'Saved: Their favourite colour is teal.', at: 2 },
        ]}
      />,
    );
    expect(screen.getByText('মনে রেখেছি, স্যার।')).toBeTruthy();
    expect(document.body.textContent).not.toContain('[smiling]');
    expect(screen.getByText('Saved: Their favourite colour is teal.')).toBeTruthy();
  });

  it('a finished reply with no words draws nothing; one still being written keeps its line', () => {
    render(
      <MessageList
        messages={[
          { id: 'e', role: 'assistant', text: '', at: 1 },
          { id: 'v', role: 'assistant', text: '[calm]', at: 2 },
          { id: 'l', role: 'assistant', text: '', at: 3, live: true },
          { id: 'a', role: 'assistant', text: 'Canberra, Sir.', at: 4 },
        ]}
      />,
    );
    expect(document.querySelectorAll('.nx-msg-bot').length).toBe(2);
    expect(screen.getByText('Canberra, Sir.')).toBeTruthy();
  });

  it('a long chat shows its newest rows, and "Show earlier" adds more; a new chat starts again', () => {
    const chat = (prefix: string, count: number): Message[] =>
      Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, role: i % 2 ? 'assistant' : 'user', text: `${prefix} line ${i}`, at: i }) as Message);
    const long = chat('a', SHOWN_ROWS * 2 + 50);
    const view = render(<MessageList messages={long} />);
    const rows = () => document.querySelectorAll('.nx-log > li').length;
    expect(rows()).toBe(SHOWN_ROWS);
    expect(screen.queryByText(`a line ${long.length - 1}`)).toBeTruthy();
    expect(screen.queryByText('a line 0')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Show ${SHOWN_ROWS} earlier messages` }));
    expect(rows()).toBe(SHOWN_ROWS * 2);
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 earlier messages' }));
    expect(rows()).toBe(long.length);
    expect(screen.queryByText('a line 0')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /earlier messages/ })).toBeNull();
    // Another chat: back to the newest rows.
    view.rerender(<MessageList messages={chat('b', SHOWN_ROWS + 1)} />);
    expect(rows()).toBe(SHOWN_ROWS);
  });

  it('a short chat shows every row and no "Show earlier"', () => {
    render(<MessageList messages={[{ id: 'u', role: 'user', text: 'hi', at: 1 } as Message]} />);
    expect(screen.queryByRole('button', { name: /earlier messages/ })).toBeNull();
  });
});
