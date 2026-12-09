import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useDocIndexBusy } from '../../services/docIndex';
import { dx } from './strings';

/**
 * Privacy strip: "Reading documents" for exactly as long as the document index reads the user's
 * files, and "Documents → host" while their text goes to an embedding server on another computer
 * (only after the user allowed that address). Nothing is shown when nothing runs.
 */
export function DocIndexFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const busy = useDocIndexBusy(ipc);
  if (!busy.reading) return null;
  const sending = busy.sending;
  return (
    <span
      className="nx-flag"
      data-on="true"
      data-tone="warn"
      title={sending ? dx('mydocs.flagSendingHint', { host: sending }) : dx('mydocs.flagHint')}
    >
      <span className="nx-flag-dot" aria-hidden="true" />
      {sending ? dx('mydocs.flagSending', { host: sending }) : dx('mydocs.flag')}
    </span>
  );
}
