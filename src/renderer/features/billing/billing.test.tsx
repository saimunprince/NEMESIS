import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BillingButton } from './BillingButton';
import { BillingPanel } from './BillingPanel';
import { BILL_BN, BILL_EN } from './strings';
import { BillingSection } from '../settings/BillingSection';
import { createIpcClient } from '../../services/ipc';
import { claimFrom, licenceFrom, prepareProof, type ProofResult } from '../../services/billing';
import { ownerConfigFrom, paymentFrom } from '../../services/ownerConfig';
import { fakeBridge } from '../../test/fakes';

// What electron/services/billing.js `pageConfig` hands the page (made-up test values).
const PAYMENT = {
  whatsappNumber: '',
  card: { enabled: false },
  notice: { text: 'TEST NOTICE FROM OWNER', tone: 'info' },
  methods: [
    { id: 'alpha', iconId: 'wallet', enabled: true, total: 'T-111', tabLabel: 'Alpha Pay', fields: [{ label: 'Alpha Pay number', value: '000-ALPHA', copyId: 'alpha-number', mono: true }, { label: 'Payment type', value: 'Send' }] },
    { id: 'beta', iconId: 'wallet', enabled: true, total: 'T-222', tabLabel: 'Beta Pay', fields: [{ label: 'Beta Pay number', value: '000-BETA', copyId: 'beta-number', mono: true }] },
    { id: 'off', iconId: 'wallet', enabled: false, total: 'T-333', tabLabel: 'Off Pay', fields: [{ label: 'Off number', value: '000-OFF' }] },
  ],
};
const CONFIG = { supportEmail: '', hasSupport: false, channelUrl: '', payment: PAYMENT, hasPayment: true };
const NO_CONFIG = { supportEmail: '', hasSupport: false, channelUrl: '', payment: null, hasPayment: false };
// The local envelope of electron/main.js accessEnvelope (no server licence).
const LOCAL = { success: true, approved: true, authoritative: false, source: 'local', email: '', license: { byok: true, lifetime: true, kind: 'lifetime' } };
const BOUGHT = { ...LOCAL, authoritative: true, source: 'server', email: 'user@example.com', license: { byok: true, lifetime: true, kind: 'lifetime' }, devices: { used: 2, max: 3 } };
const claim = (over: object = {}) => ({ ref: 'AB12CD34', status: 'pending', order: { kind: 'lifetime' }, method: 'alpha', methodLabel: 'alpha', submittedAt: '2026-01-05T10:00:00Z', ...over });

const IMAGE: ProofResult = { ok: true, image: { data: 'QUJD', mediaType: 'image/jpeg' } };

function setup(answers: Record<string, unknown>, prepare: (file: File) => Promise<ProofResult> = async () => IMAGE) {
  const { bridge, invoke } = fakeBridge({
    'app-config:get': CONFIG,
    'access-check': LOCAL,
    'payment-claim-status': { success: true, claim: null },
    ...answers,
  });
  const onClose = vi.fn();
  const onAccount = vi.fn();
  render(<BillingPanel ipc={createIpcClient(bridge)} onClose={onClose} onAccount={onAccount} prepare={prepare} />);
  return { invoke, onClose, onAccount };
}

const ready = () => screen.findByRole('heading', { name: 'Your licence' });
const pick = (name = 'proof.png', type = 'image/png') => fireEvent.change(screen.getByLabelText('Choose screenshot', { selector: 'input' }), { target: { files: [new File(['x'], name, { type })] } });

describe('Billing window', () => {
  it('with no payment set up by the owner: says so, and shows no price, method or form', async () => {
    const { invoke } = setup({ 'app-config:get': NO_CONFIG });
    await ready();
    expect(screen.getByRole('dialog', { name: 'Licence and payment' })).toBeTruthy();
    expect(screen.getByText('Billing is not set up on this copy of Jarvis.')).toBeTruthy();
    expect(screen.getByText('No licence is needed: this copy of Jarvis runs without one.')).toBeTruthy();
    expect(screen.queryByText('How to pay')).toBeNull();
    expect(screen.queryByText('Amount')).toBeNull();
    expect(screen.queryByText('After you have paid')).toBeNull();
    expect(screen.queryByRole('button', { name: /screenshot/i })).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('payment-claim-submit', expect.anything());
  });

  it("shows the owner's own methods, amounts and numbers, and nothing that is switched off", async () => {
    setup({});
    await ready();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(['alpha', 'beta']);
    expect(screen.getByText('T-111')).toBeTruthy();
    expect(screen.getByText('000-ALPHA')).toBeTruthy();
    expect(screen.getByText('TEST NOTICE FROM OWNER')).toBeTruthy();
    expect(screen.queryByText('Off Pay')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Beta Pay' }));
    expect(screen.getByText('T-222')).toBeTruthy();
    expect(screen.getByText('000-BETA')).toBeTruthy();
    expect(screen.queryByText('T-111')).toBeNull();
    expect(screen.getByText(/never asks for card details/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('copies a number when asked', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup({});
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Alpha Pay number' }));
    await screen.findAllByText('Copied');
    expect(writeText).toHaveBeenCalledWith('000-ALPHA');
  });

  it('sends the screenshot for the chosen method exactly as the main process takes it, then shows the waiting claim', async () => {
    const { invoke } = setup({ 'payment-claim-submit': { success: true, claim: claim({ method: 'beta', methodLabel: 'beta' }) } });
    await ready();
    const send = screen.getByRole('button', { name: 'Send screenshot' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Beta Pay' }));
    expect(screen.getByText('Paid with Beta Pay')).toBeTruthy();
    pick();
    await screen.findByText('Screenshot ready: proof.png');
    expect(invoke).not.toHaveBeenCalledWith('payment-claim-submit', expect.anything());
    fireEvent.click(send);
    expect(await screen.findByText('Screenshot received. Waiting for the owner to check it.')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('payment-claim-submit', { order: { kind: 'lifetime' }, method: 'beta', image: { data: 'QUJD', mediaType: 'image/jpeg' }, replace: false });
    expect(screen.getByText('Screenshot sent.')).toBeTruthy();
    expect(screen.getByText(/Reference AB12CD34/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send screenshot' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Replace the screenshot' })).toBeTruthy();
  });

  it('a waiting claim can be replaced (replace: true), and only then', async () => {
    const { invoke } = setup({ 'payment-claim-status': { success: true, claim: claim() }, 'payment-claim-submit': { success: true, claim: claim({ ref: 'ZZ99ZZ99' }) } });
    await ready();
    expect(screen.getByText('Screenshot received. Waiting for the owner to check it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose screenshot' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Replace the screenshot' }));
    pick();
    await screen.findByText('Screenshot ready: proof.png');
    fireEvent.click(screen.getByRole('button', { name: 'Send and replace' }));
    await screen.findByText(/Reference ZZ99ZZ99/);
    expect(invoke).toHaveBeenCalledWith('payment-claim-submit', expect.objectContaining({ method: 'alpha', replace: true }));
  });

  it('a claim that was not accepted shows the owner\'s note and lets another screenshot be sent', async () => {
    setup({ 'payment-claim-status': { success: true, claim: claim({ status: 'rejected', message: 'TEST REASON', reviewedAt: '2026-01-06T10:00:00Z' }) } });
    await ready();
    expect(screen.getByText('Payment not accepted.')).toBeTruthy();
    expect(screen.getByText('Note from the owner: TEST REASON')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose screenshot' })).toBeTruthy();
  });

  it('a failed send says why and claims nothing; a bad file never reaches the app', async () => {
    const results: ProofResult[] = [{ ok: false, why: 'too-large' }, IMAGE];
    const { invoke } = setup({ 'payment-claim-submit': { success: false, code: 'upload_failed', error: 'The screenshot could not be uploaded. Please try again.' } }, async () => results.shift() ?? IMAGE);
    await ready();
    pick('big.png');
    expect((await screen.findByRole('alert')).textContent).toBe('That picture is too large. Choose one under 4 MB.');
    expect((screen.getByRole('button', { name: 'Send screenshot' }) as HTMLButtonElement).disabled).toBe(true);
    pick();
    await screen.findByText('Screenshot ready: proof.png');
    fireEvent.click(screen.getByRole('button', { name: 'Send screenshot' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('It was not sent: The screenshot could not be uploaded. Please try again.'));
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(screen.queryByText(/Waiting for the owner/)).toBeNull();
    expect(screen.getByText('Screenshot ready: proof.png')).toBeTruthy();
  });

  it('signed out: asks to sign in (with a way to the Account page) and offers no upload', async () => {
    const { onAccount } = setup({ 'payment-claim-status': { success: false, code: 'sign_in_required', error: 'Sign in first.' } });
    await ready();
    expect(screen.getByText(/Sign in to your Jarvis account first/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose screenshot' })).toBeNull();
    expect(screen.getByText('T-111')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Account' }));
    expect(onAccount).toHaveBeenCalledTimes(1);
  });

  it('a bought licence shows the account and the PCs in use, and no payment form', async () => {
    setup({ 'access-check': BOUGHT, 'payment-claim-status': { success: true, claim: claim({ status: 'approved' }) } });
    await ready();
    expect(screen.getByText('This account has a licence: lifetime.')).toBeTruthy();
    expect(screen.getByText('Account: user@example.com')).toBeTruthy();
    expect(screen.getByText('PCs using it: 2 of 3')).toBeTruthy();
    expect(screen.getByText('Payment approved.')).toBeTruthy();
    expect(screen.queryByText('How to pay')).toBeNull();
    expect(screen.queryByRole('button', { name: /screenshot/i })).toBeNull();
  });

  it('says when a licence is needed, when every PC place is taken, and when the app did not answer', async () => {
    setup({ 'access-check': { ...LOCAL, approved: false, authoritative: true, source: 'server', reason: 'no_subscription', email: 'user@example.com' } });
    await ready();
    expect(screen.getByText('This copy of Jarvis needs a licence, and this account does not have one yet.')).toBeTruthy();
    expect(screen.getByText('How to pay')).toBeTruthy();
    expect(licenceFrom({ ...BOUGHT, approved: false, reason: 'device_limit', devices: { used: 3, max: 3 } })).toEqual({ kind: 'device-limit', email: 'user@example.com', devices: { used: 3, max: 3 } });
    expect(licenceFrom({ ok: false, code: 'ipc_failed' })).toEqual({ kind: 'unknown' });
    expect(licenceFrom(null)).toEqual({ kind: 'unknown' });
    // The local placeholder "license" block is not a bought licence.
    expect(licenceFrom(LOCAL)).toEqual({ kind: 'free' });
  });

  it('a status that cannot be read says so and can be tried again', async () => {
    let calls = 0;
    setup({ 'payment-claim-status': () => (++calls === 1 ? { success: false, code: 'network' } : { success: true, claim: null }) });
    await ready();
    expect(screen.getByRole('alert').textContent).toContain('Your payment status could not be read.');
    expect(screen.queryByRole('button', { name: 'Choose screenshot' })).toBeNull();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Choose screenshot' })).toBeTruthy();
  });

  it('Escape closes it', async () => {
    const { onClose } = setup({});
    await ready();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Billing button and Settings section', () => {
  it('with onOpen it only tells the host; without, it opens and owns the window', async () => {
    const { bridge } = fakeBridge({ 'app-config:get': NO_CONFIG, 'access-check': LOCAL, 'payment-claim-status': { success: true, claim: null } });
    const ipc = createIpcClient(bridge);
    const onOpen = vi.fn();
    const view = render(<BillingButton ipc={ipc} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage Billing' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    render(<BillingSection ipc={ipc} />);
    expect(screen.getByRole('heading', { name: 'Subscription' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Billing' }));
    expect(await screen.findByText('Billing is not set up on this copy of Jarvis.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Billing data', () => {
  it('reads only what the app gave', async () => {
    expect(paymentFrom(null)).toBeNull();
    expect(paymentFrom({ methods: [] })).toBeNull();
    expect(paymentFrom({ methods: [{ id: 'x', enabled: true, total: '', tabLabel: 'X', fields: [{ label: 'n', value: '1' }] }] })).toBeNull();
    expect(ownerConfigFrom({ hasPayment: false, payment: PAYMENT }).payment).toBeNull();
    expect(ownerConfigFrom(undefined)).toEqual({ payment: null, feedbackVoice: false });
    expect(ownerConfigFrom(CONFIG).payment?.methods.map((m) => [m.id, m.label, m.total])).toEqual([['alpha', 'Alpha Pay', 'T-111'], ['beta', 'Beta Pay', 'T-222']]);
    expect(claimFrom({ status: 'approved' })).toBeNull();
    expect(claimFrom({ ref: 'R1', status: 'something' })?.status).toBe('pending');
    expect(await prepareProof(new File(['x'], 'a.txt', { type: 'text/plain' }))).toEqual({ ok: false, why: 'not-image' });
    expect(await prepareProof(new File(['abc'], 'a.png', { type: 'image/png' }), async () => null)).toEqual({ ok: true, image: { data: 'YWJj', mediaType: 'image/png' } });
    expect(await prepareProof(new File(['abc'], 'a.gif', { type: 'image/gif' }), async () => null)).toEqual({ ok: false, why: 'not-image' });
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    expect(await prepareProof(big, async () => null)).toEqual({ ok: false, why: 'too-large' });
  });

  it('has every string in Bangla too', () => {
    expect(Object.keys(BILL_BN).sort()).toEqual(Object.keys(BILL_EN).sort());
    for (const text of Object.values(BILL_BN)) expect(text.trim().length).toBeGreaterThan(0);
  });
});

describe('why a payment claim was not sent', () => {
  it('main\'s code is said in the interface language; its English sentence only for a code not known here', async () => {
    const { claimProblem, BILL_EN, BILL_BN } = await import('./strings');
    const { setLanguage } = await import('../../i18n');
    expect(claimProblem({ code: 'too_large', reason: 'That image is too large. Please send a screenshot under 4 MB.' })).toBe('It was not sent: That image is too large. Please send a screenshot under 4 MB.');
    expect(claimProblem({ code: 'odd', reason: 'Server words.' })).toBe('It was not sent: Server words.');
    expect(claimProblem({ reason: '' })).toBe('It was not sent. Try again.');
    setLanguage('bn');
    try {
      expect(claimProblem({ code: 'upload_failed', reason: 'The screenshot could not be uploaded. Please try again.' })).toBe(`পাঠানো যায়নি: ${BILL_BN['bill.err.upload_failed']}`);
      for (const code of ['bad_image', 'too_large', 'upload_failed', 'server', 'network'] as const) {
        expect(BILL_EN[`bill.err.${code}`]).toBeTruthy();
        expect(BILL_BN[`bill.err.${code}`]).toMatch(/[\u0980-\u09FF]/);
      }
    } finally { setLanguage('en'); }
  });
});
