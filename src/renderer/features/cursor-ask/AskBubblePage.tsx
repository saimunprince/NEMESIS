import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { BubbleState } from '../area-select/protocol';
import { ax, type AskKey } from '../area-select/strings';
import '../area-select/area.css';

const ERRORS = new Set(['no_window', 'no_answer', 'locked', 'timeout', 'failed', 'lane']);

/** The words for a box error code ('failed' for a code this page does not know). */
export function errorText(code: string): string {
  return ax(`ask.error.${ERRORS.has(code) ? code : 'failed'}` as AskKey);
}

const EMPTY: BubbleState = { mode: 'ask', question: '', answer: '', status: 'idle', error: '', voice: false };

/**
 * Plan R8: the small box beside the mouse (`?mode=ask`, electron/services/cursor-ask.js), also the
 * answer box beside a selected area (R2). Enter sends the question through the normal chat; the
 * answer grows below it. Esc or the close button closes the box. The answer is shown as plain text.
 */
export function AskBubblePage({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<BubbleState>(EMPTY);
  const [text, setText] = useState('');
  const card = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    const off = ipc.on('ask-overlay:update', (next) => {
      if (live) setState({ ...EMPTY, ...next });
    });
    void ipc.invoke('ask-overlay:page', { type: 'ready' }).then((r) => {
      if (live && r && r.ok && 'kind' in r && r.kind === 'bubble') setState({ ...EMPTY, ...r.state });
    });
    input.current?.focus();
    return () => {
      live = false;
      off();
    };
  }, [ipc]);

  const close = useCallback(() => void ipc.invoke('ask-overlay:page', { type: 'close' }), [ipc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  // The window grows with the answer (main keeps it beside the pointer, on the screen, and below
  // its own largest size; past that the answer scrolls).
  const asked = state.status !== 'idle';
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const answer = el.querySelector<HTMLElement>('.nx-askb-a');
    const extra = answer ? Math.max(0, answer.scrollHeight - answer.clientHeight) : 0;
    const height = Math.ceil(el.offsetHeight + extra + 12);
    if (height > 12) void ipc.invoke('ask-overlay:page', { type: 'size', height });
  }, [ipc, asked, state.answer, state.status, state.error]);

  const send = async () => {
    const words = text.trim();
    if (!words) return;
    setText('');
    const r = await ipc.invoke('ask-overlay:page', { type: 'ask', text: words });
    if (r && !r.ok && r.code !== 'empty') setState((s) => ({ ...s, question: words, status: 'error', error: r.code }));
  };

  const working = state.status === 'waiting' || state.status === 'answering';
  return (
    <div className="nx-askb" ref={card}>
      <div className="nx-askb-head">
        <span>{state.mode === 'area' ? ax('ask.areaTitle') : ''}</span>
        <button type="button" className="nx-askb-x" aria-label={ax('ask.close')} title={ax('ask.close')} onClick={close}>
          ×
        </button>
      </div>
      {state.question && <p className="nx-askb-q">{state.question}</p>}
      {state.voice && !state.question && state.status === 'waiting' && <p className="nx-askb-status">{ax('ask.aloud')}</p>}
      {state.answer && (
        <div className="nx-askb-a" aria-live="polite">
          {state.answer}
        </div>
      )}
      {state.status === 'waiting' && !state.answer && !(state.voice && !state.question) && (
        <p className="nx-askb-status" role="status">
          {ax('ask.waiting')}
        </p>
      )}
      {state.status === 'error' && (
        <p className="nx-askb-status" data-kind="error" role="alert">
          {errorText(state.error)}
        </p>
      )}
      <form
        className="nx-askb-row"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          ref={input}
          className="nx-askb-input"
          value={text}
          maxLength={2000}
          placeholder={ax('ask.placeholder')}
          aria-label={ax('ask.placeholder')}
          onChange={(e) => setText(e.target.value)}
          disabled={working}
        />
        <button type="submit" className="nx-btn nx-btn-small nx-btn-primary" disabled={working || !text.trim()}>
          {ax('ask.send')}
        </button>
      </form>
      {!asked && <p className="nx-askb-keys">{ax('ask.keys')}</p>}
    </div>
  );
}
