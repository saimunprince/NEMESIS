import { useEffect, useId, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import { Select } from '../../components/Select';
import type { PresencePlacement, PresenceState } from './protocol';
import { useLent, type Lent } from '../cockpit/useLent';
import { useBrowserOverlay } from '../../services/browser/overlay';

type Patch = { enabled?: boolean; wallpaper?: boolean; placement?: PresencePlacement; hideFromCapture?: boolean; showReplies?: boolean; keepReplies?: boolean };
const PLACE_LABELS: Record<PresencePlacement, 'desk.placeTop' | 'desk.placeCorner' | 'desk.placeMouse'> = { top: 'desk.placeTop', corner: 'desk.placeCorner', mouse: 'desk.placeMouse' };
const isPlacement = (v: string): v is PresencePlacement => v === 'top' || v === 'corner' || v === 'mouse';

const NO_WALL: Record<string, MessageKey> = { 'not-gnome': 'desk.wallNoGnome', 'no-tool': 'desk.wallNoTool', 'no-session': 'desk.wallNoSession' };

/** Why the wallpaper cannot be had here (unsupported): the main process's reason, or the plain line. */
export function wallUnsupportedText(reason: string | undefined): string {
  return t((reason && NO_WALL[reason]) || 'desk.wallNo');
}

/**
 * GNOME: the status of the shell extension behind the wallpaper, while the switch is on; null
 * where there is nothing to add (Windows, or switched off).
 */
export function wallStatusText(state: PresenceState): string | null {
  const w = state.wallpaper;
  if (w.host === undefined || w.host === null) return null;
  if (w.host === 'error') return t('desk.wallExtError');
  if (!state.prefs.wallpaper) return null;
  if (w.status === 'starting') return t('desk.wallStarting');
  if (w.host === 'needs-logout' || w.host === 'not-installed') return t('desk.wallLogout');
  if (w.host === 'disabled') return t('desk.wallExtOff');
  if (w.host === 'active' && w.status === 'on') return t('desk.wallActive');
  return null;
}

/**
 * Jarvis on the desktop, from the top bar: the small floating Jarvis while the window is
 * minimised, the living wallpaper (where this PC can do it), and a button that goes to the
 * desktop now. Every switch shows what the main process answered, not what was asked for.
 */
export function DesktopMenu({ ipc, lent = false, onLent }: { ipc: IpcClient } & Lent) {
  const [open, setOpen] = useState(false);
  useLent(lent, open, () => { setOpen(true); }, () => { setOpen(false); }, onLent);
  useBrowserOverlay(open, 'desktop-menu');
  // null until the main process has answered; 'none' when it cannot.
  const [state, setState] = useState<PresenceState | 'none' | null>(null);
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const uid = useId();

  const take = (r: unknown) => setState(r && typeof r === 'object' && 'prefs' in r ? (r as PresenceState) : 'none');

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    void ipc.invoke('presence:get-state').then((r) => live && take(r), () => live && setState('none'));
    const off = ipc.on('presence:state', (s) => setState(s));
    const onDown = (e: MouseEvent) => {
      if (!lent && wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      live = false;
      off();
      document.removeEventListener('mousedown', onDown);
    };
  }, [ipc, open, lent]);

  const set = async (patch: Patch) => {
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
  const wallStatus = ready && wallOk ? wallStatusText(ready) : null;
  // Roamies R7 / R1 / R12: shown only when the main process reports them (an older one does not).
  const placements = ready?.supported.placements ?? [];
  const captureOk = ready?.supported.captureExclusion === true;
  const hasRoamies = Boolean(ready && typeof ready.prefs.placement === 'string');
  const showReplies = ready?.prefs.showReplies === true;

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
                  <small>{wallOk ? t('desk.wallHint') : wallUnsupportedText(ready.wallpaper.reason)}</small>
                  {wallOk && wallStatus && <small role="status">{wallStatus}</small>}
                  {wallOk && ready.wallpaper.error && ready.wallpaper.host !== 'error' && <small className="nx-desk-err">{ready.wallpaper.error}</small>}
                </span>
                <span className="nx-switch">
                  <input type="checkbox" checked={wallOk && ready.prefs.wallpaper} disabled={busy || !wallOk} onChange={(e) => void set({ wallpaper: e.target.checked })} />
                  <span className="nx-switch-track" aria-hidden="true" />
                </span>
              </label>
              {hasRoamies && placements.length > 0 && (
                <div className="nx-desk-row">
                  <span>
                    <strong id={`${uid}-place`}>{t('desk.place')}</strong>
                    <small>{t('desk.placeHint')}</small>
                  </span>
                  <Select
                    aria-labelledby={`${uid}-place`}
                    value={ready.prefs.placement ?? 'top'}
                    disabled={busy}
                    options={placements.map((p) => ({ value: p, label: t(PLACE_LABELS[p]) }))}
                    onChange={(v) => {
                      if (isPlacement(v)) void set({ placement: v });
                    }}
                  />
                </div>
              )}
              {hasRoamies && (
                <label className="nx-desk-row" data-off={captureOk ? undefined : 'true'}>
                  <span>
                    <strong>{t('desk.hideCapture')}</strong>
                    <small>{captureOk ? t('desk.hideCaptureHint') : t('desk.hideCaptureNo')}</small>
                  </span>
                  <span className="nx-switch">
                    <input type="checkbox" checked={captureOk && ready.prefs.hideFromCapture === true} disabled={busy || !captureOk} onChange={(e) => void set({ hideFromCapture: e.target.checked })} />
                    <span className="nx-switch-track" aria-hidden="true" />
                  </span>
                </label>
              )}
              {hasRoamies && (
                <label className="nx-desk-row">
                  <span>
                    <strong>{t('desk.replies')}</strong>
                    <small>{t('desk.repliesHint')}</small>
                  </span>
                  <span className="nx-switch">
                    <input type="checkbox" checked={showReplies} disabled={busy} onChange={(e) => void set({ showReplies: e.target.checked })} />
                    <span className="nx-switch-track" aria-hidden="true" />
                  </span>
                </label>
              )}
              {hasRoamies && (
                <label className="nx-desk-row" data-off={showReplies ? undefined : 'true'}>
                  <span>
                    <strong>{t('desk.keepReplies')}</strong>
                    <small>{t('desk.keepRepliesHint')}</small>
                  </span>
                  <span className="nx-switch">
                    <input type="checkbox" checked={ready.prefs.keepReplies === true} disabled={busy || !showReplies} onChange={(e) => void set({ keepReplies: e.target.checked })} />
                    <span className="nx-switch-track" aria-hidden="true" />
                  </span>
                </label>
              )}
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
