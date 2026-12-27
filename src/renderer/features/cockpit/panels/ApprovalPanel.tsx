import { language } from '../../../i18n';
import { GlassButton } from '../../../components/cockpit/GlassButton';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

interface Props extends Omit<Slot, 'onClose'> {
  question: string;
  detail?: string;
  onApprove: () => void;
  onDecline: () => void;
  /** The buttons are not ready yet (the question must be readable first). */
  waiting?: boolean;
}

/**
 * Approval (plan row U32): the question, what exactly would happen, Approve and Decline. It has no
 * close mark: it stays until it is answered. Only a click or a key answers it; a spoken yes never
 * counts (owner's decision D16).
 */
export function ApprovalPanel({ question, detail, onApprove, onDecline, waiting = false, ...slot }: Props) {
  const title = ck('approvalTitle');
  return (
    <Panel title={title} closeLabel="" lang={language()} {...slot}>
      <div className="ck-approval" role="alertdialog" aria-label={title} aria-describedby={undefined}>
        <p className="ck-approval-question">{question}</p>
        {detail && <p className="ck-approval-detail">{detail}</p>}
        <div {...arrive(0.3, 'ck-approval-actions')}>
          <GlassButton tone="good" disabled={waiting} onClick={onApprove}>
            {ck('approve')}
          </GlassButton>
          <GlassButton disabled={waiting} onClick={onDecline}>
            {ck('decline')}
          </GlassButton>
        </div>
        <p {...arrive(0.36, 'ck-hint')}>{ck('approvalHow')}</p>
      </div>
    </Panel>
  );
}
