import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLanguage } from '../i18n';
import { LearnMore, splitHelp } from './LearnMore';

const LONG =
  'Off until you turn it on. After a task of several steps, when all is quiet, a low-cost model looks at that conversation and may suggest a memory note or a skill. It stops at once when you speak or type.';

describe('LearnMore (long help folds behind a small toggle)', () => {
  afterEach(() => setLanguage('en'));

  it('short help is shown whole, with no button', () => {
    render(<LearnMore text="Saved on this PC only." />);
    expect(screen.getByText('Saved on this PC only.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('long help keeps its first sentence; "Learn more" opens the rest and "Show less" folds it again', async () => {
    render(<LearnMore text={LONG} />);
    expect(screen.getByText('Off until you turn it on.')).toBeTruthy();
    expect(screen.queryByText(/low-cost model/)).toBeNull();
    const user = userEvent.setup();
    const more = screen.getByRole('button', { name: 'Learn more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(screen.getByText(LONG)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText(/low-cost model/)).toBeNull();
  });

  it('splits Bangla at "।" and leaves text with no early sentence end whole', () => {
    const bn = 'আপনি চালু না করলে বন্ধ থাকে। ' + 'কয়েক ধাপের কোনো কাজের পরে একটি কম খরচের model প্রস্তাব দিতে পারে। '.repeat(3);
    expect(splitHelp(bn).first).toBe('আপনি চালু না করলে বন্ধ থাকে।');
    expect(splitHelp('x'.repeat(300)).rest).toBe('');
    setLanguage('bn');
    render(<LearnMore text={bn} />);
    expect(screen.getByRole('button', { name: 'আরও জানুন' })).toBeTruthy();
  });
});
