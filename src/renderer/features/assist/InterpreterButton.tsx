import { useEffect, useRef, useState } from 'react';
import { switchInterpreter, useInterpreter, type InterpreterProblem } from '../../services/interpreter';
import { ax, type AssistKey } from './strings';
import '../../styles/assist.css';

const PROBLEM: Record<Exclude<InterpreterProblem, ''>, AssistKey> = {
  locked: 'interp.err.locked',
  mic: 'interp.err.mic',
  offline: 'interp.err.offline',
  ptt: 'interp.err.ptt',
  no_translator: 'interp.err.no_translator',
  classic: 'interp.err.classic',
  failed: 'interp.err.failed',
};

/**
 * The home screen's interpreter switch (next to the microphone). Pressed = interpreting; the
 * microphone opens with it and the privacy strip shows "Interpreter on" for as long as it is on.
 * Why it did not start is said right under it for a few seconds.
 */
export function InterpreterButton({ disabled = false }: { disabled?: boolean }) {
  const { on, busy } = useInterpreter();
  const [note, setNote] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const press = async () => {
    const result = await switchInterpreter(!on);
    if (!result.ok && result.problem) {
      setNote(ax(PROBLEM[result.problem as Exclude<InterpreterProblem, ''>] ?? 'interp.err.failed'));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setNote(''), 6000);
    } else setNote('');
  };

  const label = busy ? ax('interp.busy') : on ? ax('interp.stopHint') : ax('interp.startHint');
  return (
    <span className="nx-interp-wrap">
      <button
        type="button"
        className="nx-rb nx-rb-interp"
        data-on={on ? 'true' : undefined}
        aria-pressed={on}
        aria-label={label}
        title={label}
        disabled={busy || (disabled && !on)}
        onClick={() => void press()}
      >
        <span className="nx-interp-glyph" aria-hidden="true">
          অ<span>A</span>
        </span>
      </button>
      {note && (
        <span className="nx-interp-note" role="status">
          {note}
        </span>
      )}
    </span>
  );
}
