import { useId, useRef, useState } from 'react';
import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import { MAX_BRIEF_CHARS } from '../../../services/visual/designer';
import type { VisualItem } from '../../../services/visual/hub';
import { VisualHubView } from '../../visual/VisualHub';
import { HubPage } from '../../visual/HubTools';
import { useGesture } from '../../visual/gesture';
import { GestureProblem, GestureSwitch } from '../../visual/GestureSwitch';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `visual` panel: the Visual Hub's streamed page, in the same sandboxed frame (VisualFrame).
 *
 * While a drawing bound to this panel is on the hub, the panel IS the hub (VisualHubView: live
 * page, zoom, save, explain, history, the prompt box, gesture control). Otherwise it shows the
 * pages saved in its own state (they survive a restart), with the same page tools and a box to
 * draw a new one here. Saved HTML is only ever shown through that sandboxed frame (audit V4).
 */

export interface SavedPage {
  id: string;
  title: string;
  brief: string;
  html: string;
  savedAt: number;
}
export interface VisualPanelState {
  pages: SavedPage[];
  shownId: string | null;
}

export const MAX_SAVED_PAGES = 6;
/** The controller takes 200,000 characters of state; the pages stay under this together. */
export const MAX_SAVED_CHARS = 180_000;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export function restoreVisual(raw: unknown): VisualPanelState {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pages = (Array.isArray(r.pages) ? r.pages : [])
    .map((p): SavedPage | null => {
      if (!p || typeof p !== 'object') return null;
      const o = p as Record<string, unknown>;
      const id = str(o.id, 80);
      if (!id) return null;
      return { id, title: str(o.title, 120), brief: str(o.brief, 2000), html: str(o.html, MAX_SAVED_CHARS), savedAt: Number(o.savedAt) || 0 };
    })
    .filter((p): p is SavedPage => p !== null)
    .slice(0, MAX_SAVED_PAGES);
  const shownId = typeof r.shownId === 'string' && pages.some((p) => p.id === r.shownId) ? r.shownId : pages[0]?.id ?? null;
  return { pages, shownId };
}

/** Newest first; a page that does not fit with the newer ones keeps its title and brief but not its HTML. */
export function serializeVisual(state: VisualPanelState): Record<string, unknown> {
  let room = MAX_SAVED_CHARS;
  const pages = state.pages.slice(0, MAX_SAVED_PAGES).map((p) => {
    const fits = p.html.length <= room;
    if (fits) room -= p.html.length;
    return { id: p.id, title: p.title, brief: p.brief, html: fits ? p.html : '', savedAt: p.savedAt };
  });
  return { pages, shownId: state.shownId };
}

/** The panel's state with a finished drawing added in front (and shown). */
export function withPage(state: VisualPanelState, page: SavedPage): VisualPanelState {
  const pages = [page, ...state.pages.filter((p) => p.id !== page.id)].slice(0, MAX_SAVED_PAGES);
  return { pages, shownId: page.id };
}

const asItem = (p: SavedPage): VisualItem => ({ id: p.id, title: p.title, brief: p.brief, origin: 'user', status: 'done', raw: p.html, error: '', truncated: false, startedAt: p.savedAt, endedAt: p.savedAt });

function VisualPanel({ panel, state, save, ctx }: PanelProps<VisualPanelState>) {
  const { hub, hubState, router } = ctx;
  const bound = router.bound(hubState.shownId);
  if (bound && bound.panelId === panel.id) {
    return (
      <div className="nx-ws-visual" onFocusCapture={() => router.prefer(panel.id)} onPointerDownCapture={() => router.prefer(panel.id)}>
        <VisualHubView hub={hub} ipc={ctx.ipc} onExplain={ctx.cue} />
      </div>
    );
  }
  return <SavedVisual panelId={panel.id} state={state} save={save} ctx={ctx} />;
}

function SavedVisual({ panelId, state, save, ctx }: { panelId: string; state: VisualPanelState; save: (s: VisualPanelState) => void; ctx: PanelProps['ctx'] }) {
  const root = useRef<HTMLDivElement>(null);
  const ids = useId();
  const gesture = useGesture(ctx.ipc);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const shown = state.pages.find((p) => p.id === state.shownId) ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setError('');
    ctx.router.prefer(panelId);
    const res = await ctx.hub.request({ brief: text, origin: 'user' });
    if (res.ok) setPrompt('');
    else setError(res.text);
  };

  return (
    <div className="nx-visual nx-ws-visual-saved" ref={root} tabIndex={-1} onFocusCapture={() => ctx.router.prefer(panelId)}>
      <div className="nx-visual-head">
        <span className="nx-visual-name">{shown ? shown.title || t('visual.untitled') : ''}</span>
        <div className="nx-visual-actions">
          <GestureSwitch gesture={gesture} />
        </div>
      </div>
      <GestureProblem gesture={gesture} />
      <div className="nx-visual-stage">
        {!shown && (
          <div className="nx-visual-empty">
            <Icon name="visual" size={30} />
            <p>{t('visual.empty')}</p>
            <p className="nx-set-hint">{t('visual.emptyHint')}</p>
          </div>
        )}
        {shown && !shown.html && <p className="nx-visual-note">{t('ws.visual.tooLarge')}</p>}
        {shown && shown.html && <HubPage key={shown.id} item={asItem(shown)} live={false} ipc={ctx.ipc} onExplain={ctx.cue} keysFrom={root} />}
      </div>
      <form className="nx-visual-ask" onSubmit={(e) => void submit(e)}>
        <label htmlFor={`${ids}-prompt`} className="nx-visually-hidden">
          {t('visual.describe')}
        </label>
        <input id={`${ids}-prompt`} className="nx-input" value={prompt} maxLength={MAX_BRIEF_CHARS} onChange={(e) => setPrompt(e.target.value)} placeholder={t('visual.describePlaceholder')} />
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={!prompt.trim()} title={!prompt.trim() ? t('why.typeFirst') : undefined}>
          <Icon name="spark" size={13} /> {t('visual.draw')}
        </button>
      </form>
      {error && (
        <p className="nx-set-hint nx-visual-senderror" data-kind="error" role="alert">
          {error}
        </p>
      )}
      {state.pages.length > 1 && (
        <nav className="nx-visual-history" aria-label={t('ws.visual.saved')}>
          <span className="nx-micro">{t('ws.visual.saved')}</span>
          <ul>
            {state.pages.map((p) => (
              <li key={p.id}>
                <button type="button" className="nx-chip" aria-current={p.id === state.shownId ? 'true' : undefined} title={p.brief} onClick={() => save({ ...state, shownId: p.id })}>
                  {p.title || t('visual.untitled')}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

export const visualPanel: PanelDefinition<VisualPanelState> = {
  type: 'visual',
  title: 'ws.panel.visual',
  icon: 'visual',
  component: VisualPanel,
  serialize: serializeVisual,
  restore: restoreVisual,
};
