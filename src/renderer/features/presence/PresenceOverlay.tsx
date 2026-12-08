import { useEffect, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Core } from '../../components/Core';
import { Icon } from '../../components/Icon';
import { presenceSend, type PresenceCommand, type PresenceFrame, type PresenceSnapshot, type PresenceState } from './protocol';

const REST: PresenceSnapshot = { phase: 'idle', working: false, asking: false, core: 'offline', voice: 'off', listenMode: 'conversation', holding: false, line: '' };
const command = (c: PresenceCommand) => presenceSend('presence:command', c);

/**
 * The floating window: a notch at the top of the screen. At rest it is a slim tab with the
 * state; under the pointer, or while Jarvis is busy, it opens to the core and the state, with the
 * microphone, stop, "open Jarvis" and a small menu. The window is see-through and lets clicks
 * pass, except over the notch and its menu (it tells the main process which).
 */
export function PresenceOverlay({ ipc }: { ipc: IpcClient }) {
  const [snap, setSnap] = useState<PresenceSnapshot>(REST);
  const [prefs, setPrefs] = useState<PresenceState | null>(null);
  const [shown, setShown] = useState(false);
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState(false);
  const frame = useRef<PresenceFrame>({ ai: 0, mic: 0, rms: 0, airms: 0 });
  const pressed = useRef(0);

  useEffect(() => {
    const offs = [
      ipc.on('presence:snapshot', (s) => setSnap({ ...REST, ...s })),
      ipc.on('presence:frame', (f) => {
        frame.current = f;
      }),
      ipc.on('presence:state', (s) => setPrefs(s)),
      ipc.on('presence:visible', (v) => {
        setShown(Boolean(v.visible));
        if (!v.visible) setMenu(false);
      }),
    ];
    presenceSend('presence:overlay-ready');
    return () => offs.forEach((off) => off());
  }, [ipc]);

  // Clicks pass through the empty part of the window: say when the pointer is on the notch or menu.
  useEffect(() => {
    let inside = false;
    const set = (next: boolean) => {
      if (next === inside) return;
      inside = next;
      setOver(next);
      presenceSend('presence:hit', next);
    };
    const move = (e: MouseEvent) => set(Boolean((e.target as Element | null)?.closest?.('[data-hit]')));
    const leave = () => set(false);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseleave', leave);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseleave', leave);
    };
  }, []);
  useEffect(() => {
    if (!over) setMenu(false);
  }, [over]);

  const voiceOn = snap.voice === 'on';
  const busy = snap.working || snap.asking || snap.core === 'speaking';
  const open = over || menu || voiceOn || busy || snap.phase === 'connecting';
  const ptt = voiceOn && snap.listenMode === 'ptt';
  const state = t(`core.${snap.core}` as MessageKey);
  const micLabel = ptt ? t('voice.hold') : snap.voice === 'starting' ? t('voice.starting') : voiceOn ? t('voice.stop') : t('voice.start');
  const setPref = async (patch: { enabled?: boolean; wallpaper?: boolean }) => {
    const next = await ipc.invoke('presence:set-prefs', patch);
    if (next && 'prefs' in next) setPrefs(next);
  };
  const release = () => {
    if (ptt && pressed.current) command({ type: 'ptt', state: 'up', held: Date.now() - pressed.current });
    pressed.current = 0;
  };

  return (
    <div className="nx-pres" data-shown={shown ? 'true' : undefined} data-open={open ? 'true' : undefined} data-core={snap.core}>
      <div className="nx-pres-card" data-hit="">
        <div className="nx-pres-body" aria-hidden={!open}>
          <div className="nx-pres-orb">
            <Core state={snap.core} levels={() => ({ mic: frame.current.mic, bot: frame.current.ai })} label={state} />
          </div>
        </div>
        <p className="nx-pres-state" role="status">
          <span className="nx-pres-dot" aria-hidden="true" />
          {state}
        </p>
        <div className="nx-pres-bar" aria-hidden={!open}>
          <button
            type="button"
            className="nx-pres-btn nx-pres-mic"
            data-on={voiceOn ? 'true' : undefined}
            data-holding={snap.holding ? 'true' : undefined}
            aria-label={micLabel}
            title={micLabel}
            disabled={snap.voice === 'starting'}
            onPointerDown={() => {
              if (!ptt) return;
              pressed.current = Date.now();
              command({ type: 'ptt', state: 'down', held: 0 });
            }}
            onPointerUp={release}
            onPointerLeave={release}
            onClick={() => {
              if (!ptt) command({ type: 'toggle' });
            }}
          >
            <Icon name={voiceOn ? 'mic' : 'micOff'} size={18} />
          </button>
          {ptt && (
            <button type="button" className="nx-pres-btn" aria-label={t('voice.stop')} title={t('voice.stop')} onClick={() => command({ type: 'toggle' })}>
              <Icon name="hangup" size={17} />
            </button>
          )}
          {busy && (
            <button type="button" className="nx-pres-btn nx-pres-stop" aria-label={t('composer.stop')} title={t('composer.stopHint')} onClick={() => command({ type: 'stop-work' })}>
              <Icon name="stop" size={15} />
            </button>
          )}
          <span className="nx-pres-gap" />
          <button type="button" className="nx-pres-btn" aria-label={t('pres.open')} title={t('pres.open')} onClick={() => presenceSend('presence:open-main')}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
            </svg>
          </button>
          <button type="button" className="nx-pres-btn" aria-label={t('pres.menu')} title={t('pres.menu')} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
        </div>
      </div>

      {menu && (
        <div className="nx-pres-menu" data-hit="" role="menu" aria-label={t('pres.menu')}>
          <div className="nx-pres-seg" role="group" aria-label={t('pres.listen')}>
            {(['conversation', 'ptt'] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={snap.listenMode === mode} disabled={voiceOn} title={voiceOn ? t('pres.listenLocked') : undefined} onClick={() => command({ type: 'listen', mode })}>
                {t(mode === 'ptt' ? 'pres.ptt' : 'pres.conversation')}
              </button>
            ))}
          </div>
          {prefs?.supported.wallpaper && (
            <button type="button" className="nx-pres-row" role="menuitemcheckbox" aria-checked={prefs.prefs.wallpaper} onClick={() => void setPref({ wallpaper: !prefs.prefs.wallpaper })}>
              <span>
                <b>{t('pres.wallpaper')}</b>
                <small>{t('pres.wallpaperHint')}</small>
              </span>
              <i className="nx-pres-switch" data-on={prefs.prefs.wallpaper ? 'true' : undefined} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nx-pres-row"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              command({ type: 'settings' });
            }}
          >
            <span>
              <b>{t('pres.settings')}</b>
            </span>
            <small>{t('pres.settingsHint')}</small>
          </button>
          <button type="button" className="nx-pres-row" role="menuitem" onClick={() => void setPref({ enabled: false })}>
            <span>
              <b>{t('pres.off')}</b>
            </span>
            <small>{t('pres.offHint')}</small>
          </button>
        </div>
      )}
    </div>
  );
}
