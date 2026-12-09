import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useConnectorsBusy } from '../../services/connectors';
import { cx } from './strings';

/**
 * Privacy strip: "Using <connector>" for exactly as long as Jarvis is talking to a connector on
 * another computer (a server by URL that is not this PC): the request and the text in it leave the
 * PC. Nothing is shown when no remote connector is working.
 */
export function ConnectorFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const busy = useConnectorsBusy(ipc).filter((c) => c.remote);
  return (
    <>
      {busy.map((c) => (
        <span key={c.id} className="nx-flag" data-on="true" data-tone="warn" title={cx('conn.flagHint', { name: c.name, host: c.host })}>
          <span className="nx-flag-dot" aria-hidden="true" />
          {cx('conn.flag', { name: c.name })}
        </span>
      ))}
    </>
  );
}
