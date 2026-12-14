import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PageShell } from './PageShell';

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
