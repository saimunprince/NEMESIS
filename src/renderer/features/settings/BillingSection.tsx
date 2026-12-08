import type { IpcClient } from '../../services/ipc';
import { BillingButton } from '../billing/BillingButton';
import { bt } from '../billing/strings';
import { Group, Section } from './ui';

/**
 * Settings → Subscription (the classic tab of that name): a short section whose button opens the
 * licence and payment window. The window reads everything fresh, so nothing is repeated here.
 */
export function BillingSection({ ipc, onAccount }: { ipc: IpcClient; onAccount?: () => void }) {
  return (
    <Section id="nx-set-billing" title={bt('bill.setTitle')} intro={bt('bill.setIntro')}>
      <Group>
        <BillingButton ipc={ipc} onAccount={onAccount} wide={false} />
      </Group>
    </Section>
  );
}
