import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cardPlace, Tour, TOUR_STEPS } from './Tour';

describe('guided tour', () => {
  it('walks every stop forward and back, and Done closes it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Tour onClose={onClose} />);
    expect(screen.getByRole('heading', { name: 'What Jarvis is doing' })).toBeTruthy();
    expect(screen.getByText(`1 of ${TOUR_STEPS.length}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { name: 'Type or talk' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'What Jarvis is doing' })).toBeTruthy();
    for (let i = 1; i < TOUR_STEPS.length; i += 1) await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape and Skip end it', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Tour onClose={onClose} />);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps the card on screen: under the target, above it near the bottom, centred with no target', () => {
    const view = { width: 1280, height: 800 };
    expect(cardPlace({ top: 100, left: 600, width: 80, height: 40 }, view, 180).top).toBe(160);
    expect(cardPlace({ top: 740, left: 600, width: 80, height: 40 }, view, 180).top).toBe(540);
    expect(cardPlace({ top: 10, left: 1260, width: 20, height: 20 }, view, 180).left).toBe(928);
    expect(cardPlace(null, view, 180)).toEqual({ top: 310, left: 470 });
  });
});
