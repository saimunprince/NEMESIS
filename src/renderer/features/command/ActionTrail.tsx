import { t } from '../../i18n';
import type { TurnStep } from '../../state/turnSteps';
import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useScreenRefusals } from './screenRefusals';

export const TRAIL_ROWS = 7;

/**
 * Right wing while Jarvis works the screen or the browser: the turn's real tool calls, newest
 * last, each with where it acts and how it ended. Older steps are counted, not listed. A step a
 * check refused before it acted (the engine's `voice-beta:screen`) says so, with the reason.
 */
export function ActionTrail({ steps, ipc }: { steps: readonly TurnStep[]; ipc?: IpcClient }) {
  const refusals = useScreenRefusals(ipc ?? sharedIpc(), steps);
  const shown = steps.slice(-TRAIL_ROWS);
  const first = steps.length - shown.length;
  return (
    <aside className="nx-wing nx-wing-right nx-trail" aria-label={t('trail.title')}>
      <h3 className="nx-wing-title">{t('trail.title')}</h3>
      <p className="nx-wing-note">{t('trail.count', { n: steps.length })}</p>
      <ol className="nx-trail-list" start={first + 1}>
        {shown.map((step, i) => {
          const refused = step.live ? undefined : refusals.get(step.id);
          return (
            <li key={step.id} className="nx-trail-step" data-state={step.live ? 'live' : refused || step.ok === false ? 'failed' : 'done'}>
              <span className="nx-trail-n">{first + i + 1}</span>
              <span className="nx-trail-body">
                <span className="nx-trail-label">{step.label}</span>
                {step.target && <span className="nx-trail-target">{step.target}</span>}
                {refused?.reason && <span className="nx-trail-target" title={refused.reason}>{refused.reason}</span>}
              </span>
              <span className="nx-trail-end">
                {step.live ? t('trail.running') : refused ? t(refused.partly ? 'trail.partly' : 'trail.refused') : step.ok === false ? t('trail.failed') : typeof step.ms === 'number' ? t('trail.ms', { n: step.ms < 1000 ? `${Math.round(step.ms)} ms` : `${(step.ms / 1000).toFixed(1)} s` }) : t('trail.done')}
              </span>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
