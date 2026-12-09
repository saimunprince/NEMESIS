import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { centreIn, DateField, dayText, monthGrid, parseDay, parseTime, TimeField } from './DateTimeFields';

describe('date and time helpers', () => {
  it('reads real days only', () => {
    expect(dayText(parseDay('2026-12-24')!)).toBe('2026-12-24');
    expect(parseDay('2026-02-31')).toBeNull();
    expect(parseDay('24/12/2026')).toBeNull();
    expect(parseTime('09:30')).toEqual({ hour: 9, minute: 30 });
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('9:30')).toBeNull();
  });

  it('a month page is six weeks from a Sunday and holds the whole month', () => {
    const grid = monthGrid(2026, 11);
    expect(grid.length).toBe(42);
    expect(grid[0].getDay()).toBe(0);
    expect(dayText(grid[0])).toBe('2026-11-29');
    expect(grid.filter((d) => d.getMonth() === 11).length).toBe(31);
    expect(dayText(monthGrid(2027, 1)[0])).toBe('2027-01-31');
  });
});

function Day({ start = '' }: { start?: string }) {
  const [v, setV] = useState(start);
  return (
    <>
      <label htmlFor="d">Due</label>
      <DateField id="d" value={v} onChange={setV} />
    </>
  );
}

function Clock({ onValue }: { onValue: (v: string) => void }) {
  const [v, setV] = useState('');
  return (
    <>
      <label htmlFor="c">Time</label>
      <TimeField id="c" value={v} onChange={(x) => { setV(x); onValue(x); }} />
    </>
  );
}

describe('date field', () => {
  it('picks a day from the calendar, moves by month, and clears', async () => {
    const user = userEvent.setup();
    render(<Day start="2026-12-08" />);
    const field = screen.getByLabelText('Due') as HTMLInputElement;
    await user.click(screen.getByRole('button', { name: 'Open the calendar' }));
    expect(screen.getByRole('dialog', { name: 'Calendar' })).toBeTruthy();
    const eighth = document.querySelector('[data-day="2026-12-08"]') as HTMLElement;
    expect(eighth.getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    await user.click(document.querySelector('[data-day="2027-01-15"]') as HTMLElement);
    expect(field.value).toBe('2027-01-15');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open the calendar' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(field.value).toBe('');
  });

  it('can be typed, flags a day that does not exist, and works from the keyboard', async () => {
    const user = userEvent.setup();
    render(<Day />);
    const field = screen.getByLabelText('Due') as HTMLInputElement;
    await user.type(field, '2026-02-31');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await user.clear(field);
    await user.type(field, '2026-12-08');
    expect(field.getAttribute('aria-invalid')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open the calendar' }));
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(field.value).toBe('2026-12-16');
    await user.click(screen.getByRole('button', { name: 'Open the calendar' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('time field', () => {
  it('picks the hour and the minute, and clears', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Clock onValue={onValue} />);
    const field = screen.getByLabelText('Time') as HTMLInputElement;
    await user.click(screen.getByRole('button', { name: 'Pick a time' }));
    const hours = screen.getByRole('group', { name: 'Hour' });
    const minutes = screen.getByRole('group', { name: 'Minute' });
    await user.click([...hours.querySelectorAll('button')].find((b) => b.textContent === '17')!);
    expect(field.value).toBe('17:00');
    await user.click([...minutes.querySelectorAll('button')].find((b) => b.textContent === '45')!);
    expect(field.value).toBe('17:45');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(field.value).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('time column centring', () => {
  it('jumps at once (not a smooth scroll that can be cut short), with scrollTop as the fallback', () => {
    const col = document.createElement('div');
    const scrollTo = vi.fn();
    Object.defineProperty(col, 'scrollTo', { value: scrollTo, configurable: true });
    centreIn(col, 704);
    expect(scrollTo).toHaveBeenCalledWith({ top: 704, behavior: 'instant' });

    const plain = document.createElement('div');
    Object.defineProperty(plain, 'scrollTo', { value: undefined, configurable: true });
    centreIn(plain, 96);
    expect(plain.scrollTop).toBe(96);
  });
});
