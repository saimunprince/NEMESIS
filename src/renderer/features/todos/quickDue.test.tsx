import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseQuickDue } from './quickDue';
import { dayInput, dueToday, TodoForm } from './TodosPage';

// Tuesday 8 December 2026, 10:30 in the morning.
const now = new Date(2026, 11, 8, 10, 30);

describe('typed due dates', () => {
  it('reads a day and a time out of the words', () => {
    expect(parseQuickDue('Call mom tomorrow 6pm', now)).toEqual({ title: 'Call mom', date: '2026-12-09', time: '18:00' });
    expect(parseQuickDue('Pay rent today', now)).toEqual({ title: 'Pay rent', date: '2026-12-08', time: '' });
    expect(parseQuickDue('Movie tonight', now)).toEqual({ title: 'Movie', date: '2026-12-08', time: '20:00' });
    expect(parseQuickDue('Dentist day after tomorrow at 9:15 am', now)).toEqual({ title: 'Dentist', date: '2026-12-10', time: '09:15' });
    expect(parseQuickDue('Submit report on friday', now)).toEqual({ title: 'Submit report', date: '2026-12-11', time: '' });
    expect(parseQuickDue('Gym tuesday', now)).toEqual({ title: 'Gym', date: '2026-12-15', time: '' });
    expect(parseQuickDue('Renew passport in 2 weeks', now)).toEqual({ title: 'Renew passport', date: '2026-12-22', time: '' });
    expect(parseQuickDue('Party 31 dec 21:00', now)).toEqual({ title: 'Party', date: '2026-12-31', time: '21:00' });
    expect(parseQuickDue('Tax papers jan 5', now)).toEqual({ title: 'Tax papers', date: '2027-01-05', time: '' });
    expect(parseQuickDue('Pay bill on 15th', now)).toEqual({ title: 'Pay bill', date: '2026-12-15', time: '' });
    expect(parseQuickDue('Pay bill on 5th', now)).toEqual({ title: 'Pay bill', date: '2027-01-05', time: '' });
    expect(parseQuickDue('মাকে ফোন আগামীকাল', now)).toEqual({ title: 'মাকে ফোন', date: '2026-12-09', time: '' });
  });

  it('a time alone means today when it is still ahead, else tomorrow', () => {
    expect(parseQuickDue('Stand-up at 11:00', now)).toEqual({ title: 'Stand-up', date: '2026-12-08', time: '11:00' });
    expect(parseQuickDue('Stand-up at 9am', now)).toEqual({ title: 'Stand-up', date: '2026-12-09', time: '09:00' });
    expect(parseQuickDue('Tea at 4', now)).toEqual({ title: 'Tea', date: '2026-12-08', time: '16:00' });
    expect(parseQuickDue('Lunch at noon', now)).toEqual({ title: 'Lunch', date: '2026-12-08', time: '12:00' });
  });

  it('leaves plain words alone', () => {
    expect(parseQuickDue('Call the bank', now)).toBeNull();
    expect(parseQuickDue('Buy 6 eggs', now)).toBeNull();
    expect(parseQuickDue('I sat in the sun', now)).toBeNull();
    expect(parseQuickDue('Read chapter 12', now)).toBeNull();
    expect(parseQuickDue('tomorrow', now)).toBeNull();
    expect(parseQuickDue('Fix 31 feb 2027 bug', now)).toBeNull();
  });

  it('skips a number that is not a time and still finds the real one', () => {
    expect(parseQuickDue('Buy 2 cakes at 5pm', now)).toEqual({ title: 'Buy 2 cakes', date: '2026-12-08', time: '17:00' });
  });
});

describe('today filter', () => {
  it('keeps what is due today or overdue', () => {
    const at = (d: Date) => d.toISOString();
    const items = [
      { id: '1', title: 'old', dueAt: at(new Date(2026, 11, 7, 9)), allDay: false, focus: false },
      { id: '2', title: 'today', dueAt: at(new Date(2026, 11, 8, 18)), allDay: false, focus: false },
      { id: '3', title: 'later', dueAt: at(new Date(2026, 11, 12, 9)), allDay: false, focus: false },
      { id: '4', title: 'no day', dueAt: null, allDay: false, focus: false },
    ];
    expect(dueToday(items, now).map((i) => i.title)).toEqual(['old', 'today']);
  });
});

describe('add form with typed due dates', () => {
  const setup = () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_fields: { title: string; dueAt: string | null; allDay: boolean }) => '');
    render(<TodoForm initial={{ title: '', date: '', time: '' }} quickDue submitLabel="Add" onSubmit={onSubmit} />);
    return { user, onSubmit };
  };

  it('shows what it read and saves the cleaned title with that due day', async () => {
    const { user, onSubmit } = setup();
    expect(screen.getByText(/Try “Call mom tomorrow 6pm”/)).toBeTruthy();
    await user.type(screen.getByLabelText('To-do'), 'Call mom tomorrow 6pm');
    expect(screen.getByText(/Will add “Call mom”, due Tomorrow, /)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const sent = onSubmit.mock.calls[0][0];
    expect(sent.title).toBe('Call mom');
    expect(sent.allDay).toBe(false);
    const due = new Date(sent.dueAt!);
    expect(`${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`).toBe(dayInput(1));
    expect(due.getHours()).toBe(18);
  });

  it('"Keep my words" saves the text as typed, with no due day', async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText('To-do'), 'Watch Tomorrow Never Dies tomorrow');
    await user.click(screen.getByRole('button', { name: 'Keep my words, no due day' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit.mock.calls[0][0]).toEqual({ title: 'Watch Tomorrow Never Dies tomorrow', dueAt: null, allDay: false });
  });

  it('a day picked in the field wins over the words', async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText('To-do'), 'Call mom tomorrow');
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(screen.queryByText(/Will add/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ title: 'Call mom tomorrow', allDay: true });
  });

  it('the edit form does not read dates out of an existing title', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_fields: { title: string; dueAt: string | null; allDay: boolean }) => '');
    render(<TodoForm initial={{ title: 'Call mom tomorrow', date: '', time: '' }} submitLabel="Save" onSubmit={onSubmit} />);
    expect(screen.queryByText(/Will add/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit.mock.calls[0][0]).toEqual({ title: 'Call mom tomorrow', dueAt: null, allDay: false });
  });
});
