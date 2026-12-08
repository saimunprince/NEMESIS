import { useId } from 'react';
import { t } from '../../i18n';
import type { MessageKey } from '../../i18n';
import { cameraInUse, type Gesture } from './gesture';
import '../../styles/gesture.css';

/** The switch's strings are added to the tables by their keeper; until then the key is not in the type. */
const tx = (key: string) => t(key as MessageKey);

/** What the switch says beside itself: always the main process's real state. */
export function gestureLabel(g: Gesture): string {
  if (g.missing) return tx('gesture.unavailable');
  if (!g.state) return tx('gesture.checking');
  if (g.state.phase === 'off') return t('gesture.off');
  if (g.state.phase === 'starting') return t('gesture.starting');
  return tx('gesture.onCamera');
}

/**
 * Hand-gesture control, switched from the Visual Hub's header. On starts the camera and the
 * pointer ring (the main process's own window); off, lock, sleep or Ctrl + Alt + G stop it.
 */
export function GestureSwitch({ gesture }: { gesture: Gesture }) {
  const on = cameraInUse(gesture.state);
  const phaseId = useId();
  const phase = gesture.missing ? 'missing' : (gesture.state?.phase ?? 'checking');
  return (
    <span className="nx-gesture-switch" data-phase={phase} title={t('gesture.safety')}>
      <label className="nx-gesture-label">
        <span className="nx-micro">{tx('gesture.switch')}</span>
        <span className="nx-switch">
          <input type="checkbox" role="switch" aria-describedby={phaseId} checked={on} disabled={gesture.busy || gesture.missing || !gesture.state} onChange={(e) => void gesture.set(e.target.checked)} />
          <span className="nx-switch-track" aria-hidden="true" />
        </span>
      </label>
      <span className="nx-gesture-phase" id={phaseId}>
        {gestureLabel(gesture)}
      </span>
    </span>
  );
}

/** Why it is off when the user did not switch it off: the service's own words, or no answer. */
export function GestureProblem({ gesture }: { gesture: Gesture }) {
  const text = gesture.asked ? t('gesture.failed') : (gesture.state?.error ?? '');
  if (!text) return null;
  return (
    <p className="nx-gesture-problem" role="alert">
      {text}
    </p>
  );
}
