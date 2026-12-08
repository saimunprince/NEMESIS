import { t } from '../../i18n';
import type { Subsystems } from '../../state/coreState';
import { providerName, type Brain, type Loadable } from '../../hooks/useDashboard';
import type { TaskSummary } from '../../types/ipc';
import { processingPlace } from './logic';
import type { MessageKey } from '../../i18n';

const ENGINE: Record<Subsystems['engine'], MessageKey> = { unknown: 'status.unknown', stopped: 'status.stopped', starting: 'status.starting', ready: 'status.ready', error: 'status.error' };
const LINE: Record<Subsystems['line'], MessageKey> = { offline: 'status.offline', starting: 'status.connecting', connecting: 'status.connecting', online: 'status.online', error: 'status.lineError' };
const engineTone = (s: Subsystems['engine']) => (s === 'ready' ? 'good' : s === 'starting' ? 'busy' : s === 'error' ? 'bad' : 'idle');
const lineTone = (s: Subsystems['line']) => (s === 'online' ? 'good' : s === 'error' ? 'bad' : s === 'offline' ? 'idle' : 'busy');

function Line({ label, value, tone, title }: { label: string; value: string; tone?: 'good' | 'busy' | 'bad' | 'warn' | 'idle'; title?: string }) {
  return (
    <div className="nx-wing-line" data-tone={tone} title={title}>
      <span className="nx-gauge-label">{label}</span>
      <span className="nx-wing-value" data-none={tone === 'idle' ? 'true' : undefined}>
        {value}
      </span>
    </div>
  );
}

interface Props {
  sub: Subsystems;
  brain: Loadable<Brain>;
  tasks: Loadable<TaskSummary[]>;
  wakeWord: boolean | null;
}

/** Right wing: what the intelligence is doing. Every line is a real subsystem state. */
export function IntelligenceAwareness({ sub, brain, tasks, wakeWord }: Props) {
  const ready = brain.status === 'ready' ? brain.value : null;
  const model = ready ? ready.model.replace(/:latest$/, '') : '';
  const place = processingPlace(ready?.provider);
  const running = tasks.status === 'ready' ? tasks.value : null;
  const tool = sub.tools[sub.tools.length - 1];
  return (
    <aside className="nx-wing nx-wing-right" aria-label={t('cmd.intel')}>
      <h3 className="nx-wing-title">{t('cmd.intel')}</h3>
      <Line label={t('status.engine')} value={t(ENGINE[sub.engine])} tone={engineTone(sub.engine)} />
      <Line label={t('status.line')} value={t(LINE[sub.line])} tone={lineTone(sub.line)} />
      <Line
        label={t('cmd.model')}
        value={ready ? `${providerName(ready.provider)}${model ? ` · ${model}` : ''}` : brain.status === 'loading' ? '…' : t('stage.brainUnknown')}
        tone={ready ? undefined : 'idle'}
        title={ready ? `${providerName(ready.provider)} ${ready.model}`.trim() : undefined}
      />
      <Line label={t('cmd.processing')} value={place === 'local' ? t('cmd.local') : place === 'cloud' ? t('cmd.cloud') : t('cmd.unavailable')} tone={place === 'local' ? 'good' : place === 'cloud' ? 'warn' : 'idle'} title={place === 'cloud' ? t('cmd.cloudHint') : place === 'local' ? t('cmd.localHint') : undefined} />
      <Line label={t('cmd.brain')} value={sub.brain === 'thinking' ? t('cmd.requestOpen') : t('cmd.atRest')} tone={sub.brain === 'thinking' ? 'busy' : 'idle'} />
      <Line label={t('cmd.tool')} value={tool || t('cmd.none')} tone={tool ? 'busy' : 'idle'} title={sub.tools.length > 1 ? sub.tools.join('\n') : undefined} />
      <Line label={t('cmd.memory')} value={sub.memory ? t('cmd.memoryActive') : t('cmd.atRest')} tone={sub.memory ? 'busy' : 'idle'} />
      <Line label={t('cmd.vision')} value={sub.vision ? t('cmd.visionActive') : t('cmd.atRest')} tone={sub.vision ? 'warn' : 'idle'} />
      <Line
        label={t('cmd.tasks')}
        value={running === null ? t('cmd.unavailable') : running.length ? t('cmd.tasksRunning', { n: running.length }) : t('cmd.none')}
        tone={running && running.length ? 'busy' : 'idle'}
        title={running && running.length ? running.map((task) => `${task.agent}: ${task.goal}`).join('\n') : undefined}
      />
      <Line label={t('cmd.approvals')} value={sub.approvals ? t('cmd.approvalsWaiting', { n: sub.approvals }) : t('cmd.none')} tone={sub.approvals ? 'warn' : 'idle'} />
      <Line label={t('cmd.wake')} value={wakeWord === null ? t('cmd.unavailable') : wakeWord ? t('cmd.on') : t('cmd.off')} tone={wakeWord ? 'good' : 'idle'} />
    </aside>
  );
}
