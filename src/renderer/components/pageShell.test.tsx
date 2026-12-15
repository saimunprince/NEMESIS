import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmButton, PageShell } from './PageShell';

describe('a page keeps the keyboard', () => {
  it('opens with the focus inside it, and Escape closes it', () => {
    const onClose = vi.fn();
    render(
      <PageShell id="p1" title="Notes" icon="note" onClose={onClose}>
        <p>Nothing here yet.</p>
      </PageShell>,
    );
    const page = screen.getByRole('dialog');
    expect(page.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('holds the focus after a press on an empty part of it, so Escape still closes it', () => {
    const onClose = vi.fn();
    render(
      <PageShell id="p2" title="Notes" icon="note" onClose={onClose}>
        <p>Nothing here yet.</p>
      </PageShell>,
    );
    // A press on text or empty space focuses the nearest focusable ancestor: the page must be one
    // (without it the focus falls to the document and the page's keys stop working).
    const page = screen.getByRole('dialog');
    expect(page.getAttribute('tabindex')).toBe('-1');
    page.focus();
    expect(document.activeElement).toBe(page);
    fireEvent.keyDown(page, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// Plan D14: someone who works by keyboard or switch never lands on the app behind a page.
describe('Tab stays inside a page', () => {
  function setup(body: React.ReactNode) {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Behind the page</button>
        <PageShell id="p3" title="Routines" icon="clock" onClose={() => {}}>
          {body}
        </PageShell>
        <button type="button">Also behind</button>
      </>,
    );
    return { user, page: screen.getByRole('dialog') };
  }

  it('Shift+Tab from the page itself (after a press on an empty part) goes to its last control', async () => {
    const { user, page } = setup(<button type="button">Run now</button>);
    page.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Run now' }));
  });

  it('counts a closed list\'s summary as the last stop, not the controls folded inside it', async () => {
    const { user } = setup(
      <>
        <button type="button">Run now</button>
        <details>
          <summary>History</summary>
          <button type="button">Hidden inside</button>
        </details>
      </>,
    );
    screen.getByText('History').focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByText('History'));
  });

  it('treats a group of radios as one stop at the end', async () => {
    const { user } = setup(
      <fieldset>
        <legend>Speed</legend>
        <label>
          <input type="radio" name="speed" value="slow" defaultChecked /> Slow
        </label>
        <label>
          <input type="radio" name="speed" value="fast" /> Fast
        </label>
      </fieldset>,
    );
    screen.getByRole('radio', { name: 'Slow' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('skips controls taken out of the order', async () => {
    const { user } = setup(
      <>
        <button type="button">Save</button>
        <input type="file" tabIndex={-1} aria-label="Pick a file" />
      </>,
    );
    screen.getByRole('button', { name: 'Save' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });
});

describe('the in-place "Are you sure?"', () => {
  it('moves the focus to Yes, and Cancel or Escape give it back to the button without closing the page', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    render(
      <PageShell id="p4" title="Memory" icon="note" onClose={onClose}>
        <ConfirmButton label="Forget" question="Forget this?" yes="Yes, forget" onConfirm={onConfirm} />
      </PageShell>,
    );
    await user.click(screen.getByRole('button', { name: 'Forget' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Yes, forget' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Forget' }));
    await user.click(screen.getByRole('button', { name: 'Forget' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Forget this?' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Forget' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
