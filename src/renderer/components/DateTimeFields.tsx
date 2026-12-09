import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '../i18n';
import { Icon } from './Icon';

const pad = (n: number) => String(n).padStart(2, '0');
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;

/** A day as the form keeps it: YYYY-MM-DD, local time. */
export function dayText(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** YYYY-MM-DD → a real local day, or null (2026-02-31 is not a day). */
export function parseDay(text: string): Date | null {
  const m = DATE.exec(text.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/** The six weeks a month's page shows, Sunday first: 42 days, with the days round the month. */
export function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - first.getDay() + i));
}

/** HH:MM (24 hours) → its parts, or null. */
export function parseTime(text: string): { hour: number; minute: number } | null {
  const m = TIME.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const fullDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// 4 Jan 2026 is a Sunday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(new Date(2026, 0, 4 + i)));

/** The field + its pop-up: opens from the button, closes on Escape, on a click outside, or when focus leaves. */
function Popup({ open, onClose, onEscape, field, children, label }: { open: boolean; onClose: () => void; onEscape?: () => void; field: ReactNode; children: ReactNode; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // The pop-up opens under its field. Where it would leave the window (or the scrolling area it
  // is in) it opens above the field instead, or as near as fits; it never runs off an edge.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const el = pop.current;
      const host = wrap.current;
      if (!el || !host) return;
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      if (!width || !height) return;
      const field = host.getBoundingClientRect();
      let top = 0;
      let left = 0;
      let bottom = window.innerHeight;
      let right = window.innerWidth;
      for (let p = host.parentElement; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue;
        const box = p.getBoundingClientRect();
        top = Math.max(top, box.top);
        left = Math.max(left, box.left);
        bottom = Math.min(bottom, box.bottom);
        right = Math.min(right, box.right);
      }
      const edge = 8;
      // Where the stylesheet puts it, before any move (its opening animation does not count).
      const y = field.top + el.offsetTop;
      const x = field.left + el.offsetLeft;
      let dy = 0;
      if (y + height > bottom - edge) {
        const above = field.top - edge - height;
        dy = (above >= top + edge ? above : Math.max(top + edge, bottom - edge - height)) - y;
      }
      let dx = 0;
      if (x + width > right - edge) dx = right - edge - (x + width);
      if (x + dx < left + edge) dx = left + edge - x;
      el.style.translate = dx || dy ? `${Math.round(dx)}px ${Math.round(dy)}px` : '';
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onClose]);
  return (
    <div
      className="nx-pick"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          // Escape hands focus back to the button that opened it.
          (onEscape ?? onClose)();
        }
      }}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) onClose();
      }}
    >
      {field}
      {open && (
        <div className="nx-pick-pop" role="dialog" aria-label={label} ref={pop}>
          {children}
        </div>
      )}
    </div>
  );
}

interface FieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}

/** A day: type it as YYYY-MM-DD, or pick it from the calendar. */
export function DateField({ id, value, onChange, invalid }: FieldProps) {
  const [open, setOpen] = useState(false);
  const picked = parseDay(value);
  const today = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState(() => ({ year: (picked ?? new Date()).getFullYear(), month: (picked ?? new Date()).getMonth() }));
  const [focusDay, setFocusDay] = useState<string>('');
  const grid = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const show = () => {
    const base = picked ?? new Date();
    setView({ year: base.getFullYear(), month: base.getMonth() });
    setFocusDay(dayText(base));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useLayoutEffect(() => {
    if (open && focusDay) grid.current?.querySelector<HTMLElement>(`[data-day="${focusDay}"]`)?.focus();
  }, [open, focusDay, view]);

  const move = (days: number) => {
    const from = parseDay(focusDay) ?? new Date();
    const next = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
    setView({ year: next.getFullYear(), month: next.getMonth() });
    setFocusDay(dayText(next));
  };
  const turn = (months: number) => {
    const next = new Date(view.year, view.month + months, 1);
    setView({ year: next.getFullYear(), month: next.getMonth() });
    setFocusDay(dayText(next));
  };
  const choose = (day: string) => {
    onChange(day);
    close();
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) {
      e.preventDefault();
      move(step[e.key]);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      turn(e.key === 'PageUp' ? -1 : 1);
    }
  };

  const days = monthGrid(view.year, view.month);
  const todayText = dayText(today);

  return (
    <Popup
      open={open}
      onClose={() => setOpen(false)}
      onEscape={close}
      label={t('pick.calendar')}
      field={
        <div className="nx-pick-field">
          <input id={id} className="nx-input" type="text" inputMode="numeric" autoComplete="off" placeholder={t('pick.datePh')} value={value} maxLength={10} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || (value !== '' && !picked) ? true : undefined} />
          <button type="button" className="nx-pick-btn" ref={button} onClick={() => (open ? setOpen(false) : show())} aria-label={t('pick.openCalendar')} aria-expanded={open} aria-haspopup="dialog">
            <Icon name="calendar" size={15} />
          </button>
        </div>
      }
    >
      <div className="nx-cal-head">
        <span className="nx-cal-month" aria-live="polite">
          {monthFmt.format(new Date(view.year, view.month, 1))}
        </span>
        <button type="button" className="nx-cal-nav" onClick={() => turn(-1)} aria-label={t('pick.prevMonth')}>
          <Icon name="chevLeft" size={14} />
        </button>
        <button type="button" className="nx-cal-nav" onClick={() => turn(1)} aria-label={t('pick.nextMonth')}>
          <Icon name="chevRight" size={14} />
        </button>
      </div>
      <div className="nx-cal-week" aria-hidden="true">
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="nx-cal-grid" ref={grid} onKeyDown={onGridKey}>
        {days.map((d) => {
          const text = dayText(d);
          return (
            <button
              key={text}
              type="button"
              className="nx-cal-day"
              data-day={text}
              data-out={d.getMonth() !== view.month ? 'true' : undefined}
              data-today={text === todayText ? 'true' : undefined}
              aria-pressed={text === value}
              aria-label={fullDayFmt.format(d)}
              tabIndex={text === focusDay ? 0 : -1}
              onClick={() => choose(text)}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <div className="nx-pick-foot">
        <button type="button" className="nx-pick-link" onClick={() => choose('')}>
          {t('pick.clear')}
        </button>
        <button type="button" className="nx-pick-link" onClick={() => choose(todayText)}>
          {t('todos.today')}
        </button>
      </div>
    </Popup>
  );
}

/**
 * Puts a time column at `top` at once. The column scrolls smoothly in the stylesheet (for the
 * wheel and the arrow keys); a smooth jump when the picker opens could be cut short (a late hour
 * such as 22 then stopped well short of the middle, under the minute's line), so this one is instant.
 */
export function centreIn(col: HTMLElement, top: number): void {
  if (typeof col.scrollTo === 'function') col.scrollTo({ top, behavior: 'instant' });
  else col.scrollTop = top;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);

/** A time of day: type it as HH:MM (24 hours), or pick the hour and the minute. */
export function TimeField({ id, value, onChange, invalid }: FieldProps) {
  const [open, setOpen] = useState(false);
  const parts = parseTime(value);
  const pop = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    // Bring the chosen hour and minute (or the present hour, when none is chosen) into view.
    const cols = pop.current.querySelectorAll<HTMLElement>('.nx-time-col');
    const hourAt = parts?.hour ?? new Date().getHours();
    const minuteAt = parts ? Math.round(parts.minute / 5) % 12 : 0;
    const hourEl = cols[0]?.children[hourAt] as HTMLElement | undefined;
    const minuteEl = cols[1]?.children[minuteAt] as HTMLElement | undefined;
    for (const [col, el] of [[cols[0], hourEl], [cols[1], minuteEl]] as const) {
      // The column is the items' offset parent where it is positioned (it is, in the app's stylesheet).
      if (col && el) centreIn(col, el.offsetTop - (el.offsetParent === col ? 0 : col.offsetTop) - col.clientHeight / 2 + el.offsetHeight / 2);
    }
  }, [open, value]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus moves into the list only when it opens: typing in the box must not be interrupted.
  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    const col = pop.current.querySelector<HTMLElement>('.nx-time-col');
    (col?.children[parts?.hour ?? new Date().getHours()] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (hour: number, minute: number) => onChange(`${pad(hour)}:${pad(minute)}`);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onColKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[Math.min(items.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };

  return (
    <Popup
      open={open}
      onClose={() => setOpen(false)}
      onEscape={close}
      label={t('pick.clock')}
      field={
        <div className="nx-pick-field">
          <input id={id} className="nx-input" type="text" inputMode="numeric" autoComplete="off" placeholder={t('pick.timePh')} value={value} maxLength={5} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || (value !== '' && !parts) ? true : undefined} />
          <button type="button" className="nx-pick-btn" ref={button} onClick={() => setOpen(!open)} aria-label={t('pick.openClock')} aria-expanded={open} aria-haspopup="dialog">
            <Icon name="clock" size={15} />
          </button>
        </div>
      }
    >
      <div className="nx-time" ref={pop}>
        <div className="nx-time-col" role="group" aria-label={t('pick.hour')} onKeyDown={onColKey}>
          {HOURS.map((h) => (
            <button key={h} type="button" className="nx-time-item" aria-pressed={parts?.hour === h} onClick={() => set(h, parts?.minute ?? 0)}>
              {pad(h)}
            </button>
          ))}
        </div>
        <span className="nx-time-sep" aria-hidden="true">
          :
        </span>
        <div className="nx-time-col" role="group" aria-label={t('pick.minute')} onKeyDown={onColKey}>
          {MINUTES.map((m) => (
            <button key={m} type="button" className="nx-time-item" aria-pressed={parts?.minute === m} onClick={() => set(parts?.hour ?? new Date().getHours(), m)}>
              {pad(m)}
            </button>
          ))}
        </div>
      </div>
      <div className="nx-pick-foot">
        <button
          type="button"
          className="nx-pick-link"
          onClick={() => {
            onChange('');
            close();
          }}
        >
          {t('pick.clear')}
        </button>
        <button type="button" className="nx-pick-link" onClick={close}>
          {t('pick.done')}
        </button>
      </div>
    </Popup>
  );
}
