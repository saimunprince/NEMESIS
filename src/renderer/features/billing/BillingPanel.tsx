import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { language, t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { prepareProof, readClaim, readLicence, submitClaim, type Claim, type ClaimStatus, type Licence, type ProofImage, type ProofResult } from '../../services/billing';
import { readOwnerConfig, type OwnerConfig, type PaymentMethod } from '../../services/ownerConfig';
import { Dialog } from '../../components/Dialog';
import { Icon } from '../../components/Icon';
import { bt, type BillKey } from './strings';
import '../../styles/billing.css';

export interface BillingPanelProps {
  ipc: IpcClient;
  onClose: () => void;
  /** Open Settings → Account (to sign in). Left out, the sign-in line has no button. */
  onAccount?: () => void;
  /** Tests replace how a chosen picture is made ready. */
  prepare?: (file: File) => Promise<ProofResult>;
}

interface Loaded {
  owner: OwnerConfig;
  licence: Licence;
  claim: ClaimStatus;
}

const PROOF_WHY: Record<'not-image' | 'too-large' | 'unreadable', BillKey> = {
  'not-image': 'bill.proofNotImage',
  'too-large': 'bill.proofTooLarge',
  unreadable: 'bill.proofUnreadable',
};

/** A server time as the user's own date and time; '' when it cannot be read. */
function when(iso: string): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
}

/**
 * Billing: the licence this PC and account really have, the owner's own payment details, and the
 * payment screenshot (sent, waiting, approved or not accepted). Every line is an answer from the
 * app; where the app gave none, it says so.
 */
export function BillingPanel({ ipc, onClose, onAccount, prepare }: BillingPanelProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState('');
  const live = useRef(true);

  const load = useCallback(async () => {
    const [owner, licence, claim] = await Promise.all([readOwnerConfig(ipc), readLicence(ipc), readClaim(ipc)]);
    if (live.current) setData({ owner, licence, claim });
  }, [ipc]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  const refresh = async () => {
    setBusy(true);
    await load();
    if (live.current) setBusy(false);
  };

  const payment = data?.owner.payment ?? null;
  const owned = data?.licence.kind === 'bought';
  const claim = data?.claim.kind === 'ready' ? data.claim.claim : null;
  const buying = payment && !owned ? payment.methods : [];
  const method = buying.find((m) => m.id === picked) ?? buying[0] ?? null;

  return (
    <Dialog titleId="nx-bill-title" title={bt('bill.title')} kicker={bt('bill.kicker')} className="nx-bill" locked={busy} onClose={onClose}>
      {!data && (
        <p className="nx-dlg-note" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {bt('bill.loading')}
        </p>
      )}
      {data && (
        <>
          <LicenceCard licence={data.licence} />
          {!payment && (
            <div className="nx-dlg-empty" role="status">
              <strong>{bt('bill.notSetUp')}</strong>
              {bt('bill.notSetUpHint')}
            </div>
          )}
          {payment && method && <Payment methods={buying} method={method} notice={payment.notice} onPick={setPicked} />}
          {(method || claim) && (
            <ClaimCard
              ipc={ipc}
              status={data.claim}
              method={method}
              onAccount={onAccount}
              prepare={prepare}
              onBusy={setBusy}
              onClaim={(next) => {
                setData((d) => (d ? { ...d, claim: { kind: 'ready', claim: next } } : d));
                if (next.status === 'approved') void load();
              }}
              onSignIn={() => setData((d) => (d ? { ...d, claim: { kind: 'sign-in' } } : d))}
              onRetry={() => void refresh()}
            />
          )}
          <div className="nx-dlg-foot">
            <span />
            <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void refresh()}>
              <Icon name="refresh" size={14} />
              {t('common.refresh')}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function LicenceCard({ licence }: { licence: Licence }) {
  const devices = licence.kind === 'bought' || licence.kind === 'device-limit' ? licence.devices : null;
  const email = licence.kind === 'bought' || licence.kind === 'device-limit' || licence.kind === 'needed' ? licence.email : '';
  const line =
    licence.kind === 'bought'
      ? licence.licenceKind
        ? bt('bill.licBought', { kind: licence.licenceKind })
        : bt('bill.licBoughtPlain')
      : licence.kind === 'device-limit'
        ? devices
          ? bt('bill.licDeviceLimit', { max: devices.max })
          : bt('bill.licDeviceLimitPlain')
        : licence.kind === 'needed'
          ? bt('bill.licNeeded')
          : licence.kind === 'free'
            ? bt('bill.licFree')
            : bt('bill.licUnknown');
  return (
    <section className="nx-bill-card" data-licence={licence.kind} aria-labelledby="nx-bill-lic">
      <h3 id="nx-bill-lic" className="nx-micro">
        {bt('bill.licTitle')}
      </h3>
      <p className="nx-bill-state">
        {licence.kind === 'bought' && <Icon name="check" size={15} />}
        {(licence.kind === 'device-limit' || licence.kind === 'needed' || licence.kind === 'unknown') && <Icon name="alert" size={15} />}
        <span>{line}</span>
      </p>
      {email && <p className="nx-dlg-note">{bt('bill.licAccount', { email })}</p>}
      {licence.kind === 'bought' && devices && <p className="nx-dlg-note">{bt('bill.licDevices', devices)}</p>}
    </section>
  );
}

function CopyButton({ what, value }: { what: string; value: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
    } catch {
      setDone(false);
    }
  };
  return (
    <>
      <button type="button" className="nx-btn nx-btn-small" aria-label={bt('bill.copyOf', { what })} onClick={() => void copy()}>
        {done ? bt('bill.copied') : bt('bill.copy')}
      </button>
      {/* A screen reader does not hear the new word inside a named button; it hears this. */}
      <span className="nx-visually-hidden" role="status">
        {done ? bt('bill.copied') : ''}
      </span>
    </>
  );
}

/** The owner's own payment details: the method, the amount and the lines to pay to. */
function Payment({ methods, method, notice, onPick }: { methods: PaymentMethod[]; method: PaymentMethod; notice: string; onPick: (id: string) => void }) {
  const name = useId();
  return (
    <section className="nx-bill-card" aria-labelledby="nx-bill-pay">
      <h3 id="nx-bill-pay" className="nx-micro">
        {bt('bill.payTitle')}
      </h3>
      {methods.length > 1 && (
        <fieldset className="nx-set-seg-wrap nx-bill-methods">
          <legend className="nx-set-label">{bt('bill.method')}</legend>
          <div className="nx-set-seg">
            {methods.map((m) => (
              <label key={m.id} className="nx-set-seg-item" data-on={m.id === method.id ? 'true' : undefined}>
                <input type="radio" name={name} value={m.id} checked={m.id === method.id} onChange={() => onPick(m.id)} />
                <span>{m.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <dl className="nx-bill-lines" data-method={method.id}>
        {methods.length === 1 && (
          <div>
            <dt>{bt('bill.method')}</dt>
            <dd>{method.label}</dd>
          </div>
        )}
        <div>
          <dt>{bt('bill.amount')}</dt>
          <dd className="nx-bill-amount">{method.total}</dd>
        </div>
        {method.fields.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd data-mono={f.mono ? 'true' : undefined}>
              <span>{f.value}</span>
              {f.copyId && <CopyButton key={`${method.id}-${f.copyId}`} what={f.label} value={f.value} />}
            </dd>
          </div>
        ))}
      </dl>
      {notice && <p className="nx-bill-notice">{notice}</p>}
      <p className="nx-dlg-note">{bt('bill.outside')}</p>
    </section>
  );
}

function ClaimView({ claim }: { claim: Claim }) {
  const sent = when(claim.submittedAt);
  const reviewed = when(claim.reviewedAt);
  const key: BillKey = claim.status === 'approved' ? 'bill.claimApproved' : claim.status === 'rejected' ? 'bill.claimRejected' : 'bill.claimPending';
  return (
    <div className="nx-bill-claim" data-status={claim.status} role="status">
      <p className="nx-bill-state">
        <Icon name={claim.status === 'approved' ? 'check' : claim.status === 'rejected' ? 'alert' : 'clock'} size={15} />
        <span>{bt(key)}</span>
      </p>
      {claim.status === 'rejected' && claim.message && <p>{bt('bill.claimNote', { text: claim.message })}</p>}
      <p className="nx-dlg-note">
        {[bt('bill.claimRef', { ref: claim.ref }), claim.methodLabel && bt('bill.claimMethod', { method: claim.methodLabel }), sent && bt('bill.claimSent', { when: sent }), reviewed && bt('bill.claimReviewed', { when: reviewed })]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  );
}

interface ClaimCardProps {
  ipc: IpcClient;
  status: ClaimStatus;
  /** The method chosen above, which a new screenshot is sent for; null = nothing new can be sent (licence owned, or no payment set up). */
  method: PaymentMethod | null;
  onAccount?: () => void;
  prepare?: (file: File) => Promise<ProofResult>;
  onBusy: (busy: boolean) => void;
  onClaim: (claim: Claim) => void;
  onSignIn: () => void;
  onRetry: () => void;
}

/** The payment screenshot: what was sent and what became of it, and the form to send one. */
function ClaimCard({ ipc, status, method, onAccount, prepare, onBusy, onClaim, onSignIn, onRetry }: ClaimCardProps) {
  const [proof, setProof] = useState<{ image: ProofImage; name: string } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const claim = status.kind === 'ready' ? status.claim : null;
  const pending = claim?.status === 'pending';
  const canSendNew = Boolean(method) && status.kind === 'ready' && claim?.status !== 'approved';
  const showForm = canSendNew && (!pending || replacing);

  const choose = async (picked: File | undefined) => {
    if (!picked) return;
    setNote(null);
    const result = await (prepare ?? prepareProof)(picked);
    if (result.ok) setProof({ image: result.image, name: picked.name });
    else {
      setProof(null);
      setNote({ kind: 'error', text: bt(PROOF_WHY[result.why]) });
    }
    if (file.current) file.current.value = '';
  };

  const send = async () => {
    if (!proof || sending || !method) return;
    setSending(true);
    onBusy(true);
    setNote(null);
    const result = await submitClaim(ipc, { method: method.id, image: proof.image, replace: replacing });
    setSending(false);
    onBusy(false);
    if (result.kind === 'sent') {
      onClaim(result.claim);
      setProof(null);
      setReplacing(false);
      setNote({ kind: result.existing ? 'error' : 'info', text: bt(result.existing ? 'bill.claimExisting' : 'bill.claimSentNow') });
    } else if (result.kind === 'sign-in') onSignIn();
    else setNote({ kind: 'error', text: result.reason ? bt('bill.claimFailedWhy', { reason: result.reason }) : bt('bill.claimFailed') });
  };

  return (
    <section className="nx-bill-card" aria-labelledby="nx-bill-proof">
      <h3 id="nx-bill-proof" className="nx-micro">
        {bt('bill.proofTitle')}
      </h3>
      {status.kind === 'sign-in' && (
        <div className="nx-bill-signin">
          <p>{bt('bill.signIn')}</p>
          {onAccount && (
            <button type="button" className="nx-btn nx-btn-small" onClick={onAccount}>
              {bt('bill.openAccount')}
            </button>
          )}
        </div>
      )}
      {status.kind === 'failed' && (
        <div className="nx-bill-signin" role="alert">
          <p>{status.reason ? bt('bill.statusFailedWhy', { reason: status.reason }) : bt('bill.statusFailed')}</p>
          <button type="button" className="nx-btn nx-btn-small" onClick={onRetry}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
      {claim && <ClaimView claim={claim} />}
      {canSendNew && pending && !replacing && (
        <button type="button" className="nx-btn nx-btn-small nx-bill-replace" onClick={() => setReplacing(true)}>
          {bt('bill.replace')}
        </button>
      )}
      {showForm && (
        <div className="nx-bill-form">
          {!claim && <p className="nx-dlg-note">{bt('bill.proofHint')}</p>}
          {method && <p className="nx-bill-paid">{bt('bill.claimMethod', { method: method.label })}</p>}
          <input ref={file} className="nx-bill-file" type="file" accept="image/jpeg,image/png,image/webp" aria-label={bt('bill.choose')} tabIndex={-1} disabled={sending} onChange={(e) => void choose(e.target.files?.[0])} />
          {proof && (
            <p className="nx-bill-chosen">
              <Icon name="check" size={14} />
              <span>{bt('bill.chosen', { name: proof.name })}</span>
            </p>
          )}
          <div className="nx-bill-actions">
            <button type="button" className="nx-btn nx-btn-small" disabled={sending} onClick={() => file.current?.click()}>
              {bt(proof ? 'bill.change' : 'bill.choose')}
            </button>
            {replacing && (
              <button
                type="button"
                className="nx-btn nx-btn-ghost nx-btn-small"
                disabled={sending}
                onClick={() => {
                  setReplacing(false);
                  setProof(null);
                  setNote(null);
                }}
              >
                {t('common.cancel')}
              </button>
            )}
            <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={!proof || sending} onClick={() => void send()}>
              {sending ? (
                <>
                  <span className="nx-spinner" aria-hidden="true" /> {bt('bill.sending')}
                </>
              ) : (
                bt(replacing ? 'bill.sendReplace' : 'bill.send')
              )}
            </button>
          </div>
          <p className="nx-dlg-note">{bt('bill.sendWhat')}</p>
        </div>
      )}
      {note &&
        (note.kind === 'error' ? (
          <p className="nx-dlg-alert" role="alert">
            <Icon name="alert" size={16} />
            <span>{note.text}</span>
          </p>
        ) : (
          <p className="nx-bill-ok" role="status">
            {note.text}
          </p>
        ))}
    </section>
  );
}
