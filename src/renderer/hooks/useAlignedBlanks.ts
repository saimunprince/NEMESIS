import { useEffect } from 'react';

/**
 * Empty columns side by side show their empty marks on one line. A page's columns each centre
 * their own "nothing here" mark in what is left of that column, so a list under a search box and
 * a filter put its mark 100-250px lower than the detail column beside it. This moves the higher
 * marks down to the lowest one (by margin, nothing else changes) and follows resizes and changes.
 * Marks in one column (overlapping across) are left alone.
 */
export function useAlignedBlanks(pageId: string) {
  useEffect(() => {
    const page = document.querySelector<HTMLElement>(`[data-page="${pageId}"]`);
    if (!page || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    let frame = 0;
    const align = () => {
      frame = 0;
      const blanks = [...page.querySelectorAll<HTMLElement>('.nx-blank')];
      for (const b of blanks) b.style.removeProperty('margin-top');
      const shown = blanks.filter((b) => b.getClientRects().length > 0);
      if (shown.length < 2) return;
      const boxes = shown.map((b) => b.getBoundingClientRect());
      for (let i = 0; i < boxes.length; i++)
        for (let k = i + 1; k < boxes.length; k++) if (boxes[i].left < boxes[k].right && boxes[k].left < boxes[i].right) return;
      const centres = shown.map((b) => {
        const r = (b.querySelector('.nx-blank-mark') ?? b).getBoundingClientRect();
        return r.top + r.height / 2;
      });
      const target = Math.max(...centres);
      shown.forEach((b, i) => {
        const d = Math.round(target - centres[i]);
        if (d > 1) b.style.marginTop = `${d}px`;
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(align);
    };
    const resized = new ResizeObserver(schedule);
    resized.observe(page);
    const changed = new MutationObserver(schedule);
    changed.observe(page, { childList: true, subtree: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
    };
  }, [pageId]);
}
