import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick } from '../../test/select';
import { setLanguage } from '../../i18n';
import type { IdentityOsProofRaw, IdentityStateRaw, IdentityStatusRaw } from '../../types/ipc';
import { PeopleSection } from './PeopleSection';
import { chipView, osProofLine, provenText, readIdentity, replyText } from './logic';
import { PEOPLE_BN, PEOPLE_EN } from './strings';

// Proof by the system's own prompt (Windows Hello, a Linux fingerprint). No prompt is ever shown here: the
// main process is a table of made-up answers, as in the other People tests.

const OWNER_ID = 'aaaaaaaa11111111';
const KID_ID = 'bbbbbbbb22222222';

const state = (over: Record<string, unknown> = {}): IdentityStateRaw => ({ state: 'authenticated', profileId: OWNER_ID, name: 'Rahim', role: 'owner', authenticated: true, proofMethod: 'pin', conflict: false, faceCount: 0, unknownFaces: 0, ...over });
const nobody = state({ state: 'unknown', authenticated: false, proofMethod: '', profileId: null, name: '', role: 'guest' });
const osProof = (over: IdentityOsProofRaw = {}): IdentityOsProofRaw => ({ supported: true, available: true, on: true, reason: '', ...over });
const ON: IdentityStatusRaw = { supported: true, available: true, enabled: true, hasOwner: true, biometrics: true, consentTextVersion: '2026-12-16', pinLength: 6, state: state() };
const withOs = (os: IdentityOsProofRaw = {}, st: IdentityStateRaw = nobody): IdentityStatusRaw => ({ ...ON, osProof: osProof(os), state: st });

const owner = { id: OWNER_ID, name: 'Rahim Uddin', nickname: 'Rahim', relationship: 'self', role: 'owner', language: '', style: '', enabled: true, consent: {}, faceSamples: 0, voiceSamples: 0, hasPin: true, overrides: {}, permissions: {} };
const kid = { id: KID_ID, name: 'Mitu', nickname: '', relationship: 'daughter', role: 'family', language: 'bn', style: '', enabled: true, consent: {}, faceSamples: 0, voiceSamples: 0, hasPin: true, overrides: {}, permissions: {} };
const list = () => ({ ok: true, profiles: [owner, kid], roles: ['owner', 'admin', 'family'], actions: [], effects: ['allow', 'deny'] });

const SWITCH = 'The owner may prove with the system prompt';
const READY = 'The system says its prompt can be used.';

/** People, with the system's prompt as the main process is made to describe it. */
function setup(status: IdentityStatusRaw = withOs(), answers: Record<string, unknown> = {}) {
  const ipc = fakeBridge({
    'identity:status': status,
    'identity:profiles': list(),
    'identity:os-proof-status': { ok: true, osProof: status.osProof },
    ...answers,
  });
  render(<PeopleSection ipc={createIpcClient(ipc.bridge)} />);
  return { ...ipc, user: userEvent.setup() };
}

const called = (ipc: { invoke: { mock: { calls: unknown[][] } } }, channel: string) => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);
const openProof = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Prove it is you' }));
  await screen.findByLabelText('Your PIN');
};

afterEach(() => setLanguage('en'));

describe('system prompt: reading the status', () => {
  it('"can be used" is believed only where the system has such a prompt and People is on', () => {
    expect(readIdentity(ON).osProof).toEqual({ supported: false, available: false, on: false, reason: '' });
    expect(readIdentity(withOs()).osProof).toEqual({ supported: true, available: true, on: true, reason: '' });
    expect(readIdentity(withOs({ supported: false })).osProof).toMatchObject({ supported: false, available: false, on: true });
    expect(readIdentity(withOs({ available: 'yes' as never, reason: 7 as never })).osProof).toMatchObject({ available: false, reason: '' });
    expect(readIdentity({ ...withOs(), enabled: false }).osProof).toEqual({ supported: true, available: false, on: false, reason: '' });
    expect(readIdentity(null).osProof).toEqual({ supported: false, available: false, on: false, reason: '' });
  });

  it('how a proof was made is kept only while there is a proof, and only the two ways this page knows', () => {
    const method = (st: IdentityStateRaw) => readIdentity({ ...ON, state: st }).state.proofMethod;
    expect(method(state())).toBe('pin');
    expect(method(state({ proofMethod: 'os' }))).toBe('os');
    expect(method(state({ proofMethod: 'system' }))).toBe('');
    expect(method(state({ proofMethod: undefined }))).toBe('');
    expect(method(state({ state: 'recognized', authenticated: false, proofMethod: 'pin' }))).toBe('');
  });

  it('"Proven" says how when the main process says how', () => {
    const said = (st: IdentityStateRaw) => provenText(readIdentity({ ...ON, state: st }).state);
    expect(said(state())).toBe('Proven with a PIN');
    expect(said(state({ proofMethod: 'os' }))).toBe('Proven with the system prompt');
    expect(said(state({ proofMethod: '' }))).toBe('Proven');
    expect(said(nobody)).toBe('Not proven');
    // The chip's title says the same.
    expect(chipView(readIdentity({ ...ON, state: state({ proofMethod: 'os' }) }))!.title).toContain('Proven with the system prompt');
    expect(chipView(readIdentity({ ...ON, state: state() }))!.title).toContain('Proven with a PIN');
    setLanguage('bn');
    expect(said(state({ proofMethod: 'os' }))).toBe(PEOPLE_BN['people.provenOs']);
  });

  it('every reason the main process gives for "cannot be used" has its own sentence, in both languages', () => {
    const reasons = ['not_offered', 'not_checked', 'not_set_up', 'no_device', 'policy', 'busy', 'not_ready', 'timeout', 'error'];
    const line = (reason: string, asking = false) => osProofLine(readIdentity(withOs({ supported: reason !== 'not_offered', available: false, reason })).osProof, asking);
    for (const lang of ['en', 'bn'] as const) {
      setLanguage(lang);
      const table = lang === 'en' ? PEOPLE_EN : PEOPLE_BN;
      const said = reasons.map((r) => line(r));
      reasons.forEach((r, i) => expect(said[i]).toBe(table[`people.os.why.${r}` as keyof typeof PEOPLE_EN]));
      expect(new Set(said).size).toBe(reasons.length);
      // A word this page has never heard of is "no answer that could be read", never "can be used".
      expect(line('who_knows')).toBe(table['people.os.why.error']);
      expect(line('')).toBe(table['people.os.why.error']);
      // While the question is out it says so, but an answer already given is not hidden by it.
      expect(line('not_checked', true)).toBe(table['people.os.asking']);
      expect(line('not_set_up', true)).toBe(table['people.os.why.not_set_up']);
      expect(osProofLine(readIdentity(withOs()).osProof, true)).toBe(table['people.os.ready']);
    }
  });

  it('a refusal of the prompt uses the sentence that is true for the prompt, in both languages', () => {
    for (const lang of ['en', 'bn'] as const) {
      setLanguage(lang);
      const table = lang === 'en' ? PEOPLE_EN : PEOPLE_BN;
      expect(replyText({ ok: false, reason: 'unavailable' }, 'os')).toBe(table['people.os.unavailable']);
      expect(replyText({ ok: false, reason: 'disabled' }, 'os')).toBe(table['people.os.peopleOff']);
      expect(replyText({ ok: false, reason: 'not_found' }, 'os')).toBe(table['people.os.noOwner']);
      expect(replyText({ ok: false, reason: 'cancelled' }, 'os')).toBe(table['people.r.cancelled']);
      // Elsewhere the same words keep their own meaning.
      expect(replyText({ ok: false, reason: 'unavailable' })).toBe(table['people.r.unavailable']);
      expect(replyText({ ok: false, reason: 'disabled' })).toBe(table['people.r.disabled']);
    }
  });
});

describe('system prompt: the setting', () => {
  it('a system without such a prompt: said plainly, nothing is asked of it and it cannot be switched on', async () => {
    const s = setup(ON);
    await screen.findByText('This system has no sign-in prompt that Jarvis can use.');
    const toggle = screen.getByLabelText(SWITCH) as HTMLInputElement;
    expect([toggle.checked, toggle.disabled]).toEqual([false, true]);
    expect(called(s, 'identity:os-proof-status')).toEqual([]);
    expect(called(s, 'identity:set-os-proof')).toEqual([]);
  });

  it('says honestly what it does, and that it is the owner’s alone', async () => {
    setup(withOs({ on: false }));
    const row = (await screen.findByLabelText(SWITCH)).closest('.nx-set-group')!;
    expect(row.textContent).toContain('the system’s own prompt (Windows Hello, or on Linux a fingerprint through fprintd) proves the owner');
    expect(row.textContent).toContain('proves whoever can pass it on this computer account');
    expect(row.textContent).toContain('only where the sign-in is the owner’s alone');
    expect(row.textContent).toContain('Everyone else keeps their PIN.');
    expect(row.textContent).toContain('Only the owner changes this, after proving with the PIN.');
    // Off until the owner switches it on.
    expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false);
  });

  it('asks the system once when the page opens and shows the reason it gives; it may be switched on all the same', async () => {
    let known: IdentityOsProofRaw = osProof({ available: false, on: false, reason: 'not_checked' });
    const s = setup(withOs(known), {
      'identity:status': () => withOs(known),
      'identity:os-proof-status': () => {
        known = osProof({ available: false, on: false, reason: 'not_set_up' });
        return { ok: true, osProof: known };
      },
    });
    await screen.findByText(/The system prompt cannot be used yet: it is not set up for this account\. Set up Windows Hello/);
    expect(called(s, 'identity:os-proof-status')).toEqual([undefined]);
    expect((screen.getByLabelText(SWITCH) as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(READY)).toBeNull();
  });

  it('while the question is out it says so, then what the system answered', async () => {
    let answer: (value: unknown) => void = () => {};
    let known: IdentityOsProofRaw = osProof({ available: false, on: false, reason: 'not_checked' });
    setup(withOs(known), { 'identity:status': () => withOs(known), 'identity:os-proof-status': () => new Promise((resolve) => (answer = resolve)) });
    await screen.findByText('Asking the system whether its prompt can be used…');
    known = osProof({ on: false });
    await act(async () => answer({ ok: true, osProof: known }));
    await screen.findByText(READY);
    expect(screen.queryByText('Asking the system whether its prompt can be used…')).toBeNull();
  });

  it('switching it on and off asks the main process and shows what it answers', async () => {
    const s = setup(withOs({ on: false }, state()), { 'identity:set-os-proof': (args: unknown) => ({ ok: true, status: withOs({ on: (args as { on: boolean }).on }, state()) }) });
    await screen.findByText(READY);
    await s.user.click(screen.getByLabelText(SWITCH));
    await screen.findByText('The owner may now prove with the system prompt.');
    await waitFor(() => expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(true));
    await s.user.click(screen.getByLabelText(SWITCH));
    await screen.findByText('The system prompt no longer proves the owner.');
    expect(called(s, 'identity:set-os-proof')).toEqual([{ on: true }, { on: false }]);
    await waitFor(() => expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false));
  });

  it('an "on" left where the system has no such prompt can still be switched off', async () => {
    const s = setup(withOs({ supported: false, available: false, on: true, reason: 'not_offered' }, state()), { 'identity:set-os-proof': { ok: true, status: withOs({ supported: false, available: false, on: false, reason: 'not_offered' }, state()) } });
    const toggle = (await screen.findByLabelText(SWITCH)) as HTMLInputElement;
    expect([toggle.checked, toggle.disabled]).toEqual([true, false]);
    await s.user.click(toggle);
    await screen.findByText('The system prompt no longer proves the owner.');
    expect(called(s, 'identity:set-os-proof')).toEqual([{ on: false }]);
    await waitFor(() => expect((screen.getByLabelText(SWITCH) as HTMLInputElement).disabled).toBe(true));
  });

  it('it needs a PIN proof like the other changes: refused, it stays off and the PIN form opens', async () => {
    const s = setup(withOs({ on: false }), { 'identity:set-os-proof': { ok: false, reason: 'prove_first' } });
    await s.user.click(await screen.findByLabelText(SWITCH));
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    const pin = await screen.findByLabelText('Your PIN');
    await waitFor(() => expect(document.activeElement).toBe(pin));
    expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false);
  });

  it('a proof made with the prompt itself cannot change it: the PIN form opens and says why', async () => {
    const s = setup(withOs({}, state({ proofMethod: 'os' })), { 'identity:set-os-proof': { ok: false, reason: 'pin_needed' } });
    await screen.findByText(/Rahim · Owner · recognised and proven · Proven with the system prompt/);
    await s.user.click(screen.getByLabelText(SWITCH));
    await screen.findByText('This needs the owner’s PIN. A proof made with the system prompt cannot change it: prove with the PIN, then try again.');
    const pin = await screen.findByLabelText('Your PIN');
    await waitFor(() => expect(document.activeElement).toBe(pin));
    expect(called(s, 'identity:set-os-proof')).toEqual([{ on: false }]);
    expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(true);
  });

  it('the other refusals are said in plain words', async () => {
    const said: Record<string, string> = {
      owner_only: 'Only the owner can do that.',
      not_offered: 'This system has no sign-in prompt that Jarvis can use.',
      disabled: 'That is switched off. Turn it on first.',
      forbidden: 'This can only be done in the main Jarvis window.',
    };
    const reasons = Object.keys(said);
    let n = 0;
    const s = setup(withOs({ on: false }, state()), { 'identity:set-os-proof': () => ({ ok: false, reason: reasons[n++] }) });
    await screen.findByText(READY);
    for (const reason of reasons) {
      await s.user.click(screen.getByLabelText(SWITCH));
      expect((await screen.findByRole('alert')).textContent).toBe(said[reason]);
      expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false);
    }
    // None of these is helped by a PIN, so the PIN form stays closed.
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });
});

describe('system prompt: in "Prove it is you"', () => {
  const USE = 'Use the system prompt';

  it('is offered only when it is on, the system says it can be used, and the person to prove is the owner', async () => {
    const s = setup();
    await openProof(s.user);
    expect(screen.getByRole('button', { name: USE })).toBeTruthy();
    // Someone else keeps their PIN.
    pick(screen.getByLabelText('Who are you?'), KID_ID);
    await waitFor(() => expect(screen.queryByRole('button', { name: USE })).toBeNull());
    pick(screen.getByLabelText('Who are you?'), OWNER_ID);
    await screen.findByRole('button', { name: USE });
  });

  it('switched off: no second button and nothing about it in the form', async () => {
    const s = setup(withOs({ on: false }));
    await openProof(s.user);
    expect(screen.queryByRole('button', { name: USE })).toBeNull();
    expect(screen.getAllByText(READY)).toHaveLength(1);
  });

  it('on but the system says it cannot be used: no button, and the form says why', async () => {
    const s = setup(withOs({ available: false, reason: 'policy' }));
    await openProof(s.user);
    expect(screen.queryByRole('button', { name: USE })).toBeNull();
    // Once at the setting, once in the form.
    expect(screen.getAllByText('The system prompt cannot be used: a policy on this PC has switched it off.')).toHaveLength(2);
  });

  it('opening the form asks the system again', async () => {
    const s = setup();
    await screen.findByText(READY);
    await waitFor(() => expect(called(s, 'identity:os-proof-status')).toHaveLength(1));
    await openProof(s.user);
    await waitFor(() => expect(called(s, 'identity:os-proof-status')).toHaveLength(2));
  });

  it('sends nothing but the request, waits for the prompt, and shows the proof and how it was made', async () => {
    let answer: (value: unknown) => void = () => {};
    const s = setup(withOs(), { 'identity:prove-os': () => new Promise((resolve) => (answer = resolve)) });
    await openProof(s.user);
    await s.user.type(screen.getByLabelText('Your PIN'), '482913');
    await s.user.click(screen.getByRole('button', { name: USE }));
    await screen.findByText('Waiting for the system prompt: answer it there, or touch the fingerprint reader. If you cannot see it, look behind this window.');
    // Nobody is named and nothing is sent with it; a PIN typed before is dropped and none is sent meanwhile.
    expect(called(s, 'identity:prove-os')).toEqual([undefined]);
    expect((screen.getByLabelText('Your PIN') as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('button', { name: USE }) as HTMLButtonElement).disabled).toBe(true);
    await s.user.type(screen.getByLabelText('Your PIN'), '482913');
    expect((screen.getByRole('button', { name: 'Prove' }) as HTMLButtonElement).disabled).toBe(true);
    expect(called(s, 'identity:authenticate')).toEqual([]);
    // Nothing is shown as proved before the answer.
    expect(screen.getByText(/Guest · Guest · not recognised · Not proven/)).toBeTruthy();
    await act(async () => answer({ ok: true, status: withOs({}, state({ proofMethod: 'os' })) }));
    await screen.findByText('Proven with the system prompt.');
    await screen.findByText(/Rahim · Owner · recognised and proven · Proven with the system prompt/);
    // The form closes, as after a PIN.
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
    expect(called(s, 'identity:prove-os')).toHaveLength(1);
  });

  it('each refusal is a plain sentence, nothing is proved, and the PIN stays there to use', async () => {
    const said: Record<string, string> = {
      os_proof_off: 'Proof with the system prompt is switched off. Use the PIN.',
      not_offered: 'This system has no sign-in prompt that Jarvis can use.',
      cancelled: 'The system prompt was closed without an answer. Nothing is proved.',
      timeout: 'The system prompt was not answered in time. Nothing is proved.',
      other_person: 'Jarvis recognises someone else here right now, so the system prompt was not used: it would prove the computer account, not the person at the screen. Use a PIN.',
      disabled: 'People is off, so nothing was proved.',
      busy: 'The system prompt is already open. Answer it first.',
      interrupted: 'The owner or the signed-in account changed while the prompt was open, so its answer was not used. Nothing is proved.',
      not_proved: 'The system did not confirm it is you. Nothing is proved.',
      not_found: 'There is no owner to prove, so the system prompt was not used.',
      forbidden: 'This can only be done in the main Jarvis window.',
      error: 'Something went wrong. Nothing was changed.',
    };
    const reasons = Object.keys(said);
    let n = 0;
    const s = setup(withOs(), { 'identity:prove-os': () => ({ ok: false, reason: reasons[n++] }) });
    await openProof(s.user);
    for (const reason of reasons) {
      await s.user.click(screen.getByRole('button', { name: USE }));
      expect((await screen.findByRole('alert')).textContent).toBe(said[reason]);
      await waitFor(() => expect((screen.getByRole('button', { name: USE }) as HTMLButtonElement).disabled).toBe(false));
    }
    expect(called(s, 'identity:prove-os')).toHaveLength(reasons.length);
    expect(screen.getByText(/Guest · Guest · not recognised · Not proven/)).toBeTruthy();
    expect(screen.getByLabelText('Your PIN')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Proven with the system prompt.');
  });

  it('"cannot be used right now": said so, the system is asked again, and the button goes when it answers no', async () => {
    let known = osProof();
    const s = setup(withOs(), {
      'identity:status': () => withOs(known),
      'identity:os-proof-status': () => ({ ok: true, osProof: known }),
      'identity:prove-os': () => {
        known = osProof({ available: false, reason: 'no_device' });
        return { ok: false, reason: 'unavailable' };
      },
    });
    await openProof(s.user);
    const before = called(s, 'identity:os-proof-status').length;
    await s.user.click(screen.getByRole('button', { name: USE }));
    await screen.findByText('The system prompt cannot be used on this PC right now. Nothing is proved. Use the PIN.');
    await waitFor(() => expect(called(s, 'identity:os-proof-status').length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByRole('button', { name: USE })).toBeNull());
    expect(screen.getAllByText('The system prompt cannot be used: the system has nothing on this PC to check you with.')).toHaveLength(2);
  });

  it('a bridge that does not answer proves nothing', async () => {
    const s = setup(withOs(), { 'identity:prove-os': undefined });
    await openProof(s.user);
    await s.user.click(screen.getByRole('button', { name: USE }));
    await screen.findByText('Something went wrong. Nothing was changed.');
    expect(screen.getByText(/Not proven/)).toBeTruthy();
  });

  it('a PIN proof says it was a PIN', async () => {
    const s = setup(withOs({ on: false }), { 'identity:authenticate': { ok: true, status: withOs({ on: false }, state()) } });
    await openProof(s.user);
    await s.user.type(screen.getByLabelText('Your PIN'), '482913');
    await s.user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText(/Rahim · Owner · recognised and proven · Proven with a PIN/);
  });
});
