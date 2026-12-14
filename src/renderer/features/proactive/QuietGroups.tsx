import { useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { allowKind, endQuiet, startQuiet, useProactive } from '../../services/proactive';
import { language } from '../../i18n';
import { Group, Loading } from '../settings/ui';
import { kindLabel, pt, quietSentence } from './strings';
import '../../styles/proactive.css';

const day = (ms: number) => new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { day: 'numeric', month: 'short' }).format(new Date(ms));

/**
 * Settings → Notifications: "Quiet for a while" (what the timed quiet is doing now, in Jarvis's own
 * words, with 1 h / 6 h / End now) and "Suggestions you turned down" (each silenced kind, until when,
 * Allow again).
 */
export function QuietGroups({ ipc }: { ipc: IpcClient }) {
  const state = useProactive(ipc);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const run = async (key: string, fn: () => Promise<{ ok: boolean; code?: string }>, failKey: 'pro.quiet.failed' | 'pro.sil.failed') => {
    setBusy(key);
    setError('');
    const res = await fn();
    setBusy('');
    if (!res.ok) setError(res.code === 'locked' ? pt('pro.quiet.locked') : pt(failKey));
  };

  const hushOn = Boolean(state?.quiet?.hush);
  return (
    <>
      <Group title={pt('pro.quiet.title')} hint={pt('pro.quiet.hint')}>
        {!state && <Loading what={pt('pro.quiet.title')} />}
        {state && !state.quiet && <p className="nx-set-empty">{pt('pro.quiet.unknown')}</p>}
        {state?.quiet && (
          <p className="nx-pro-quiet-now" data-quiet={state.quiet.quiet ? 'on' : 'off'}>
            {quietSentence(state.quiet)}
          </p>
        )}
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn nx-btn-small" disabled={Boolean(busy)} onClick={() => void run('1', () => startQuiet(ipc, { hours: 1 }), 'pro.quiet.failed')}>
            {pt('pro.quiet.for1')}
          </button>
          <button type="button" className="nx-btn nx-btn-small" disabled={Boolean(busy)} onClick={() => void run('6', () => startQuiet(ipc, { hours: 6 }), 'pro.quiet.failed')}>
            {pt('pro.quiet.for6')}
          </button>
          {hushOn && (
            <button type="button" className="nx-btn nx-btn-small" disabled={Boolean(busy)} onClick={() => void run('end', () => endQuiet(ipc), 'pro.quiet.failed')} title={pt('pro.quiet.endHint')}>
              {pt('pro.quiet.end')}
            </button>
          )}
        </div>
      </Group>
      <Group title={pt('pro.sil.title')} hint={pt('pro.sil.hint')}>
        {state && state.silenced.length === 0 && <p className="nx-set-empty">{pt('pro.sil.none')}</p>}
        {state && state.silenced.length > 0 && (
          <ul className="nx-remind-list nx-pro-list">
            {state.silenced.map((s) => (
              <li key={s.kind} className="nx-remind nx-pro-item">
                <span className="nx-remind-text">{kindLabel(s.kind)}</span>
                <span className="nx-micro nx-pro-when">{pt('pro.sil.until', { date: day(s.until) })}</span>
                <button type="button" className="nx-btn nx-btn-small nx-pro-action" disabled={Boolean(busy)} onClick={() => void run(s.kind, () => allowKind(ipc, s.kind), 'pro.sil.failed')}>
                  {pt('pro.sil.allow')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="nx-pro-error" role="alert">
            {error}
          </p>
        )}
      </Group>
    </>
  );
}
