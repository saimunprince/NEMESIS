import { switchInterpreter, useInterpreter } from '../../services/interpreter';
import { ax } from './strings';
import '../../styles/assist.css';

/**
 * The privacy strip's "Interpreter on" flag: shown for exactly as long as the engine interprets
 * (services/interpreter.ts follows the engine), with its own Stop. The microphone flag stays on
 * beside it the whole time — the interpreter cannot run without the microphone.
 */
export function InterpreterFlag() {
  const { on, busy } = useInterpreter();
  if (!on) return null;
  return (
    <span className="nx-flag nx-flag-interp" data-on="true" data-tone="live" title={ax('interp.flagHint')}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {ax('interp.flag')}
      <button type="button" className="nx-flag-interp-stop" disabled={busy} onClick={() => void switchInterpreter(false)} aria-label={ax('interp.stopHint')} title={ax('interp.stopHint')}>
        ×
      </button>
    </span>
  );
}
