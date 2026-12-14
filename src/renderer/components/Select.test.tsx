import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Select, type SelectOption } from './Select';
import { installUiSounds } from '../services/sfx';

const FRUIT: SelectOption[] = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
  { value: 'x', label: 'Blocked', disabled: true },
  { value: 'c', label: 'Cherry' },
  { value: 'd', label: 'Citron' },
];

/** A page with the drop-down under a label, a parent that closes on Escape, and a button after it. */
function setup(props: { start?: string; disabled?: boolean; options?: SelectOption[] } = {}) {
  const onChange = vi.fn();
  const onParentKey = vi.fn();
  function Host() {
    const [value, setValue] = useState(props.start ?? 'a');
    return (
      <div onKeyDown={(e) => onParentKey(e.key)}>
        <label htmlFor="fruit">Fruit</label>
        <Select
          id="fruit"
          value={value}
          disabled={props.disabled}
          options={props.options ?? FRUIT}
          onChange={(v) => {
            onChange(v);
            setValue(v);
          }}
        />
        <button type="button">After</button>
      </div>
    );
  }
  render(<Host />);
  const user = userEvent.setup();
  const trigger = screen.getByRole('combobox', { name: 'Fruit' }) as HTMLButtonElement;
  const active = () => document.getElementById(trigger.getAttribute('aria-activedescendant') ?? '')?.textContent ?? '';
  return { user, trigger, onChange, onParentKey, active };
}

const isOpen = (trigger: HTMLElement) => trigger.getAttribute('aria-expanded') === 'true';

describe('Select: with the mouse', () => {
  it('opens on a press, marks the chosen option, and a press on another option chooses it', async () => {
    const { user, trigger, onChange } = setup();
    expect(trigger.textContent).toBe('Apple');
    expect(trigger.value).toBe('a');
    expect(isOpen(trigger)).toBe(false);
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(trigger);
    expect(isOpen(trigger)).toBe(true);
    const list = screen.getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(list.id);
    const options = within(list).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Apple', 'Banana', 'Blocked', 'Cherry', 'Citron']);
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    // The check mark is on the chosen one only.
    expect(options.map((o) => o.querySelector('.nx-select-check') !== null)).toEqual([true, false, false, false, false]);

    await user.click(within(list).getByRole('option', { name: 'Cherry' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('c');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.textContent).toBe('Cherry');
    expect(trigger.value).toBe('c');
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    expect(screen.getByRole('option', { name: 'Cherry' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('option', { name: 'Apple' }).getAttribute('aria-selected')).toBe('false');
  });

  it('choosing the option already chosen changes nothing', async () => {
    const { user, trigger, onChange } = setup({ start: 'b' });
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: 'Banana' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(isOpen(trigger)).toBe(false);
  });

  it('a second press on the button, or a press anywhere else, closes it', async () => {
    const { user, trigger, onChange } = setup();
    await user.click(trigger);
    await user.click(trigger);
    expect(isOpen(trigger)).toBe(false);
    await user.click(trigger);
    expect(isOpen(trigger)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'After' }));
    expect(isOpen(trigger)).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a disabled option cannot be chosen', async () => {
    const { user, trigger, onChange } = setup();
    await user.click(trigger);
    const blocked = screen.getByRole('option', { name: 'Blocked' });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    await user.click(blocked);
    expect(onChange).not.toHaveBeenCalled();
    expect(isOpen(trigger)).toBe(true);
    expect(trigger.textContent).toBe('Apple');
  });

  it('a disabled control does not open, by mouse or by keys', async () => {
    const { user, trigger, onChange } = setup({ disabled: true });
    expect(trigger.disabled).toBe(true);
    await user.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.click(screen.getByText('Fruit'));
    expect(screen.queryByRole('listbox')).toBeNull();
    trigger.focus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a value that no option has shows the first option, as a native list does', () => {
    const { trigger } = setup({ start: 'nope' });
    expect(trigger.textContent).toBe('Apple');
  });
});

describe('Select: its label', () => {
  it('is named by its label, and a press on the label opens it', async () => {
    const { user, trigger } = setup();
    expect(screen.getByLabelText('Fruit')).toBe(trigger);
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    await user.click(screen.getByText('Fruit'));
    expect(isOpen(trigger)).toBe(true);
    expect(document.activeElement).toBe(trigger);
    // A press on the label of an open list closes it (and does not open it again).
    await user.click(screen.getByText('Fruit'));
    expect(isOpen(trigger)).toBe(false);
  });

  it('inside a label that wraps it, choosing an option closes the list and leaves it closed', async () => {
    const onChange = vi.fn();
    render(
      <label>
        <span>Level</span>
        <Select value="all" onChange={onChange} options={[{ value: 'all', label: 'All' }, { value: 'error', label: 'Errors' }]} />
      </label>,
    );
    const user = userEvent.setup();
    const trigger = screen.getByLabelText('Level');
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: 'Errors' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('error');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('takes its name from aria-label when there is no label', () => {
    render(<Select aria-label="Day" value="1" onChange={() => {}} options={[{ value: '1', label: 'Monday' }]} />);
    expect(screen.getByRole('combobox', { name: 'Day' }).textContent).toBe('Monday');
  });
});

describe('Select: with the keyboard', () => {
  it('arrows open it and move over the options that can be chosen; Home and End jump', async () => {
    const { user, trigger, active } = setup({ start: 'b' });
    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{ArrowDown}');
    expect(isOpen(trigger)).toBe(true);
    // It opens on the chosen option.
    expect(active()).toBe('Banana');
    await user.keyboard('{ArrowDown}');
    expect(active()).toBe('Cherry'); // "Blocked" is skipped
    await user.keyboard('{ArrowUp}');
    expect(active()).toBe('Banana');
    await user.keyboard('{End}');
    expect(active()).toBe('Citron');
    await user.keyboard('{ArrowDown}');
    expect(active()).toBe('Citron'); // no wrap past the end
    await user.keyboard('{Home}');
    expect(active()).toBe('Apple');
    await user.keyboard('{ArrowUp}');
    expect(active()).toBe('Apple');
    // The focus never leaves the button.
    expect(document.activeElement).toBe(trigger);
  });

  it('Enter opens it, and Enter or Space choose the option the keys are on', async () => {
    const { user, trigger, onChange } = setup();
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(isOpen(trigger)).toBe(true);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(isOpen(trigger)).toBe(false);
    expect(document.activeElement).toBe(trigger);

    await user.keyboard(' ');
    expect(isOpen(trigger)).toBe(true);
    await user.keyboard('{End} ');
    expect(onChange).toHaveBeenLastCalledWith('d');
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(isOpen(trigger)).toBe(false);
    expect(trigger.textContent).toBe('Citron');
  });

  it('Escape closes the list, keeps the focus, and does not reach the page behind', async () => {
    const { user, trigger, onChange, onParentKey } = setup();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}{Escape}');
    expect(isOpen(trigger)).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(onChange).not.toHaveBeenCalled();
    expect(onParentKey).not.toHaveBeenCalledWith('Escape');
    expect(onParentKey).not.toHaveBeenCalledWith('ArrowDown');
    // With the list closed, Escape belongs to the page again.
    await user.keyboard('{Escape}');
    expect(onParentKey).toHaveBeenCalledWith('Escape');
  });

  it('typing jumps to the option that starts with the letters', async () => {
    const { user, trigger, onChange, active } = setup();
    await user.click(trigger);
    await user.keyboard('c');
    expect(active()).toBe('Cherry');
    // The same letter again: the next one that starts with it.
    await user.keyboard('c');
    expect(active()).toBe('Citron');
    await user.keyboard('c');
    expect(active()).toBe('Cherry');
    await user.keyboard('{Escape}');
    // Letters typed together make a word; a disabled option is never landed on.
    await user.click(trigger);
    await user.keyboard('ci');
    expect(active()).toBe('Citron');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('d');
  });

  it('typing on the closed control opens it on the match; "bl" finds nothing it may choose', async () => {
    const { user, trigger, active } = setup();
    trigger.focus();
    await user.keyboard('b');
    expect(isOpen(trigger)).toBe(true);
    expect(active()).toBe('Banana');
    await user.keyboard('l');
    expect(active()).toBe('Banana');
  });

  it('Tab closes it without choosing and moves on', async () => {
    const { user, trigger, onChange } = setup();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    await user.tab();
    expect(isOpen(trigger)).toBe(false);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });
});

describe('Select: interface sounds', () => {
  it('opening is one press, and a choice is one press, by mouse and by keys', async () => {
    const play = vi.fn();
    const remove = installUiSounds(document, play);
    const { user, trigger } = setup();
    await user.click(trigger);
    expect(play.mock.calls).toEqual([['click']]);
    await user.click(screen.getByRole('option', { name: 'Banana' }));
    expect(play.mock.calls).toEqual([['click'], ['click']]);
    // Arrow keys make no sound; Enter on an option is the one sound of the choice.
    play.mockClear();
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(play.mock.calls).toEqual([['click']]);
    expect(trigger.textContent).toBe('Cherry');
    // A disabled option is silent.
    play.mockClear();
    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: 'Blocked' }));
    expect(play.mock.calls).toEqual([['click']]);
    remove();
  });
});
