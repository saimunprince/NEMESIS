import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import type { PresenceState } from './protocol';

/**
 * Jarvis on the desktop, from the top bar: the small floating Jarvis while the window is
 * minimised, the living wallpaper (where this PC can do it), and a button that goes to the
 * desktop now. Every switch shows what the main process answered, not what was asked for.
 */
export function DesktopMenu({ ipc }: { ipc: IpcClient }) {
  const [open, setOpen] = useState(false);
  // null until the main process has answered; 'none' when it cannot.
  const [state, setState] = useState<PresenceState | 'none' | null>(null);
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  const take = (r: unknown) => setState(r && typeof r === 'object' && 'prefs' in r ? (r as PresenceState) : 'none');

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    void ipc.invoke('presence:get-state').then((r) => live && take(r), () => live && setState('none'));
    const off = ipc.on('presence:state', (s) => setState(s));
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      live = false;
      off();
      document.removeEventListener('mousedown', onDown);
    };
  }, [ipc, open]);

  const set = async (patch: { enabled?: boolean; wallpaper?: boolean }) => {
    setBusy(true);
    try {
      take(await ipc.invoke('presence:set-prefs', patch));
    } catch {
      setState('none');
    }
    setBusy(false);
  };

  const go = async () => {
    setBusy(true);
    try {
      take(await ipc.invoke('presence:go-desktop'));
      setOpen(false);
    } catch {
      setState('none');
    }
    setBusy(false);
  };

  const ready = state !== null && state !== 'none' ? state : null;
  const wallOk = Boolean(ready?.supported.wallpaper);

  return (
    <div
      className="nx-desk"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          // Back to the button that opened it (the focus may have been on a switch inside).
          wrap.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      }}
    >
      <button type="button" className="nx-icon-btn" aria-label={t('desk.button')} title={t('desk.button')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="desktop" />
      </button>
      {open && (
        <div className="nx-desk-pop" role="dialog" aria-label={t('desk.button')}>
          <h2 className="nx-desk-title">{t('desk.button')}</h2>
          <p className="nx-set-hint">{t('desk.intro')}</p>
          {state === null && <p className="nx-set-hint">{t('desk.asking')}</p>}
          {state === 'none' && <p className="nx-desk-none">{t('desk.none')}</p>}
          {ready && (
            <>
              <label className="nx-desk-row">
                <span>
                  <strong>{t('desk.live')}</strong>
                  <small>{t('iface.floatingHint')}</small>
                </span>
                <span className="nx-switch">
                  <input type="checkbox" checked={ready.prefs.enabled} disabled={busy} onChange={(e) => void set({ enabled: e.target.checked })} />
                  <span className="nx-switch-track" aria-hidden="true" />
                </span>
              </label>
              <label className="nx-desk-row" data-off={wallOk ? undefined : 'true'}>
                <span>
                  <strong>{t('desk.wall')}</strong>
                  <small>{wallOk ? t('desk.wallHint') : t('desk.wallNo')}</small>
                  {wallOk && ready.wallpaper.error && <small className="nx-desk-err">{ready.wallpaper.error}</small>}
                </span>
                <span className="nx-switch">
                  <input type="checkbox" checked={wallOk && ready.prefs.wallpaper} disabled={busy || !wallOk} onChange={(e) => void set({ wallpaper: e.target.checked })} />
                  <span className="nx-switch-track" aria-hidden="true" />
                </span>
              </label>
              <div className="nx-desk-foot">
                <small>{t('desk.goHint')}</small>
                <button type="button" className="nx-btn nx-btn-primary" disabled={busy} onClick={() => void go()}>
                  {t('desk.go')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
