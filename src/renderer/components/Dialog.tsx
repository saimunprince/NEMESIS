import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';
import { Icon } from './Icon';
import '../styles/dialog.css';

const STOPS = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]';

/**
 * A small window over the app (feedback, billing): a dimmed page behind it, the keyboard kept
 * inside it, Escape and the backdrop close it, and the focus goes back to whatever opened it.
 * `locked` (a request is on its way) holds it open.
 */
export function Dialog({ titleId, title, kicker, className, locked = false, onClose, children }: { titleId: string; title: string; kicker?: string; className?: string; locked?: boolean; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    box.current?.focus();
    return () => {
      const back = opener.current as HTMLElement | null;
      if (back && back.isConnected) back.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (!locked) onClose();
      return;
    }
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(STOPS)];
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const here = document.activeElement;
    if (e.shiftKey && (here === first || here === box.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && here === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="nx-dlg-layer" onKeyDown={onKeyDown}>
      <div className="nx-dlg-dim" data-dlg="backdrop" aria-hidden="true" onClick={() => !locked && onClose()} />
      <div className={`nx-dlg${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={box}>
        <header className="nx-dlg-head">
          <div>
            {kicker && <p className="nx-micro nx-dlg-kicker">{kicker}</p>}
            <h2 id={titleId} className="nx-dlg-title">
              {title}
            </h2>
          </div>
          <button type="button" className="nx-icon-btn" aria-label={t('common.close')} title={t('common.close')} disabled={locked} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.querySelector('.nx-app') ?? document.body,
  );
}
