import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { IpcClient } from '../../services/ipc';
import type { VisualItem } from '../../services/visual/hub';
import { VisualFrame } from './VisualFrame';
import { ZOOM_MAX, ZOOM_MIN, clampPan, explainCue, frameStyle, pageSections, panForZoom, saveFullPage, saveVisible, stepZoom, zoomPercent, type PageSection, type Pan, type SaveResult } from './tools';
import '../../styles/visual-tools.css';

/** The tools' strings are added to the tables by their keeper; until then the key is not in the type. */
const tx = (key: string) => t(key as MessageKey);

type Note = { kind: 'busy' | 'ok' | 'error'; text: string; detail?: string };

/** The main process's reason for not saving, in plain words where it is a known one. */
function saveError(why: string): Note {
  if (why === 'page_too_large') return { kind: 'error', text: tx('vtools.tooLarge') };
  if (why === 'no_bridge' || why === 'not_allowed' || /blocked by preload|No handler registered/i.test(why)) return { kind: 'error', text: tx('vtools.saveNoApp') };
  return { kind: 'error', text: tx('vtools.saveFailed'), detail: why || undefined };
}

const savedNote = (result: SaveResult, okKey: string): Note => (result.ok ? { kind: 'ok', text: tx(okKey), detail: result.path } : saveError(result.why));

/** Keys typed into a field are text, not zoom commands. */
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

const PAN_STEP = 60;

interface Props {
  item: VisualItem;
  /** The page is still being written. */
  live: boolean;
  ipc: IpcClient;
  /** Hands a cue to Jarvis; true when the brain took it. Without it there is no Explain. */
  onExplain?: (cue: string) => Promise<boolean>;
  /** + / − / 0 work while the keyboard focus is anywhere inside this element (not in a text box). */
  keysFrom?: React.RefObject<HTMLElement>;
}

/**
 * A drawn page with its tools: zoom, move, save as a picture, and "explain this section". The
 * page itself stays in its sandboxed frame (VisualFrame); the tools only size and move the frame
 * from outside, and read the page's text without running it.
 */
export function HubPage({ item, live, ipc, onExplain, keysFrom }: Props) {
  const [view, setView] = useState<{ zoom: number; pan: Pan }>({ zoom: 1, pan: { x: 0, y: 0 } });
  const [moveOn, setMoveOn] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [saving, setSaving] = useState<'' | 'view' | 'page'>('');
  const [menu, setMenu] = useState(false);
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuWrap = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const { zoom, pan } = view;
  const moving = moveOn && zoom > 1;
  const done = item.status === 'done';

  const size = () => {
    const r = box.current?.getBoundingClientRect();
    return { width: r?.width ?? 0, height: r?.height ?? 0 };
  };
  const zoomTo = (next: (zoom: number) => number) => setView((v) => ({ zoom: next(v.zoom), pan: panForZoom(v.pan, v.zoom, next(v.zoom), size()) }));
  const zoomRef = useRef(zoomTo);
  zoomRef.current = zoomTo;
  const moveBy = (dx: number, dy: number) => setView((v) => ({ zoom: v.zoom, pan: clampPan({ x: v.pan.x + dx, y: v.pan.y + dy }, v.zoom, size()) }));
  const moveRef = useRef(moveBy);
  moveRef.current = moveBy;
  const reset = () => {
    setView({ zoom: 1, pan: { x: 0, y: 0 } });
    setMoveOn(false);
  };

  // + / − / 0 from anywhere in the hub. Keys pressed inside the page's own frame stay in the page.
  useEffect(() => {
    const host = keysFrom?.current;
    if (!host) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (e.key === '+' || e.key === '=') zoomRef.current((z) => stepZoom(z, 1));
      else if (e.key === '-' || e.key === '_') zoomRef.current((z) => stepZoom(z, -1));
      else if (e.key === '0') zoomRef.current(() => 1);
      else return;
      e.preventDefault();
    };
    host.addEventListener('keydown', onKey);
    return () => host.removeEventListener('keydown', onKey);
  }, [keysFrom]);

  // While the page is being moved: the wheel moves it, Ctrl + wheel zooms. (React's own wheel
  // listener cannot stop the default, so this one is added by hand.)
  const grab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = grab.current;
    if (!el || !moving) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) zoomRef.current((z) => stepZoom(z, e.deltaY < 0 ? 1 : -1));
      else moveRef.current(-e.deltaX, -e.deltaY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [moving]);

  // The section list closes on a click elsewhere.
  useEffect(() => {
    if (!menu) return undefined;
    const onDown = (e: MouseEvent) => {
      if (menuWrap.current && !menuWrap.current.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menu]);

  const drag = useRef<{ x: number; y: number } | null>(null);

  const save = async (what: 'view' | 'page') => {
    if (saving) return;
    setSaving(what);
    setNote({ kind: 'busy', text: tx(what === 'page' ? 'vtools.savingPage' : 'vtools.saving') });
    const rect = box.current?.getBoundingClientRect();
    const area = { left: rect?.left ?? 0, top: rect?.top ?? 0, width: rect?.width ?? 0, height: rect?.height ?? 0 };
    const result = what === 'page' ? await saveFullPage(ipc, item.raw, item.title, area) : await saveVisible(ipc, area);
    setNote(savedNote(result, what === 'page' ? 'vtools.savedPage' : 'vtools.saved'));
    setSaving('');
  };

  const sections = useMemo(() => (done ? pageSections(item.raw) : []), [done, item.raw]);
  const explain = async (section: PageSection) => {
    if (!onExplain || asking) return;
    setMenu(false);
    setAsking(true);
    setNote({ kind: 'busy', text: tx('vtools.explainAsking'), detail: section.heading });
    const taken = await onExplain(explainCue(item.title, section)).catch(() => false);
    setNote(taken ? { kind: 'ok', text: tx('vtools.explainSent'), detail: section.heading } : { kind: 'error', text: tx('vtools.explainFailed') });
    setAsking(false);
  };

  return (
    <>
      <div className="nx-vt-bar" role="toolbar" aria-label={tx('vtools.label')}>
        <div className="nx-vt-group">
          <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={tx('vtools.zoomOut')} title={tx('vtools.zoomOutHint')} disabled={zoom <= ZOOM_MIN} onClick={() => zoomTo((z) => stepZoom(z, -1))}>
            <Icon name="minus" size={14} />
          </button>
          <button type="button" className="nx-vt-percent" aria-label={`${tx('vtools.zoomNow')} ${zoomPercent(zoom)}. ${tx('vtools.to100')}`} title={tx('vtools.to100Hint')} disabled={zoom === 1} onClick={() => zoomTo(() => 1)}>
            {zoomPercent(zoom)}
          </button>
          <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={tx('vtools.zoomIn')} title={tx('vtools.zoomInHint')} disabled={zoom >= ZOOM_MAX} onClick={() => zoomTo((z) => stepZoom(z, 1))}>
            <Icon name="plus" size={14} />
          </button>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" aria-pressed={moving} disabled={zoom <= 1} title={zoom > 1 ? tx('vtools.moveHint') : tx('vtools.moveOff')} onClick={() => setMoveOn(!moving)}>
            {tx('vtools.move')}
          </button>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={zoom === 1 && pan.x === 0 && pan.y === 0} onClick={reset}>
            {tx('vtools.reset')}
          </button>
        </div>
        <div className="nx-vt-group">
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={saving !== ''} title={tx('vtools.saveViewHint')} onClick={() => void save('view')}>
            {tx('vtools.saveView')}
          </button>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={saving !== '' || !done} title={done ? tx('vtools.savePageHint') : tx('vtools.whenDone')} onClick={() => void save('page')}>
            {tx('vtools.savePage')}
          </button>
        </div>
        {onExplain && (
          <div
            className="nx-vt-group nx-vt-explain"
            ref={menuWrap}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && menu) {
                e.stopPropagation();
                setMenu(false);
                // From a section in the list (about to go away), the focus goes back to its button.
                menuButton.current?.focus();
              }
            }}
          >
            <button type="button" ref={menuButton} className="nx-btn nx-btn-small nx-btn-ghost" aria-expanded={menu} aria-controls={`${ids}-sections`} disabled={!sections.length || asking} title={!done ? tx('vtools.whenDone') : sections.length ? tx('vtools.explainHint') : tx('vtools.noSections')} onClick={() => setMenu(!menu)}>
              <Icon name="chat" size={13} /> {tx('vtools.explain')}
            </button>
            {menu && (
              <div className="nx-vt-menu" id={`${ids}-sections`} role="group" aria-label={tx('vtools.explainHint')}>
                <p className="nx-micro">{tx('vtools.explainPick')}</p>
                <ul>
                  {sections.map((s, i) => (
                    <li key={`${i}-${s.heading}`}>
                      <button type="button" className="nx-vt-section" data-level={s.level} aria-label={`${tx('vtools.explainThis')}: ${s.heading}`} onClick={() => void explain(s)}>
                        {s.heading}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {note && (
        <p className="nx-vt-note" data-kind={note.kind} role={note.kind === 'error' ? 'alert' : 'status'}>
          {note.kind === 'busy' && <span className="nx-spinner" aria-hidden="true" />}
          <span>{note.text}</span>
          {note.detail && <span className="nx-vt-detail">{note.detail}</span>}
          {note.kind !== 'busy' && (
            <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('common.close')} onClick={() => setNote(null)}>
              <Icon name="close" size={12} />
            </button>
          )}
        </p>
      )}

      <div className="nx-vt-view" ref={box} data-zoomed={zoom !== 1 ? 'true' : undefined}>
        <VisualFrame raw={item.raw} live={live} title={item.title} style={frameStyle(zoom, pan)} />
        {moving && (
          <div
            ref={grab}
            className="nx-vt-grab"
            role="group"
            tabIndex={0}
            aria-label={tx('vtools.grabLabel')}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              drag.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerMove={(e) => {
              if (!drag.current) return;
              moveBy(e.clientX - drag.current.x, e.clientY - drag.current.y);
              drag.current = { x: e.clientX, y: e.clientY };
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            onKeyDown={(e) => {
              const step: Record<string, [number, number]> = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] };
              const by = step[e.key];
              if (by) {
                e.preventDefault();
                moveBy(by[0], by[1]);
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setMoveOn(false);
              }
            }}
          />
        )}
      </div>
    </>
  );
}
