import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MessageList } from './MessageList';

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
});
