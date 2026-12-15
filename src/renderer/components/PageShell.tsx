import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { t } from '../i18n';
import { cancelOnEscape, keepTabInside, useAskFocus, useFocusRescue } from './focusTrap';
import '../styles/polish-design-pages1.css';

/**
 * A full-height page over the app (Memory, Skills, Character), the same frame as Settings:
 * a head with the title and Close, the page below. Escape closes it, Tab stays inside it,
 * and focus goes back to whatever opened it.
 */
export function PageShell({ id, title, titleHint, icon, actions, onClose, children }: { id: string; title: string; /** Tooltip for a title that may be cut (a chat's name). */ titleHint?: string; icon: IconName; actions?: ReactNode; onClose: () => void; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  useFocusRescue(page);

  useEffect(() => {
    const opener = document.activeElement;
    // Focus goes into the page (its marked control, else the page itself), so Escape and Tab reach it.
    (page.current?.querySelector<HTMLElement>('[data-autofocus]') ?? page.current)?.focus();
    return () => {
      const back = opener as HTMLElement | null;
      if (back && back.isConnected) back.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    keepTabInside(e, page.current);
  };

  return (
    <div className="nx-settings nx-page" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} ref={page} onKeyDown={onKeyDown} data-page={id} tabIndex={-1}>
      <div className="nx-settings-head">
        <h2 id={`${id}-title`} className="nx-settings-title" title={titleHint}>
          <Icon name={icon} size={18} />
          {title}
        </h2>
        <div className="nx-page-actions">
          {actions}
          <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose} data-autofocus>
            <Icon name="close" size={16} />
            {t('common.close')}
          </button>
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * A destructive button that asks first, in place: the first press shows "Are you sure?" with
 * Yes and No. No native dialog, so keyboard and screen readers follow it like any other control.
 */
export function ConfirmButton({ label, question, yes, onConfirm, disabled, small = true }: { label: ReactNode; question: string; yes: string; onConfirm: () => void; disabled?: boolean; small?: boolean }) {
  const [asking, setAsking] = useState(false);
  const focus = useAskFocus(asking);
  const size = small ? ' nx-btn-small' : '';
  if (!asking)
    return (
      <button type="button" ref={focus.ask} className={`nx-btn nx-btn-danger${size}`} onClick={() => setAsking(true)} disabled={disabled}>
        {label}
      </button>
    );
  return (
    <span className="nx-confirm" role="group" aria-label={question} onKeyDown={cancelOnEscape(() => setAsking(false))}>
      <span className="nx-confirm-q">{question}</span>
      <button
        type="button"
        ref={focus.yes}
        className={`nx-btn nx-btn-danger-solid${size}`}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {yes}
      </button>
      <button type="button" className={`nx-btn nx-btn-ghost${size}`} onClick={() => setAsking(false)}>
        {t('common.cancel')}
      </button>
    </span>
  );
}
