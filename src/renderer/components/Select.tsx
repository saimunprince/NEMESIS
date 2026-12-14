import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { registerList } from '../services/listControl';
import { Icon } from './Icon';
import '../styles/select.css';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  id?: string;
  /** The chosen value. When no option has it, the first option is shown (as a native list does). */
  value: string;
  /** Called with the new value, only when it differs from the one shown. */
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  disabled?: boolean;
  /** Extra classes for the button (layout: width, flex). */
  className?: string;
  title?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

const EDGE = 8; // kept free at the window's edges
const GAP = 6; // between the button and its list
const TYPE_PAUSE_MS = 600; // letters typed closer together than this make one word

/** The next option that can be chosen from `from`, going `step` (+1 / -1); `from` itself when none. */
function nextEnabled(options: readonly SelectOption[], from: number, step: 1 | -1): number {
  for (let i = from + step; i >= 0 && i < options.length; i += step) if (!options[i].disabled) return i;
  return from;
}

const firstEnabled = (options: readonly SelectOption[]) => options.findIndex((o) => !o.disabled);
const lastEnabled = (options: readonly SelectOption[]) => {
  for (let i = options.length - 1; i >= 0; i -= 1) if (!options[i].disabled) return i;
  return -1;
};

/**
 * The app's own drop-down: a button that shows the chosen label, and a list that opens under it
 * (or above, where there is no room below). Works like a native one: a label's `htmlFor` reaches
 * it, arrows / Home / End / typing move, Enter or Space choose, Escape and Tab close.
 */
export function Select({ id, value, onChange, options, disabled, className, title, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy }: SelectProps) {
  const auto = useId();
  const listId = `${id ?? auto}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const spaceDown = useRef(false);

  const found = options.findIndex((o) => o.value === value);
  const shownAt = found >= 0 ? found : options.length ? 0 : -1;
  const shown = shownAt >= 0 ? options[shownAt] : undefined;
  // The button is as wide as its longest label, so it does not change size with the choice.
  const widest = options.reduce((long, o) => (o.label.length > long.length ? o.label : long), '');

  const show = (at?: number) => {
    if (disabled || !options.length) return;
    const start = at ?? (shown && !shown.disabled ? shownAt : firstEnabled(options));
    setActive(start);
    setOpen(true);
  };

  const close = () => {
    typed.current = { text: '', at: 0 };
    setOpen(false);
  };

  const commit = (at: number, refocus = true) => {
    const option = options[at];
    if (!option || option.disabled) return false;
    close();
    if (refocus) trigger.current?.focus();
    if (option.value !== shown?.value) onChange(option.value);
    return true;
  };

  // The latest state for the handle below, which is registered once.
  const live = useRef({ options, shown, commit });
  live.current = { options, shown, commit };
  useEffect(() => {
    const el = trigger.current;
    if (!el) return undefined;
    return registerList(el, {
      value: () => live.current.shown?.value ?? '',
      choices: () => live.current.options,
      choose: (v) => {
        const at = live.current.options.findIndex((o) => o.value === v);
        return at >= 0 && live.current.commit(at, false);
      },
    });
  }, []);

  // The list is fixed to the window (a scrolling parent cannot cut it) at the button's place.
  const place = useCallback(() => {
    const btn = trigger.current;
    const box = pop.current;
    const ul = list.current;
    if (!btn || !box || !ul) return;
    const at = btn.getBoundingClientRect();
    box.style.minWidth = `${Math.round(at.width)}px`;
    ul.style.maxHeight = '';
    const below = window.innerHeight - at.bottom - GAP - EDGE;
    const above = at.top - GAP - EDGE;
    const up = box.offsetHeight > below && above > below;
    const room = Math.floor(up ? above : below);
    if (box.offsetHeight > room) ul.style.maxHeight = `${Math.max(64, room)}px`;
    const left = Math.round(Math.max(EDGE, Math.min(at.left, window.innerWidth - EDGE - box.offsetWidth)));
    const top = Math.round(up ? at.top - GAP - box.offsetHeight : at.bottom + GAP);
    box.dataset.side = up ? 'top' : 'bottom';
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    // A moved or filtered parent becomes the frame of a fixed box: measure, and take the drift out.
    const real = box.getBoundingClientRect();
    if (Math.abs(real.left - left) > 0.5) box.style.left = `${Math.round(2 * left - real.left)}px`;
    if (Math.abs(real.top - top) > 0.5) box.style.top = `${Math.round(2 * top - real.top)}px`;
  }, []);

  useLayoutEffect(() => {
    if (!open) return undefined;
    place();
    // The chosen option starts in the middle of a long list.
    const ul = list.current;
    const row = ul?.children[active] as HTMLElement | undefined;
    if (ul && row) ul.scrollTop = row.offsetTop - (ul.clientHeight - row.offsetHeight) / 2;
    const onScroll = (e: Event) => {
      if (e.target !== list.current) place();
    };
    window.addEventListener('resize', place);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open, place]); // eslint-disable-line react-hooks/exhaustive-deps

  // The option the keys are on stays in view.
  useLayoutEffect(() => {
    const ul = list.current;
    const row = open ? (ul?.children[active] as HTMLElement | undefined) : undefined;
    if (!ul || !row) return;
    if (row.offsetTop < ul.scrollTop) ul.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = row.offsetTop + row.offsetHeight - ul.clientHeight;
  }, [open, active]);

  // A press anywhere else closes it. A press on its own label is left to the label (it toggles).
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      const at = e.target as Node;
      const btn = trigger.current;
      if (btn?.contains(at) || pop.current?.contains(at)) return;
      if (btn && [...(btn.labels ?? [])].some((l) => l.contains(at))) {
        // The focus stays on the button, so the label's click finds the list open and closes it.
        e.preventDefault();
        return;
      }
      close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Typing: the next option that starts with the letters; the same letter again steps through them.
  const search = (key: string) => {
    const now = Date.now();
    const again = now - typed.current.at < TYPE_PAUSE_MS;
    const text = (again ? typed.current.text : '') + key.toLocaleLowerCase();
    typed.current = { text, at: now };
    const same = [...text].every((c) => c === text[0]);
    const want = same ? text[0] : text;
    const from = open ? active : shownAt;
    // One letter (or one repeated) looks past the present option; a longer word may stay on it.
    const start = same ? from + 1 : Math.max(0, from);
    for (let n = 0; n < options.length; n += 1) {
      const i = (start + n + options.length) % options.length;
      if (!options[i].disabled && options[i].label.toLocaleLowerCase().startsWith(want)) return i;
    }
    return -1;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const letter = e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!open) {
      // Enter and Space press the button itself (its click opens the list).
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        show();
      } else if (letter) {
        const hit = search(e.key);
        if (hit >= 0) show(hit);
      }
      return;
    }
    if (e.key === 'Tab') {
      close();
      return;
    }
    let handled = true;
    if (e.key === 'Escape') {
      close();
      trigger.current?.focus();
    } else if (e.key === 'ArrowDown') setActive((i) => (i < 0 ? firstEnabled(options) : nextEnabled(options, i, 1)));
    else if (e.key === 'ArrowUp') setActive((i) => (i < 0 ? lastEnabled(options) : nextEnabled(options, i, -1)));
    else if (e.key === 'Home' || e.key === 'PageUp') setActive(firstEnabled(options));
    else if (e.key === 'End' || e.key === 'PageDown') setActive(lastEnabled(options));
    else if (e.key === 'Enter' || e.key === ' ') {
      spaceDown.current = e.key === ' ';
      // A real click on the option: one path for mouse and keys (and one sound for the choice).
      const row = list.current?.children[active] as HTMLElement | undefined;
      if (row) row.click();
      else close();
    } else if (letter) {
      const hit = search(e.key);
      if (hit >= 0) setActive(hit);
    } else handled = false;
    if (handled) {
      // The page behind also listens for keys (Escape closes Settings): this one was for the list.
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <>
      <button
        type="button"
        id={id}
        ref={trigger}
        className={className ? `nx-input nx-select ${className}` : 'nx-input nx-select'}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        title={title}
        disabled={disabled}
        value={shown?.value ?? ''}
        onClick={() => {
          if (open) close();
          else show();
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          // Space chose an option on its way down: letting it up must not press the button again.
          if (e.key === ' ' && spaceDown.current) e.preventDefault();
          spaceDown.current = false;
        }}
        onBlur={(e) => {
          if (open && !pop.current?.contains(e.relatedTarget as Node | null)) close();
        }}
      >
        <span className="nx-select-label" data-widest={widest}>
          {shown?.label ?? ''}
        </span>
        <Icon name="chevRight" size={14} className="nx-select-chev" />
      </button>
      {open && (
        // A press in the list keeps the focus on the button; a click in it never reaches a label around it.
        <div className="nx-select-pop" ref={pop} onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.preventDefault()}>
          <ul className="nx-select-list" id={listId} ref={list} role="listbox" aria-label={ariaLabel} aria-labelledby={labelledBy} tabIndex={-1}>
            {options.map((o, i) => (
              <li
                key={`${i}:${o.value}`}
                id={`${listId}-${i}`}
                className="nx-select-option"
                role="option"
                aria-selected={i === shownAt}
                aria-disabled={o.disabled ? true : undefined}
                data-value={o.value}
                data-active={i === active ? 'true' : undefined}
                onMouseMove={() => {
                  if (!o.disabled && i !== active) setActive(i);
                }}
                onClick={() => commit(i)}
              >
                <span className="nx-select-option-label">{o.label}</span>
                {i === shownAt && <Icon name="check" size={14} className="nx-select-check" />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
