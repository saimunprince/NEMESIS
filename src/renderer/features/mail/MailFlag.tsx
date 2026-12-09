import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { useEffect } from 'react';
import { onMailEvent, useMailBusy } from '../../services/mailCalendar';
import { noteNudge } from '../../services/proactive';
import { mx } from './strings';

/**
 * Privacy strip: "Reading mail" / "Reading calendar" for exactly as long as the main process is
 * reading the user's mailbox or calendar at Google or Microsoft (mail-calendar:event 'busy').
 * Nothing is shown when nothing is being read. Background mail checks (VIP senders, reply checks)
 * read through the same service, so they show here too while they run.
 */
export function MailFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const busy = useMailBusy(ipc);
  // A VIP alert is something Jarvis brought up on its own: "stop telling me that" (quiet_mode
  // not_helpful) can then silence that kind (nudge learning, 'mail:vip').
  useEffect(() => onMailEvent(ipc, (e) => {
    if (e.type === 'nudge') noteNudge(e.kind, e.text);
  }), [ipc]);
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
