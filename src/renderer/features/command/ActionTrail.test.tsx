import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ActionTrail, TRAIL_ROWS } from './ActionTrail';
import type { TurnStep } from '../../state/turnSteps';

const step = (n: number, extra: Partial<TurnStep> = {}): TurnStep => ({ id: `s${n}`, tool: 'left_click', label: `Clicking ${n}`, target: `button ${n}`, live: false, ok: true, ...extra });

describe('action trail', () => {
  it('lists the newest steps with their real numbers, targets and endings', () => {
    const steps = [...Array.from({ length: 8 }, (_, i) => step(i + 1, { ms: 1500 })), step(9, { ok: false }), step(10, { live: true, ok: undefined })];
    render(<ActionTrail steps={steps} />);
    expect(screen.getByText('10 steps this turn')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(TRAIL_ROWS);
    expect(screen.queryByText('Clicking 3')).toBeNull();
    expect(screen.getByText('Clicking 4')).toBeTruthy();
    expect(screen.getByText('button 10')).toBeTruthy();
    expect(screen.getAllByText('1.5 s').length).toBe(5);
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Now')).toBeTruthy();
  });
});
