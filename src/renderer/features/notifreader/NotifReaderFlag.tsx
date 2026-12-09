import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useNotifReading } from '../../services/notifReader';
import { nrText } from './strings';

/**
 * Privacy strip: "Reading notifications" while main reads the Windows notification centre (B10),
 * and for a few seconds after (a read takes milliseconds; the flag must be seen to mean anything).
 * Nothing is shown when nothing was read.
 */
export function NotifReaderFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const reading = useNotifReading(ipc);
  if (!reading) return null;
  return (
    <span className="nx-flag" data-on="true" data-tone="warn" title={nrText('nr.flagHint')}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {nrText('nr.flag')}
    </span>
  );
}
