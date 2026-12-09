import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useHomeBusy } from '../../services/homeAssistant';
import { hx } from './strings';

/**
 * Privacy strip: "Smart home" for exactly as long as the main process is talking to the user's
 * Home Assistant (home:event 'busy'): reading devices or switching one. Nothing is shown otherwise.
 */
export function HomeFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const busy = useHomeBusy(ipc);
  if (!busy) return null;
  return (
    <span className="nx-flag" data-on="true" data-tone="warn" title={hx('shome.flagHint')}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {hx('shome.flag')}
    </span>
  );
}
