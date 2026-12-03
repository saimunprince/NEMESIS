import { useId, useState, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon';
import type { VisualHub as Hub, VisualItem } from '../../services/visual/hub';
import { MAX_BRIEF_CHARS } from '../../services/visual/designer';
import { VisualFrame } from './VisualFrame';

export function useVisualHub(hub: Hub) {
  return useSyncExternalStore(hub.subscribe, hub.getState, hub.getState);
}

const STATUS: Record<VisualItem['status'], { label: string; tone: string }> = {
  starting: { label: 'Starting', tone: 'accent' },
  drawing: { label: 'Drawing', tone: 'accent' },
  done: { label: 'Ready', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  stopped: { label: 'Stopped', tone: 'warn' },
};

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10_240 ? 1 : 0)} KB`);

/**
 * The Visual Hub, in the middle of the app where the core usually is: the page on screen (drawn as
 * it is written), a box to ask for one, and this session's last few visuals.
 */
export function VisualHubView({ hub, onClose }: { hub: Hub; onClose: () => void }) {
  const state = useVisualHub(hub);
  const shown = state.items.find((i) => i.id === state.shownId) ?? null;
  const [prompt, setPrompt] = useState('');
  const [change, setChange] = useState(false);
  const [sendError, setSendError] = useState('');
  const ids = useId();
  const live = shown ? shown.status === 'starting' || shown.status === 'drawing' : false;
  const canChange = Boolean(shown && shown.status === 'done');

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
    <section className="nx-visual" aria-labelledby={`${ids}-title`} data-testid="visual-hub">
      <header className="nx-visual-head">
        <h2 id={`${ids}-title`} className="nx-visual-title">
          <Icon name="visual" size={16} />
          <span className="nx-micro">Visual Hub</span>
          {shown && <span className="nx-visual-name">{shown.title}</span>}
        </h2>
        <div className="nx-visual-actions">
          {shown && (
            <span className="nx-badge" data-tone={STATUS[shown.status].tone} role="status" aria-live="polite">
              {STATUS[shown.status].label}
              {live && shown.raw ? ` · ${kb(shown.raw.length)}` : ''}
            </span>
          )}
          {live && shown && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void hub.stop(shown.id)}>
              <Icon name="stop" size={13} /> Stop
            </button>
          )}
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onClose} title="Back to the core">
            <Icon name="close" size={13} /> Close
          </button>
        </div>
      </header>

      <div className="nx-visual-stage">
        {!shown && (
          <div className="nx-visual-empty">
            <Icon name="visual" size={30} />
            <p>Nothing drawn yet.</p>
            <p className="nx-set-hint">Ask Jarvis to show you something — a plan, a comparison, how something works — or describe a page below.</p>
          </div>
        )}
        {shown && shown.status === 'failed' && (
          <p className="nx-visual-error" role="alert">
            <Icon name="alert" size={15} /> {shown.error || 'The page could not be drawn.'}
          </p>
        )}
        {shown && shown.truncated && shown.status === 'done' && <p className="nx-visual-note">The page hit its size limit, so its end may be missing.</p>}
        {shown && !shown.raw && live && (
          <p className="nx-set-loading nx-visual-wait" role="status">
            <span className="nx-spinner" aria-hidden="true" /> {shown.status === 'starting' ? 'Asking the brain…' : 'Drawing…'}
          </p>
        )}
        {shown && shown.raw && <VisualFrame key={shown.id} raw={shown.raw} live={live} title={shown.title} />}
      </div>

      <form className="nx-visual-ask" onSubmit={(e) => void submit(e)}>
        <label htmlFor={`${ids}-prompt`} className="nx-visually-hidden">
          Describe a page to draw
        </label>
        <input
          id={`${ids}-prompt`}
          className="nx-input"
          value={prompt}
          maxLength={MAX_BRIEF_CHARS}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={change && canChange ? 'What to change on this page…' : 'Describe a page to draw, e.g. “a timeline of the Moon missions”'}
        />
        {canChange && (
          <label className="nx-check nx-visual-change">
            <input type="checkbox" checked={change} onChange={(e) => setChange(e.target.checked)} />
            <span>Change this page</span>
          </label>
        )}
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={!prompt.trim()}>
          <Icon name="spark" size={13} /> Draw
        </button>
      </form>
      {sendError && (
        <p className="nx-set-hint nx-visual-senderror" data-kind="error" role="alert">
          {sendError}
        </p>
      )}

      {state.items.length > 1 && (
        <nav className="nx-visual-history" aria-label="Earlier visuals">
          <span className="nx-micro">This session</span>
          <ul>
            {state.items.map((item) => (
              <li key={item.id}>
                <button type="button" className="nx-chip" aria-current={item.id === state.shownId ? 'true' : undefined} data-status={item.status} onClick={() => hub.show(item.id)} title={item.brief}>
                  {item.title || 'Untitled'}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </section>
  );
}
