import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { readOwnerConfig } from '../../services/ownerConfig';
import { BillingButton } from '../billing/BillingButton';
import { bt } from '../billing/strings';
import { Group, Section } from './ui';

/**
 * Settings → Subscription (the classic tab of that name): a short section whose button opens the
 * licence and payment window. The window reads everything fresh, so nothing is repeated here.
 * On a copy with no way to pay the app hides the button itself, so the card says so instead of
 * standing empty.
 */
export function BillingSection({ ipc, onAccount }: { ipc: IpcClient; onAccount?: () => void }) {
  const [setUp, setSetUp] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void readOwnerConfig(ipc).then((config) => {
      if (alive) setSetUp(config.payment !== null);
    });
    return () => {
      alive = false;
    };
  }, [ipc]);

  return (
    <Section id="nx-set-billing" title={bt('bill.setTitle')} intro={bt('bill.setIntro')}>
      <Group hint={setUp === false ? bt('bill.notSetUpHint') : undefined}>
        {setUp === false && <p className="nx-set-current">{bt('bill.notSetUp')}</p>}
        <BillingButton ipc={ipc} onAccount={onAccount} wide={false} />
      </Group>
    </Section>
  );
}
