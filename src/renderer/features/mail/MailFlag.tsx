import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useMailBusy } from '../../services/mailCalendar';
import { mx } from './strings';

/**
 * Privacy strip: "Reading mail" / "Reading calendar" for exactly as long as the main process is
 * reading the user's mailbox or calendar at Google or Microsoft (mail-calendar:event 'busy').
 * Nothing is shown when nothing is being read.
 */
export function MailFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const busy = useMailBusy(ipc);
  return (
    <>
      {busy.mail && <BusyFlag label={mx('mail.flagMail')} />}
      {busy.calendar && <BusyFlag label={mx('mail.flagCalendar')} />}
    </>
  );
}

function BusyFlag({ label }: { label: string }) {
  return (
    <span className="nx-flag" data-on="true" data-tone="warn" title={mx('mail.flagHint')}>
      <span className="nx-flag-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
