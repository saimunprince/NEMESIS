import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import '../styles/viewswitch.css';

export interface ViewChoice<T extends string> {
  value: T;
  label: ReactNode;
  /** Words for screen readers and the tooltip when the label is not plain text. */
  title?: string;
}

/**
 * The one switch between views of a page (Memory's shelves and filters, To-dos' lists, Status'
 * sections, Character's voices): a row of tabs drawn as segments. Arrow keys, Home and End move
 * between them and choose at once; only the chosen one is a Tab stop. `label` names the group
 * (shown above it when `showLabel`); `controls` is the id of the panel the tabs change, if any.
 */
export function ViewSwitch<T extends string>({
  label,
  value,
  choices,
  onChange,
  showLabel = false,
  controls,
  idBase,
  className,
}: {
  label: string;
  value: T;
  choices: readonly ViewChoice<T>[];
  onChange: (v: T) => void;
  showLabel?: boolean;
  controls?: string;
  /** Tab ids become `${idBase}-${value}` (for aria-labelledby on a panel). */
  idBase?: string;
  className?: string;
}) {
  const auto = useId();
  const base = idBase ?? `nx-vs${auto.replace(/:/g, '')}`;
  const labelId = `${base}-label`;
  const row = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = choices.findIndex((c) => c.value === value);
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % choices.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + choices.length) % choices.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = choices.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(choices[next].value);
    row.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className={`nx-vs-wrap${className ? ` ${className}` : ''}`}>
      {showLabel && (
        <span className="nx-set-label nx-vs-label" id={labelId}>
          {label}
        </span>
      )}
      <div className="nx-vs" role="tablist" ref={row} aria-label={showLabel ? undefined : label} aria-labelledby={showLabel ? labelId : undefined}>
        {choices.map((c) => {
          const on = c.value === value;
          return (
            <button
              key={c.value}
              id={`${base}-${c.value}`}
              type="button"
              role="tab"
              className="nx-vs-tab"
              aria-selected={on}
              aria-controls={controls}
              aria-label={c.title}
              title={c.title}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(c.value)}
              onKeyDown={onKeyDown}
            >
              {c.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
