import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { AreaRect } from './protocol';
import { ax } from './strings';
import './area.css';

/** A drag shorter than this (CSS px) is a click, not a box (first value). */
const MIN_DRAG = 6;
const PANEL = { width: 340, height: 132 };
const GAP = 12;

/** The box with a positive width and height, whichever way it was dragged. */
export function normalRect(a: { x: number; y: number }, b: { x: number; y: number }): AreaRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** Where the question panel goes: right of the box, else left, else below, else above, else inside it; always on screen. */
export function panelPlace(box: AreaRect, view: { width: number; height: number }, size = PANEL): { left: number; top: number } {
  const fitTop = (y: number) => Math.max(GAP, Math.min(y, view.height - size.height - GAP));
  const fitLeft = (x: number) => Math.max(GAP, Math.min(x, view.width - size.width - GAP));
  if (box.x + box.width + GAP + size.width <= view.width - GAP) return { left: box.x + box.width + GAP, top: fitTop(box.y) };
  if (box.x - GAP - size.width >= GAP) return { left: box.x - GAP - size.width, top: fitTop(box.y) };
  if (box.y + box.height + GAP + size.height <= view.height - GAP) return { left: fitLeft(box.x), top: box.y + box.height + GAP };
  if (box.y - GAP - size.height >= GAP) return { left: fitLeft(box.x), top: box.y - GAP - size.height };
  return { left: fitLeft(box.x + GAP), top: fitTop(box.y + GAP) };
}

type Load = { kind: 'loading' } | { kind: 'ready'; image: string } | { kind: 'failed' };

/**
 * Plan R2: the full-screen selection window (`?mode=area`, electron/services/area-select.js). It
 * shows the still picture of its screen, dimmed; the user drags a box and asks. Esc cancels at
 * any moment and the window closes with nothing kept.
 */
export function AreaSelectPage({ ipc }: { ipc: IpcClient }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [box, setBox] = useState<AreaRect | null>(null);
  const [done, setDone] = useState(false);
  const [question, setQuestion] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void ipc.invoke('ask-overlay:page', { type: 'ready' }).then((r) => {
      if (!live) return;
      if (r && r.ok && 'kind' in r && r.kind === 'area') setLoad({ kind: 'ready', image: r.image });
      else setLoad({ kind: 'failed' });
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const cancel = useCallback(() => void ipc.invoke('ask-overlay:page', { type: 'cancel' }), [ipc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancel]);

  useEffect(() => {
    if (done) input.current?.focus();
  }, [done]);

  const point = (e: React.PointerEvent) => ({ x: e.clientX, y: e.clientY });

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (load.kind !== 'ready' || busy || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.nx-area-panel')) return;
    start.current = point(e);
    setDone(false);
    setNote('');
    setBox({ ...start.current, width: 0, height: 0 });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not captured: the drag still works inside the window */
    }
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setBox(normalRect(start.current, point(e)));
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const next = normalRect(start.current, point(e));
    start.current = null;
    if (next.width < MIN_DRAG || next.height < MIN_DRAG) {
      setBox(null);
      return;
    }
    setBox(next);
    setDone(true);
  };

  const ask = async (aloud: boolean) => {
    if (!box || busy) return;
    setBusy(true);
    const words = question.trim() || (aloud ? '' : ax('area.defaultQuestion'));
    const r = await ipc.invoke('ask-overlay:page', { type: 'select', rect: box, view: { width: window.innerWidth, height: window.innerHeight }, question: words, voice: aloud });
    // On success main closes this window; only a refusal comes back here.
    if (!r || !r.ok) {
      setBusy(false);
      setNote(r && !r.ok && r.code === 'too_small' ? ax('area.tooSmall') : ax('area.failed'));
    }
  };

  const view = typeof window === 'undefined' ? { width: 1920, height: 1080 } : { width: window.innerWidth, height: window.innerHeight };
  const place = box && done ? panelPlace(box, view) : null;

  return (
    <div className="nx-area" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} data-testid="area-surface">
      {load.kind === 'ready' && <img className="nx-area-shot" src={load.image} alt="" draggable={false} />}
      {box ? (
        <div className="nx-area-box" role="region" aria-label={ax('area.region')} style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />
      ) : (
        <div className="nx-area-dim" />
      )}
      {!box && (
        <div className="nx-area-hint" role="status">
          {load.kind === 'loading' ? ax('area.loading') : load.kind === 'failed' ? ax('area.failed') : ax('area.hint')}
        </div>
      )}
      {place && (
        <form
          className="nx-area-panel"
          style={{ left: place.left, top: place.top }}
          onSubmit={(e) => {
            e.preventDefault();
            void ask(false);
          }}
        >
          <div className="nx-area-row">
            <input
              ref={input}
              className="nx-area-input"
              value={question}
              maxLength={2000}
              placeholder={ax('area.placeholder')}
              aria-label={ax('area.placeholder')}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={busy}
            />
          </div>
          <div className="nx-area-row">
            <button type="submit" className="nx-btn nx-btn-small nx-btn-primary" disabled={busy}>
              {ax('area.ask')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void ask(true)}>
              {ax('area.aloud')}
            </button>
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={cancel}>
              {ax('area.cancel')}
            </button>
          </div>
          {note ? (
            <p className="nx-area-note" role="alert">
              {note}
            </p>
          ) : (
            <p className="nx-area-keys">{ax('area.keys')}</p>
          )}
        </form>
      )}
    </div>
  );
}
