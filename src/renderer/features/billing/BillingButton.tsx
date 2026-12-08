import { useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Icon } from '../../components/Icon';
import { BillingPanel } from './BillingPanel';
import { bt } from './strings';
import '../../styles/billing.css';

export interface BillingButtonProps {
  ipc: IpcClient;
  /**
   * Given: the button only calls this, and the host shows <BillingPanel> itself. Use it wherever
   * the button's own parent may go away while the window is open (the profile panel closes on a
   * click outside it). Left out: the button opens and owns the window.
   */
  onOpen?: () => void;
  /** Open Settings → Account, for the window this button owns. */
  onAccount?: () => void;
  wide?: boolean;
}

/** "Manage Billing": opens the licence and payment window. */
export function BillingButton({ ipc, onOpen, onAccount, wide = true }: BillingButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`nx-btn nx-bill-btn${wide ? ' nx-btn-wide' : ''}`} data-tour="billing" aria-haspopup="dialog" onClick={() => (onOpen ? onOpen() : setOpen(true))}>
        <Icon name="lock" size={15} />
        <span>{bt('bill.button')}</span>
      </button>
      {open && !onOpen && (
        <BillingPanel
          ipc={ipc}
          onClose={() => setOpen(false)}
          onAccount={
            onAccount &&
            (() => {
              setOpen(false);
              onAccount();
            })
          }
        />
      )}
    </>
  );
}
