import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { endQuiet, useProactive } from '../../services/proactive';
import { Icon } from '../../components/Icon';
import { hhmm, pt } from './strings';
import '../../styles/proactive.css';

/**
 * The top bar's "Quiet until 21:30" pill, shown only while the user's timed quiet ("be quiet",
 * "chup thako") is on, with End now. It disappears by itself when the time is up.
 */
export function QuietIndicator({ ipc }: { ipc: IpcClient }) {
  const state = useProactive(ipc);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hush = state?.quiet?.hush ?? null;
  const on = Boolean(hush && hush.until > now);

  // Re-read the clock each 20 s while it shows, so it goes away on time without the main process.
  useEffect(() => {
    if (!hush) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, [hush]);

  if (!on || !hush) return null;
  const time = hhmm(hush.until);

  const end = async () => {
    setBusy(true);
    setError('');
    const res = await endQuiet(ipc);
    setBusy(false);
    if (!res.ok) setError(res.code === 'locked' ? pt('pro.quiet.locked') : pt('pro.quiet.failed'));
  };

  return (
    <div className="nx-quiet-pill" role="status" title={pt('pro.quiet.pillHint', { time })}>
      <Icon name="micOff" size={13} />
      <span className="nx-quiet-pill-text">{pt('pro.quiet.pill', { time })}</span>
      <button type="button" className="nx-quiet-pill-end" onClick={() => void end()} disabled={busy} title={pt('pro.quiet.endHint')}>
        {pt('pro.quiet.end')}
      </button>
      {error && (
        <span className="nx-quiet-pill-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
