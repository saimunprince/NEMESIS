import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dayInput, TodoForm } from './TodosPage';

describe('quick due day', () => {
  it('writes days the way the date field does, across a month end', () => {
    expect(dayInput(0, new Date(2026, 11, 8))).toBe('2026-12-08');
    expect(dayInput(1, new Date(2026, 11, 31))).toBe('2027-01-01');
  });

  it('Today sets the due day; pressing it again clears it', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_fields: { title: string; dueAt: string | null; allDay: boolean }) => '');
    render(<TodoForm initial={{ title: '', date: '', time: '' }} submitLabel="Add" onSubmit={onSubmit} />);
    const today = screen.getByRole('button', { name: 'Today' });
    await user.click(today);
    expect(today.getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText(/Due/) as HTMLInputElement).value).toBe(dayInput(0));
    await user.type(screen.getByLabelText('To-do'), 'Call the bank');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ title: 'Call the bank', allDay: true });
    await user.click(today);
    expect(today.getAttribute('aria-pressed')).toBe('false');
  });
});
