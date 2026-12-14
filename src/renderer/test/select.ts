import { fireEvent, within } from '@testing-library/react';

/**
 * Helpers for tests that use the app's own drop-down (components/Select.tsx) the way a user does:
 * a click on its button opens the list, a click on an option chooses it.
 */

const isOpen = (trigger: HTMLElement) => trigger.getAttribute('aria-expanded') === 'true';

/** The options of a drop-down; opens it when it is closed, and leaves it open. */
export function optionsOf(trigger: HTMLElement): HTMLElement[] {
  if (!isOpen(trigger)) fireEvent.click(trigger);
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  if (!list) throw new Error('The list did not open (is the control disabled?)');
  return within(list).getAllByRole('option');
}

function read<T>(trigger: HTMLElement, each: (option: HTMLElement) => T): T[] {
  const was = isOpen(trigger);
  const out = optionsOf(trigger).map(each);
  if (!was) fireEvent.click(trigger);
  return out;
}

/** The values a drop-down offers, in order. */
export const valuesOf = (trigger: HTMLElement): string[] => read(trigger, (o) => o.dataset.value ?? '');

/** The labels a drop-down offers, in order. */
export const labelsOf = (trigger: HTMLElement): string[] => read(trigger, (o) => o.textContent ?? '');

/** Chooses the option with this value: opens the list and clicks the option. */
export function pick(trigger: HTMLElement, value: string): void {
  const option = optionsOf(trigger).find((o) => o.dataset.value === value);
  if (!option) throw new Error(`No option with the value "${value}"`);
  fireEvent.click(option);
}
