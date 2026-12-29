import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { VisualHub as Hub, VisualItem } from '../../services/visual/hub';
import { MAX_BRIEF_CHARS } from '../../services/visual/designer';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { cameraInUse, useGesture } from './gesture';
import { GestureProblem, GestureSwitch } from './GestureSwitch';
import { GestureGuide } from './GestureGuide';
import { HandPanel } from './HandPanel';
import { HubPage } from './HubTools';
import '../../styles/polish-design-pages1.css';

export function useVisualHub(hub: Hub) {
  return useSyncExternalStore(hub.subscribe, hub.getState, hub.getState);
}

const STATUS: Record<VisualItem['status'], { label: MessageKey; tone: string }> = {
  starting: { label: 'visual.starting', tone: 'accent' },
  drawing: { label: 'visual.drawing', tone: 'accent' },
  done: { label: 'visual.ready', tone: 'good' },
  failed: { label: 'visual.failed', tone: 'bad' },
  stopped: { label: 'visual.stopped', tone: 'warn' },
};

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10_240 ? 1 : 0)} KB`);

/**
 * The Visual Hub, in the middle of the app where the core usually is: the page on screen (drawn as
 * it is written) with its tools, a box to ask for one, and this session's last few visuals.
 * `onExplain` hands Jarvis a cue about one section of the page (true = the brain took it).
 */
export function VisualHubView({ hub, onClose, ipc, onExplain }: { hub: Hub; onClose?: () => void; ipc?: IpcClient; onExplain?: (cue: string) => Promise<boolean> }) {
  const state = useVisualHub(hub);
  const client = ipc ?? sharedIpc();
  // Hand-gesture control is switched from this header.
  const gesture = useGesture(client);
  const [guide, setGuide] = useState(false);
  const root = useRef<HTMLElement>(null);
  const shown = state.items.find((i) => i.id === state.shownId) ?? null;
  const [prompt, setPrompt] = useState('');
  const [change, setChange] = useState(false);
  const [sendError, setSendError] = useState('');
  const ids = useId();
  const live = shown ? shown.status === 'starting' || shown.status === 'drawing' : false;
  const canChange = Boolean(shown && shown.status === 'done');

  // Closed (Close, Escape, a page opened over it): if the focus was in here, it goes back to what
  // had it when the hub opened, instead of falling out of the app.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const own = root.current;
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || Boolean(own?.contains(active));
      if (lost && opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setSendError('');
    const res = await hub.request({ brief: text, change: change && canChange, origin: 'user' });
    if (res.ok) {
      setPrompt('');
      setChange(false);
    } else setSendError(res.text);
  };

  return (
    <section
      className="nx-visual"
      aria-labelledby={`${ids}-title`}
      data-testid="visual-hub"
      ref={root}
      onKeyDown={(e) => {
        // Escape closes the hub (its own menus close first: they stop the key).
        if (e.key !== 'Escape' || !onClose) return;
        e.stopPropagation();
        onClose();
      }}
    >
      <header className="nx-visual-head">
        <h2 id={`${ids}-title`} className="nx-visual-title">
          <Icon name="visual" size={16} />
          <span className="nx-micro">{t('visual.hub')}</span>
          {shown && <span className="nx-visual-name">{shown.title}</span>}
        </h2>
        <div className="nx-visual-actions">
          <GestureSwitch gesture={gesture} />
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" aria-pressed={guide} aria-controls={`${ids}-guide`} onClick={() => setGuide(!guide)}>
            {t('gguide.button' as MessageKey)}
          </button>
          {shown && (
            <span className="nx-badge" data-tone={STATUS[shown.status].tone} role="status" aria-live="polite">
              {t(STATUS[shown.status].label)}
              {live && shown.raw ? ` · ${kb(shown.raw.length)}` : ''}
            </span>
          )}
          {live && shown && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void hub.stop(shown.id)}>
              <Icon name="stop" size={13} /> {t('composer.stop')}
            </button>
          )}
          {onClose && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onClose} title={t('visual.backToCore')}>
              <Icon name="close" size={13} /> {t('common.close')}
            </button>
          )}
        </div>
      </header>
      <GestureProblem gesture={gesture} />

      {/* The guide takes the page's place while it is open; the page stays loaded underneath. */}
      {guide && (
        <div className="nx-gg-panel" id={`${ids}-guide`}>
          <GestureGuide>
            <HandPanel ipc={client} on={cameraInUse(gesture.state)} starting={gesture.state?.phase === 'starting'} delegate={gesture.state?.delegate ?? ''} />
          </GestureGuide>
        </div>
      )}

      <div className="nx-visual-stage" hidden={guide}>
        {!shown && (
          <div className="nx-visual-empty">
            <Icon name="visual" size={30} />
            <p>{t('visual.empty')}</p>
            <p className="nx-set-hint">{t('visual.emptyHint')}</p>
            {/* Examples only fill the box below; nothing is drawn until the user asks. */}
            <div className="nx-visual-try" role="group" aria-label={t('visual.try')}>
              {(['visual.try1', 'visual.try2', 'visual.try3', 'visual.try4'] as const).map((key) => (
                <button key={key} type="button" className="nx-chip" onClick={() => setPrompt(t(key))}>
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        )}
        {shown && shown.status === 'failed' && (
          <p className="nx-visual-error" role="alert">
            <Icon name="alert" size={15} /> {shown.error || t('visual.notDrawn')}
          </p>
        )}
        {shown && shown.truncated && shown.status === 'done' && <p className="nx-visual-note">{t('visual.truncated')}</p>}
        {shown && !shown.raw && live && (
          <p className="nx-set-loading nx-visual-wait" role="status">
            <span className="nx-spinner" aria-hidden="true" /> {shown.status === 'starting' ? t('visual.asking') : t('visual.drawingNow')}
          </p>
        )}
        {shown && shown.raw && <HubPage key={shown.id} item={shown} live={live} ipc={client} onExplain={onExplain} keysFrom={root} />}
      </div>

      <form className="nx-visual-ask" onSubmit={(e) => void submit(e)}>
        <label htmlFor={`${ids}-prompt`} className="nx-visually-hidden">
          {t('visual.describe')}
        </label>
        <input
          id={`${ids}-prompt`}
          className="nx-input"
          value={prompt}
          maxLength={MAX_BRIEF_CHARS}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={change && canChange ? t('visual.changePlaceholder') : t('visual.describePlaceholder')}
        />
        {canChange && (
          <label className="nx-check nx-visual-change">
            <input type="checkbox" checked={change} onChange={(e) => setChange(e.target.checked)} />
            <span>{t('visual.change')}</span>
          </label>
        )}
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={!prompt.trim()} title={!prompt.trim() ? t('why.typeFirst') : undefined}>
          <Icon name="spark" size={13} /> {t('visual.draw')}
        </button>
      </form>
      {sendError && (
        <p className="nx-set-hint nx-visual-senderror" data-kind="error" role="alert">
          {sendError}
        </p>
      )}

      {state.items.length > 1 && (
        <nav className="nx-visual-history" aria-label={t('visual.earlier')}>
          <span className="nx-micro">{t('history.title')}</span>
          <ul>
            {state.items.map((item) => (
              <li key={item.id}>
                <button type="button" className="nx-chip" aria-current={item.id === state.shownId ? 'true' : undefined} data-status={item.status} onClick={() => hub.show(item.id)} title={item.brief}>
                  {item.title || t('visual.untitled')}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </section>
  );
}
