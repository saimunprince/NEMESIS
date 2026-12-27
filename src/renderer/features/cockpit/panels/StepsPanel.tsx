import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck, type CockpitKey } from '../strings';
import type { Slot } from './slot';

export type StepState = 'done' | 'now' | 'halt' | 'wait';
export type StepsStatus = 'working' | 'done' | 'halted' | 'stopped';

const HEAD: Record<StepsStatus, CockpitKey> = { working: 'stepsWorking', done: 'stepsDone', halted: 'stepsHalted', stopped: 'stepsStopped' };
const WORD: Record<StepState, CockpitKey> = { done: 'stepDone', now: 'stepNow', halt: 'stepHalt', wait: 'stepWait' };

/** How long a finished or failed task stays before it closes by itself, in seconds (plan row U30). */
export const stepsStay = (status: StepsStatus): number | null => (status === 'done' ? 6 : status === 'halted' || status === 'stopped' ? 14 : null);

/**
 * Steps (plan row U33): what is being worked on, row by row. A filled dot for a finished step, a
 * turning arc for the current one, an amber ring where it stopped, a hollow ring for what waits.
 * "Done" is shown only when the caller says the result was checked.
 */
export function StepsPanel({ status, steps, ...slot }: Slot & { status: StepsStatus; steps: { text: string; state: StepState }[] }) {
  const title = ck(HEAD[status]);
  return (
    <Panel title={title} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      <ol className="ck-steps" data-status={status}>
        {steps.map((step, i) => (
          <li key={i} data-state={step.state} {...arrive(0.14 + Math.min(i, 8) * 0.05, 'ck-step')}>
            <span className="ck-step-mark" aria-hidden="true" />
            <span className="ck-step-text">{step.text}</span>
            <span className="nx-visually-hidden"> ({ck(WORD[step.state])})</span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
