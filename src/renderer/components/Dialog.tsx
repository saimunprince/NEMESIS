import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';
import { Icon } from './Icon';
import { useFocusRescue } from './focusTrap';
import '../styles/dialog.css';
import { useBrowserOverlay } from '../services/browser/overlay';

const STOPS = 'button:not(:disabled), input:not(:disabled):not([tabindex="-1"]), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';

/**
 * A small window over the app (feedback, billing): a dimmed page behind it, the keyboard kept
 * inside it, Escape and the backdrop close it, and the focus goes back to whatever opened it.
 * `locked` (a request is on its way) holds it open.
 */
export function Dialog({ titleId, title, kicker, className, locked = false, onClose, children }: { titleId: string; title: string; kicker?: string; className?: string; locked?: boolean; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  useBrowserOverlay(true, 'dialog');
  useFocusRescue(box);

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
    // A question from Jarvis that arrives while this is open (drawn above it) stays reachable by keyboard.
    const inside = [...box.current.querySelectorAll<HTMLElement>(STOPS)];
    // A group of radios is one stop, as in any form: the chosen one, else its first.
    const radioStop = (el: HTMLElement): boolean => {
      const radio = el as HTMLInputElement;
      if (radio.tagName !== 'INPUT' || radio.type !== 'radio' || radio === document.activeElement) return true;
      const group = inside.filter((other) => (other as HTMLInputElement).type === 'radio' && (other as HTMLInputElement).name === radio.name) as HTMLInputElement[];
      if (group.includes(document.activeElement as HTMLInputElement)) return false;
      const chosen = group.find((r) => r.checked);
      return chosen ? chosen === radio : group[0] === radio;
    };
    const items = [...inside.filter(radioStop), ...document.querySelectorAll<HTMLElement>('.nx-approve-stack button:not(:disabled)')];
    e.preventDefault();
    if (!items.length) return;
    const here = items.indexOf(document.activeElement as HTMLElement);
    const next = here < 0 ? (e.shiftKey ? items.length - 1 : 0) : (here + (e.shiftKey ? -1 : 1) + items.length) % items.length;
    items[next].focus();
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
