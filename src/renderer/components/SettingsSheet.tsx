import { useEffect, useRef } from 'react';
import { t } from '../i18n';
import { Icon } from './Icon';

interface Props {
  open: boolean;
  onClose: () => void;
  onClassic: () => void;
  switching: boolean;
  switchError: string | null;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
}

/**
 * Settings, for now: the way back to the classic interface (where every real setting lives), the
 * app-drawn status panel, and the one preference this interface has of its own.
 * A modal sheet: focus moves in, Tab stays inside, Escape closes, focus returns to the opener.
 */
export function SettingsSheet({ open, onClose, onClassic, switching, switchError, speakReplies, onSpeakReplies }: Props) {
  const sheet = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    sheet.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      const back = opener.current as HTMLElement | null;
      if (back && back.isConnected) back.focus();
    };
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !sheet.current) return;
    const items = [...sheet.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const openStatus = () => {
    // The status panel is drawn by electron/preload.js and opens on this document event.
    document.dispatchEvent(new CustomEvent('jv:open-status'));
    onClose();
  };

  return (
    <div className="nx-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={sheet} className="nx-sheet" role="dialog" aria-modal="true" aria-labelledby="nx-settings-title" onKeyDown={onKeyDown}>
        <div className="nx-sheet-head">
          <h2 id="nx-settings-title" className="nx-sheet-title">{t('settings.title')}</h2>
          <button type="button" className="nx-icon-btn" onClick={onClose} aria-label={t('settings.close')} data-autofocus>
            <Icon name="close" />
          </button>
        </div>

        <section className="nx-card" aria-labelledby="nx-set-interface">
          <h3 id="nx-set-interface" className="nx-micro nx-card-title">{t('settings.interface')}</h3>
          <p className="nx-card-body">{t('settings.interfaceBody')}</p>
          <button type="button" className="nx-btn nx-btn-primary nx-btn-wide" onClick={onClassic} disabled={switching}>
            <Icon name="back" size={16} />
            {switching ? t('settings.switching') : t('settings.backClassic')}
          </button>
          {switchError && <p className="nx-card-error" role="alert">{t('settings.switchFailed', { reason: switchError })}</p>}
        </section>

        <section className="nx-card" aria-labelledby="nx-set-conversation">
          <h3 id="nx-set-conversation" className="nx-micro nx-card-title">{t('settings.conversation')}</h3>
          <label className="nx-switch">
            <input type="checkbox" checked={speakReplies} onChange={(e) => onSpeakReplies(e.target.checked)} />
            <span className="nx-switch-track" aria-hidden="true" />
            <span>{t('settings.speak')}</span>
          </label>
          <p className="nx-card-body nx-dim">{t('settings.speakHint')}</p>
        </section>

        <section className="nx-card" aria-labelledby="nx-set-more">
          <h3 id="nx-set-more" className="nx-micro nx-card-title">{t('settings.more')}</h3>
          <p className="nx-card-body">{t('settings.moreBody')}</p>
          <button type="button" className="nx-btn nx-btn-wide" onClick={onClassic} disabled={switching}>
            {t('settings.openClassic')}
          </button>
        </section>

        <section className="nx-card" aria-labelledby="nx-set-status">
          <h3 id="nx-set-status" className="nx-micro nx-card-title">{t('settings.status')}</h3>
          <p className="nx-card-body">{t('settings.statusBody')}</p>
          <button type="button" className="nx-btn nx-btn-wide" onClick={openStatus}>
            <Icon name="pulse" size={16} />
            {t('settings.openStatus')}
          </button>
        </section>
      </div>
    </div>
  );
}
