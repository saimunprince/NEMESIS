import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import { validateCard } from './schema';
import { CardBody } from './CardBody';
import { kx } from './strings';
import type { CardAction, CardState } from './types';
import './cards.css';

type Load = { kind: 'loading' } | { kind: 'gone'; text: string } | { kind: 'ready'; state: CardState };

/**
 * Main holds an unpinned card open while the pointer is inside it ('hover' on enter, 'leave' on
 * exit, both sent every time). Moves and clicks inside (a quiz answer, say) send 'hover' again, at
 * most this often, so a lost "enter" is made good. First value, not measured.
 */
const HOVER_EVERY_MS = 5_000;
/** "Copied" shows this long. */
const NOTE_MS = 1800;

/** A main-process answer that is an open card's state. */
function asState(raw: unknown): CardState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<CardState>;
  if (r.ok !== true || typeof r.id !== 'string' || !r.card) return null;
  // Main checked it already; it is checked again here, and only the cleaned card is drawn.
  const checked = validateCard(r.card);
  if (!checked.ok) return null;
  return { ok: true, id: r.id, card: checked.card, pinned: r.pinned === true, large: r.large === true, csv: r.csv === true, pinFull: r.pinFull === true };
}

/**
 * Plan R5: the answer card window (`?mode=card&id=…`, electron/services/answer-cards.js). A
 * frameless, never-focused window beside the floating orb or the mouse, with Pin, Enlarge,
 * Copy (text / CSV) and Close. The card's data comes only from main, which checked it.
 */
export function CardWindow({ ipc, id }: { ipc: IpcClient; id: string }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [note, setNote] = useState<string>('');
  const lastHover = useRef(0);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let live = true;
    void ipc.invoke('cards:get', { id }).then((raw) => {
      if (!live) return;
      const state = asState(raw);
      setLoad(state ? { kind: 'ready', state } : { kind: 'gone', text: raw && (raw as { code?: string }).code === 'not_found' ? kx('cards.closedAlready') : kx('cards.unreadable') });
    });
    return () => {
      live = false;
      if (noteTimer.current) clearTimeout(noteTimer.current);
    };
  }, [ipc, id]);

  const showNote = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), NOTE_MS);
  }, []);

  const act = useCallback(
    async (action: CardAction) => {
      const res = await ipc.invoke('cards:action', { id, action });
      if (action === 'copy-text' || action === 'copy-csv') showNote(res && res.ok ? kx('cards.copied') : kx('cards.copyFailed'));
      const state = asState(res);
      if (state) setLoad({ kind: 'ready', state });
    },
    [ipc, id, showNote],
  );

  const onEnter = () => {
    lastHover.current = Date.now();
    void ipc.invoke('cards:action', { id, action: 'hover' });
  };
  const onActive = () => {
    const now = Date.now();
    if (now - lastHover.current < HOVER_EVERY_MS) return;
    lastHover.current = now;
    void ipc.invoke('cards:action', { id, action: 'hover' });
  };
  const onLeave = () => {
    lastHover.current = 0;
    void ipc.invoke('cards:action', { id, action: 'leave' });
  };

  if (load.kind !== 'ready') {
    return (
      <div className="nx-acard" data-state={load.kind} role="status">
        <p className="nx-acard-detail">{load.kind === 'loading' ? kx('cards.loading') : load.text}</p>
        {load.kind === 'gone' && (
          <button type="button" className="nx-acard-btn" onClick={() => void ipc.invoke('cards:action', { id, action: 'close' })} aria-label={kx('cards.close')} title={kx('cards.close')}>
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
    );
  }

  const { card, pinned, large, csv, pinFull } = load.state;
  return (
    <section className="nx-acard" data-kind={card.kind} data-large={large ? 'true' : undefined} aria-label={kx('cards.label', { title: card.title })} onMouseEnter={onEnter} onMouseMove={onActive} onPointerDown={onActive} onWheel={onActive} onMouseLeave={onLeave}>
      <header className="nx-acard-head">
        <h1 className="nx-acard-title">{card.title}</h1>
        <div className="nx-acard-tools">
          <button
            type="button"
            className="nx-acard-btn"
            aria-pressed={pinned}
            disabled={!pinned && pinFull}
            onClick={() => void act(pinned ? 'unpin' : 'pin')}
            aria-label={pinned ? kx('cards.unpin') : kx('cards.pin')}
            title={!pinned && pinFull ? kx('cards.pinFull') : pinned ? kx('cards.unpin') : kx('cards.pin')}
          >
            <Icon name="pin" size={16} />
          </button>
          <button type="button" className="nx-acard-btn" onClick={() => void act(large ? 'shrink' : 'enlarge')} aria-label={large ? kx('cards.shrink') : kx('cards.enlarge')} title={large ? kx('cards.shrink') : kx('cards.enlarge')}>
            <Icon name={large ? 'minus' : 'plus'} size={16} />
          </button>
          <button type="button" className="nx-acard-btn" onClick={() => void act('copy-text')} aria-label={kx('cards.copyText')} title={kx('cards.copyText')}>
            <Icon name="copy" size={16} />
          </button>
          {csv && (
            <button type="button" className="nx-acard-btn nx-acard-btn-text" onClick={() => void act('copy-csv')} aria-label={kx('cards.copyCsv')} title={kx('cards.copyCsv')}>
              CSV
            </button>
          )}
          <button type="button" className="nx-acard-btn" onClick={() => void act('close')} aria-label={kx('cards.close')} title={kx('cards.close')}>
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>
      <div className="nx-acard-body">
        <CardBody card={card} />
      </div>
      {(card.note || note) && (
        <footer className="nx-acard-foot">
          {card.note && <span className="nx-acard-detail">{card.note}</span>}
          {note && (
            <span className="nx-acard-note" role="status">
              {note}
            </span>
          )}
        </footer>
      )}
    </section>
  );
}
