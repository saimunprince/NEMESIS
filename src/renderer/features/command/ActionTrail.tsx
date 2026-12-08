import { t } from '../../i18n';
import type { TurnStep } from '../../state/turnSteps';

export const TRAIL_ROWS = 7;

/**
 * Right wing while Jarvis works the screen or the browser: the turn's real tool calls, newest
 * last, each with where it acts and how it ended. Older steps are counted, not listed.
 */
export function ActionTrail({ steps }: { steps: readonly TurnStep[] }) {
  const shown = steps.slice(-TRAIL_ROWS);
  const first = steps.length - shown.length;
  return (
    <aside className="nx-wing nx-wing-right nx-trail" aria-label={t('trail.title')}>
      <h3 className="nx-wing-title">{t('trail.title')}</h3>
      <p className="nx-wing-note">{t('trail.count', { n: steps.length })}</p>
      <ol className="nx-trail-list" start={first + 1}>
        {shown.map((step, i) => (
          <li key={step.id} className="nx-trail-step" data-state={step.live ? 'live' : step.ok === false ? 'failed' : 'done'}>
            <span className="nx-trail-n">{first + i + 1}</span>
            <span className="nx-trail-body">
              <span className="nx-trail-label">{step.label}</span>
              {step.target && <span className="nx-trail-target">{step.target}</span>}
            </span>
            <span className="nx-trail-end">
              {step.live ? t('trail.running') : step.ok === false ? t('trail.failed') : typeof step.ms === 'number' ? t('trail.ms', { n: step.ms < 1000 ? `${Math.round(step.ms)} ms` : `${(step.ms / 1000).toFixed(1)} s` }) : t('trail.done')}
            </span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
