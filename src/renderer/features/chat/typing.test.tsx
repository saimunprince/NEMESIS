import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { initialChatState } from '../../state/chatMachine';
import { Composer } from './Composer';

describe('the text box tells the home that words are being typed', () => {
  it('on each change that holds words, and never for blank space', () => {
    const onTyping = vi.fn();
    render(<Composer state={initialChatState} onSend={() => {}} onStop={() => {}} onTyping={onTyping} />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: '   ' } });
    expect(onTyping).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'ti' } });
    fireEvent.change(box, { target: { value: 'tidy' } });
    expect(onTyping).toHaveBeenCalledTimes(2);
  });

  it('works without anyone listening', () => {
    render(<Composer state={initialChatState} onSend={() => {}} onStop={() => {}} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello');
  });
});
