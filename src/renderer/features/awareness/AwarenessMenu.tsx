import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import { CHARACTER, CHARACTER_EVENT, currentCharacter } from '../../services/persona';
import { providerName } from '../../hooks/useDashboard';
import { awarenessConsented, saveAwarenessEnabled, useAwarenessView, type AwarenessView } from '../../services/awareness';
import { REST_MS, type AwarenessBrain } from './brain';
import { ThoughtsPage } from './ThoughtsPage';
import { CameraControl } from './CameraControl';
import { at } from './strings';
import '../../styles/awareness.css';
import { useLent, type Lent } from '../cockpit/useLent';
import { useBrowserOverlay } from '../../services/browser/overlay';

/** 'cloud' or a provider id → the name the user knows it by. */
const placeName = (route: string) => (route === 'cloud' ? at('aware.placeCloud') : providerName(route));

/** The one line under the title: what Awareness is doing, or what it needs. */
export function stateLine(view: AwarenessView, name: string, now = Date.now()): string {
  const feeling = (state: string) => (view.mood ? at('aware.feeling', { state, mood: view.mood }) : state);
  switch (view.phase) {
    case 'off':
      return at('aware.stateOff', { name });
    case 'starting':
      return at('aware.stateStarting');
    case 'unavailable':
      return at('aware.stateUnavailable');
    case 'locked':
      return at('aware.stateLocked');
    case 'call':
      return at('aware.stateCall');
    case 'away':
      return at('aware.stateAway');
    case 'thinking':
      return at('aware.stateThinking');
    case 'looking':
      return at('aware.stateLooking');
    case 'camera':
      return at('aware.stateCamera');
    case 'capped':
      return at('aware.stateCapped');
    case 'needs':
      if (/_key_missing$/.test(view.code)) return at('aware.needsKey', { provider: providerName(view.code.replace(/_key_missing$/, '')) });
      if (view.code === 'no_memory') return at('aware.needsMemory');
      if (view.code === 'cloud_no_agent') return at('aware.needsCloud');
      if (view.code === 'no_access') return at('aware.needsAccess');
      return at('aware.needsClaude');
    case 'resting':
      return at('aware.stateRest', { code: view.code, n: Math.max(1, Math.round((view.until - now) / 60_000)) || Math.round(REST_MS / 60_000) });
    default:
      return feeling(at('aware.stateOn', { name }));
  }
}

interface Props extends Lent {
  ipc: IpcClient;
  /** The mind the app shell keeps running (useAwarenessMind): this menu switches it, it never makes one. */
  mind: Pick<AwarenessBrain, 'start' | 'stop' | 'retry'>;
  /** Settings → AI keys. */
  onOpenKeys: () => void;
}

/**
 * Awareness, from the top bar: the switch, what it is doing or needs, what it captures and where
 * that goes, and the way to its thoughts. The mind itself runs in the app shell
 * (features/awareness/useAwarenessMind.ts), also while this menu is not on screen.
 */
export function AwarenessMenu({ ipc, mind, onOpenKeys, lent = false, onLent }: Props) {
  const view = useAwarenessView();
  const [open, setOpen] = useState(false);
  useBrowserOverlay(open, 'awareness-menu');
  const [asking, setAsking] = useState(false);
  const [thoughts, setThoughts] = useState(false);
  useLent(lent, open || thoughts, () => { setOpen(true); setAsking(false); setThoughts(false); }, () => { setOpen(false); setThoughts(false); }, onLent);
  const [name, setName] = useState('');
  // Where a thought would go, as Settings has it now ('' until read).
  const [place, setPlace] = useState('');
  const wrap = useRef<HTMLDivElement>(null);

  const readName = () => void currentCharacter(ipc).then((c) => setName(c.name || CHARACTER.name), () => setName(CHARACTER.name));
  useEffect(readName, [ipc]);
  // A new character chosen on the Character page: its name shows here at once.
  useEffect(() => {
    window.addEventListener(CHARACTER_EVENT, readName);
    return () => window.removeEventListener(CHARACTER_EVENT, readName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc]);

  useEffect(() => {
    if (!open) return undefined;
    let on = true;
    readName();
    void ipc.invoke('voice-beta:get-config').then(
      (c) => on && setPlace(c && c.ok === true ? (c.mode === 'cloud' ? 'cloud' : c.provider) : ''),
      () => on && setPlace(''),
    );
    // Something may have been set up since the brain refused.
    mind.retry();
    const onDown = (e: MouseEvent) => {
      if (!lent && wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => {
      on = false;
      document.removeEventListener('mousedown', onDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc, open, lent]);

  const who = name || CHARACTER.name;
  const turnOn = () => {
    saveAwarenessEnabled(true);
    setAsking(false);
    void mind.start({ fresh: true });
  };
  const toggle = () => {
    if (view.enabled) {
      saveAwarenessEnabled(false);
      void mind.stop();
    } else if (awarenessConsented()) turnOn();
    else setAsking(true);
  };

  const sentTo = view.route || place;
  const facts = (
    <ul className="nx-aware-facts">
      <li>{at('aware.factWatch')}</li>
      <li>{at('aware.factScreen')}</li>
      <li>{sentTo ? at('aware.factSent', { place: placeName(sentTo) }) : at('aware.factSentUnknown')}</li>
      <li>{at('aware.factKept')}</li>
      <li>{at('aware.factQuiet')}</li>
    </ul>
  );
  const needsKeys = view.phase === 'needs' && (/_key_missing$/.test(view.code) || view.code === 'brain_not_claude');
  const tone = view.phase === 'needs' || view.phase === 'unavailable' || view.phase === 'resting' ? 'warn' : view.enabled && view.running ? 'on' : 'off';

  return (
    <div
      className="nx-aware"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          setAsking(false);
          // Back to the button that opened it (the focus may have been on a control inside).
          wrap.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      }}
    >
      <button
        type="button"
        className="nx-btn nx-btn-ghost nx-aware-btn"
        data-tour="awareness"
        data-tone={tone}
        aria-label={at('aware.button')}
        title={at(view.enabled ? 'aware.titleOn' : 'aware.titleOff', { name: who })}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setAsking(false);
        }}
      >
        <Icon name="pulse" size={16} />
        <span>{at('aware.button')}</span>
        <span className="nx-aware-pip" data-on={view.enabled ? 'true' : undefined} aria-hidden="true" />
        <Icon name="chevRight" size={13} className="nx-aware-chev" />
      </button>
      {open && (
        <div className="nx-aware-pop" role="dialog" aria-label={asking ? at('aware.askTitle') : at('aware.button')}>
          {asking ? (
            <>
              <h2 className="nx-aware-title">{at('aware.askTitle')}</h2>
              {facts}
              <div className="nx-aware-foot">
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setAsking(false)}>
                  {at('aware.askNo')}
                </button>
                <button type="button" className="nx-btn nx-btn-primary" onClick={turnOn}>
                  {at('aware.askYes')}
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 className="nx-aware-title">{at('aware.button')}</h2>
              <p className="nx-aware-state" data-tone={tone} role="status">
                {stateLine(view, who)}
              </p>
              {needsKeys && (
                <button
                  type="button"
                  className="nx-btn nx-btn-small nx-aware-fix"
                  onClick={() => {
                    setOpen(false);
                    onOpenKeys();
                  }}
                >
                  {at('aware.openKeys')}
                </button>
              )}
              <label className="nx-aware-row">
                <Icon name="pulse" size={17} />
                <span>
                  <strong>{at('aware.stay')}</strong>
                  <small>{at('aware.stayHint', { name: who })}</small>
                </span>
                <span className="nx-switch">
                  <input type="checkbox" role="switch" aria-label={at('aware.stay')} checked={view.enabled} onChange={toggle} />
                  <span className="nx-switch-track" aria-hidden="true" />
                </span>
              </label>
              {/* May a thought look through the webcam: off until agreed to here. */}
              <CameraControl place={sentTo ? placeName(sentTo) : ''} />
              <button
                type="button"
                className="nx-aware-row"
                onClick={() => {
                  setOpen(false);
                  setThoughts(true);
                }}
              >
                <Icon name="spark" size={17} />
                <span>
                  <strong>{at('aware.thoughts')}</strong>
                  <small>{at('aware.thoughtsHint', { name: who })}</small>
                </span>
                <Icon name="chevRight" size={15} className="nx-aware-go" />
              </button>
              <details className="nx-aware-more">
                <summary>{at('aware.factsTitle')}</summary>
                {facts}
                {view.route && <p className="nx-aware-route">{at('aware.lastRoute', { place: placeName(view.route) })}</p>}
              </details>
            </>
          )}
        </div>
      )}
      {thoughts && createPortal(<ThoughtsPage ipc={ipc} fallbackName={CHARACTER.name} onClose={() => setThoughts(false)} />, document.querySelector('.nx-app') ?? document.body)}
    </div>
  );
}

/**
 * The privacy flag: on screen for as long as Awareness is really running, and saying so while a
 * picture of the screen is being taken or sent. Nothing is drawn when Awareness is off.
 */
export function AwarenessFlag() {
  const view = useAwarenessView();
  if (!view.enabled || !view.running) return null;
  const looking = view.phase === 'looking' || view.phase === 'camera';
  return (
    <span className="nx-flag nx-aware-flag" role="status" data-on="true" data-tone={looking ? 'live' : 'warn'} title={`${at(view.phase === 'camera' ? 'aware.flagCamera' : looking ? 'aware.flagLooking' : 'aware.flag')}: ${at('aware.flagHint')}`}>
      <span className="nx-flag-dot" aria-hidden="true" />
      <Icon name="visual" size={13} className="nx-flag-icon" />
      <span className="nx-flag-text">{at(view.phase === 'camera' ? 'aware.flagCamera' : looking ? 'aware.flagLooking' : 'aware.flag')}</span>
    </span>
  );
}
