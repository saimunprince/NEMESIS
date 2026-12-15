import { useEffect, useRef } from 'react';

/**
 * Tab and Shift+Tab stay inside a full-height page (Settings, Memory, Skills, ...), so a keyboard
 * or switch user never lands on the app hidden behind it.
 *
 * Only the ends are handled; in between the browser moves the focus as usual. The ends are the
 * controls the browser itself would stop on: not a disabled one, not one taken out of the order
 * (tabindex -1), not one inside a closed <details> (its summary still counts), and one radio per group.
 */
const CONTROLS = 'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex="0"]';

function skipped(el: HTMLElement, box: HTMLElement): boolean {
  if (el.getAttribute('tabindex') === '-1') return true;
  for (let up: HTMLElement | null = el; up && up !== box; up = up.parentElement) {
    if (up.hidden || up.hasAttribute('inert')) return true;
    // A closed <details> shows only its own summary.
    const fold = up.parentElement;
    if (fold && fold.tagName === 'DETAILS' && !(fold as HTMLDetailsElement).open && up.tagName !== 'SUMMARY') return true;
  }
  return false;
}

/** The places Tab stops inside `box`, in order. */
export function tabStops(box: HTMLElement): HTMLElement[] {
  const all = [...box.querySelectorAll<HTMLElement>(CONTROLS)].filter((el) => !skipped(el, box));
  const active = document.activeElement;
  // A group of radios is one stop: the focused one, else the chosen one, else its first.
  return all.filter((el) => {
    const radio = el as HTMLInputElement;
    if (radio.tagName !== 'INPUT' || radio.type !== 'radio' || !radio.name) return true;
    const group = all.filter((o) => (o as HTMLInputElement).type === 'radio' && (o as HTMLInputElement).name === radio.name) as HTMLInputElement[];
    if (group.includes(active as HTMLInputElement)) return radio === active;
    const chosen = group.find((r) => r.checked);
    return chosen ? chosen === radio : group[0] === radio;
  });
}

/**
 * An in-place "Are you sure?" (Delete → Yes / Cancel): the button pressed goes away, and without
 * this the focus would fall out of the page (Escape and Tab then reach nothing). The focus goes to
 * Yes when the question opens, and back to the asking button when it is cancelled.
 */
export function useAskFocus(asking: boolean) {
  const ask = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    if (asking) yes.current?.focus();
    else if (wasAsking.current && (!active || active === document.body)) ask.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  return { ask, yes };
}

/**
 * The control that held the focus goes away (Save or Delete closes the editor, a step changes, a
 * button gets disabled while it works): the browser drops the focus to the page behind, where
 * Escape and Tab no longer reach this page. The focus goes to the page itself instead, so a
 * screen reader says where it is and the next Tab starts inside it.
 */
export function useFocusRescue(box: React.RefObject<HTMLElement>, on = true) {
  useEffect(() => {
    const el = box.current;
    if (!on || !el || typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(() => {
      const active = document.activeElement;
      if ((active && active !== document.body) || !el.isConnected || el.closest('[hidden]')) return;
      el.focus();
    });
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden'] });
    return () => watch.disconnect();
  }, [box, on]);
}

/** Escape inside the question cancels it, instead of closing the whole page. */
export function cancelOnEscape(cancel: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    cancel();
  };
}

/** A question from Jarvis (the approval cards) is drawn over every page and window. */
export const APPROVAL_STOPS = '.nx-approve-stack button:not(:disabled)';

/**
 * Call from the page's onKeyDown: wraps Tab at the last stop and Shift+Tab at the first. A
 * question from Jarvis that is open stays in the ring, after the page's last stop.
 */
export function keepTabInside(e: React.KeyboardEvent, box: HTMLElement | null): void {
  if (e.key !== 'Tab' || !box) return;
  // A small window drawn from inside this page (a portal, e.g. Billing in Settings) keeps its own
  // keyboard: React hands its keys up to this page too, and they are not this page's.
  if (!(e.target instanceof Node) || !box.contains(e.target)) return;
  const items = tabStops(box);
  const asks = [...document.querySelectorAll<HTMLElement>(APPROVAL_STOPS)].filter((el) => !box.contains(el));
  const ring = [...items, ...asks];
  if (!ring.length) {
    e.preventDefault();
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const here = active ? ring.indexOf(active) : -1;
  // The page itself holds the focus after a press on an empty part of it: Shift+Tab from there
  // would leave the page, so it goes to the last stop instead.
  const outside = here < 0 && (!active || active === box || !box.contains(active));
  let to = -1;
  if (e.shiftKey) {
    if (here === 0 || outside) to = ring.length - 1;
  } else if (here === ring.length - 1 || (outside && active !== box)) to = 0;
  else if (asks.length && here === items.length - 1) to = items.length;
  if (to < 0) return;
  e.preventDefault();
  ring[to].focus();
}

/**
 * Tab from an approval card: the page or window open under it (the last one marked modal) keeps
 * the keyboard, so Tab after the last card goes to that page's first stop and Shift+Tab before the
 * first card to its last stop, instead of to the app hidden behind it.
 */
export function tabFromApprovals(e: React.KeyboardEvent, stack: HTMLElement | null): void {
  if (e.key !== 'Tab' || e.defaultPrevented || !stack) return;
  const modals = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter((el) => !stack.contains(el) && !el.closest('[hidden]'));
  const page = modals[modals.length - 1];
  if (!page) return;
  const buttons = [...stack.querySelectorAll<HTMLElement>('button:not(:disabled)')];
  const here = buttons.indexOf(document.activeElement as HTMLElement);
  const atEnd = e.shiftKey ? here === 0 : here === buttons.length - 1;
  if (!atEnd) return;
  const stops = tabStops(page);
  if (!stops.length) return;
  e.preventDefault();
  stops[e.shiftKey ? stops.length - 1 : 0].focus();
}
