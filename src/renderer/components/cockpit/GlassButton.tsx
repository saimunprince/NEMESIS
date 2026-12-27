import type { ReactNode } from 'react';
import { Glass } from './Glass';

interface Props {
  children: ReactNode;
  onClick?: () => void;
  /** Really on: lit. */
  on?: boolean;
  /** A coloured underline: green only for what confirms, amber only for what needs care. */
  tone?: 'good' | 'amber';
  disabled?: boolean;
  label?: string;
}

/** The one cockpit button (plan row U29): a small sheet of glass, lit when on, sinking when pressed. */
export function GlassButton({ children, onClick, on = false, tone, disabled = false, label }: Props) {
  return (
    <button type="button" className="ck-button" data-tone={tone} aria-pressed={on || undefined} aria-label={label} disabled={disabled} onClick={onClick}>
      <Glass chamfer={8} focus={on}>
        <span className="ck-button-text">{children}</span>
      </Glass>
    </button>
  );
}
