import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick, valuesOf } from '../../test/select';
import { setFaceMeshLoader } from '../../services/face/mesh';
import type { FaceEngine } from '../../services/face/engine';
import { unit, type FaceFrame } from '../../services/face/geometry';
import { createIdentityWatch, groupFaces, type Look, type Sampler, type WatchInput } from '../../services/identityWatch';
import { parseUiCommand } from '../../services/uiCommands';
import { setLanguage } from '../../i18n';
import type { EnrolScan } from '../facelock/scan';
import type { IdentityStateRaw, IdentityStatusRaw } from '../../types/ipc';
import { SettingsView } from '../settings/SettingsView';
import { PeopleSection } from './PeopleSection';
import { IdentityChip } from './IdentityChip';
import { useIdentity, useIdentityWatch } from './useIdentity';
import { REASONS, chipView, readIdentity, reasonText, replyText } from './logic';
import { SavedKey, useSavedKey } from '../settings/savedKey';
import { PEOPLE_BN, PEOPLE_EN, pt, type PeopleKey } from './strings';

const OWNER_ID = 'aaaaaaaa11111111';
const KID_ID = 'bbbbbbbb22222222';
const ACTIONS = ['talk', 'everyday', 'own_memory', 'delete_files', 'manage_people', 'payments'];
const ROLES = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];
const EFFECTS = ['allow', 'confirm', 'prove', 'deny'];

const state = (over: Record<string, unknown> = {}): IdentityStateRaw => ({ state: 'authenticated', profileId: OWNER_ID, name: 'Rahim', role: 'owner', authenticated: true, conflict: false, faceCount: 0, unknownFaces: 0, ...over });
const ON: IdentityStatusRaw = { supported: true, available: true, enabled: true, hasOwner: true, biometrics: true, consentTextVersion: '2026-12-16', pinLength: 6, state: state() };
const OFF: IdentityStatusRaw = { supported: true, available: true, enabled: false, hasOwner: false, biometrics: false, consentTextVersion: '2026-12-16', pinLength: 6, state: { state: 'unknown' } };

const owner = { id: OWNER_ID, name: 'Rahim Uddin', nickname: 'Rahim', relationship: 'self', role: 'owner', language: '', style: '', enabled: true, consent: { face: { granted: true } }, faceSamples: 7, voiceSamples: 0, hasPin: true, overrides: {}, permissions: { talk: 'allow', everyday: 'allow', own_memory: 'allow', delete_files: 'confirm', manage_people: 'prove', payments: 'prove' } };
const kid = { id: KID_ID, name: 'Mitu', nickname: '', relationship: 'daughter', role: 'family', language: 'bn', style: '', enabled: true, consent: {}, faceSamples: 0, voiceSamples: 0, hasPin: false, overrides: { delete_files: 'deny' }, permissions: { talk: 'allow', everyday: 'allow', own_memory: 'allow', delete_files: 'deny', manage_people: 'deny', payments: 'deny' } };
const list = (profiles: unknown[] = [owner, kid]) => ({ ok: true, profiles, roles: ROLES, actions: ACTIONS, effects: EFFECTS });

function setup(answers: Record<string, unknown> = {}, props: Partial<Parameters<typeof PeopleSection>[0]> = {}) {
  const ipc = fakeBridge({ 'identity:status': ON, 'identity:profiles': list(), ...answers });
  render(<PeopleSection ipc={createIpcClient(ipc.bridge)} {...props} />);
  return { ...ipc, user: userEvent.setup() };
}

const called = (ipc: { invoke: { mock: { calls: unknown[][] } } }, channel: string) => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);

afterEach(() => {
  setLanguage('en');
  setFaceMeshLoader(null);
  localStorage.clear();
});

describe('people: words', () => {
  it('Bangla has every English string, with the same placeholders, in Bengali script', () => {
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    const keys = Object.keys(PEOPLE_EN) as PeopleKey[];
    expect(Object.keys(PEOPLE_BN).sort()).toEqual([...keys].sort());
    expect(keys.filter((k) => holes(PEOPLE_EN[k]) !== holes(PEOPLE_BN[k]))).toEqual([]);
    expect(keys.filter((k) => !/[ঀ-৿]/.test(PEOPLE_BN[k]))).toEqual([]);
  });

  it('every refusal of the main process has its own plain sentence in both languages', () => {
    const wanted = ['prove_first', 'weak_pin', 'wrong_pin', 'locked_out', 'consent_needed', 'already_enrolled', 'incoherent', 'bad_input', 'owner_only', 'one_owner', 'owner_stays', 'unsupported', 'disabled', 'not_found', 'too_many', 'name_needed', 'old_consent_text', 'not_saved', 'unavailable', 'forbidden', 'error', 'profile_disabled', 'no_pin',
      // a voice recording: the engine's sound checks, the engine itself, the recordings waiting for Finish, a voice conversation that is on
      'too_short', 'too_quiet', 'too_loud', 'no_print', 'no_model', 'engine_off', 'more_samples', 'enough_samples', 'no_samples', 'conversation_live',
      // proof by the system's own prompt
      'os_proof_off', 'not_offered', 'pin_needed', 'other_person', 'busy', 'cancelled', 'timeout', 'not_proved', 'interrupted',
      // a person's own memory
      'not_yours', 'nothing_kept', 'owner_memory', 'not_deleted',
      // the rules: may not (proven or not), the owner keeps it, too often, who spoke is unclear, the rules could not be asked, lost keys
      'not_allowed', 'owner_keeps', 'too_often', 'speaker_unclear', 'store_fault', 'keys_lost'];
    expect([...REASONS].sort()).toEqual([...wanted].sort());
    for (const lang of ['en', 'bn'] as const) {
      setLanguage(lang);
      const table = lang === 'en' ? PEOPLE_EN : PEOPLE_BN;
      const said = wanted.map((r) => reasonText(r));
      wanted.forEach((r, i) => expect(said[i]).toBe(table[`people.r.${r}` as PeopleKey]));
      // No reason falls back to the sentence of another one (two mean the same thing by design).
      expect(new Set(said).size).toBeGreaterThanOrEqual(wanted.length - 1);
      expect(said.every((s) => s.length > 8 && !s.startsWith('people.'))).toBe(true);
      // Something this page has never heard of still gets a sentence.
      expect(reasonText('who_knows')).toBe(table['people.r.error']);
      expect(reasonText('bad_role')).toBe(table['people.r.bad_input']);
      // A file that could not be written is "not saved".
      expect(reasonText('bad_file')).toBe(table['people.r.not_saved']);
    }
  });

  it('a wrong PIN says how many tries are left, a lockout how long to wait', () => {
    expect(replyText({ ok: false, reason: 'wrong_pin', attemptsLeft: 3, lockoutMs: 0 })).toBe('That PIN is not right. 3 tries left before a wait.');
    expect(replyText({ ok: false, reason: 'wrong_pin', attemptsLeft: 0, lockoutMs: 30_000 })).toBe('That PIN is not right. Too many wrong tries. Wait 30 seconds.');
    expect(replyText({ ok: false, reason: 'locked_out', lockoutMs: 60_000 })).toBe('Too many wrong tries. Wait 1 minute.');
    expect(replyText(null)).toBe(PEOPLE_EN['people.r.error']);
  });

  it('"open people settings" is a command', () => {
    expect(parseUiCommand('open people settings')).toEqual({ screen: 'settings', part: 'people' });
  });
});

describe('people: reading the status', () => {
  it('a missing or broken answer is "off"; nothing of the state is believed while it is off', () => {
    expect(readIdentity(null)).toMatchObject({ supported: false, available: false, enabled: false, pinLength: 6 });
    expect(readIdentity({ available: true, enabled: false, state: { state: 'authenticated', name: 'X', authenticated: true } }).state).toMatchObject({ state: 'unknown', name: '', authenticated: false });
    expect(readIdentity(ON).state).toMatchObject({ state: 'authenticated', name: 'Rahim', role: 'owner', authenticated: true });
  });

  it('the rules only note unless the main process says they apply, and never apply while People is off', () => {
    expect(readIdentity(ON).policyMode).toBe('log');
    expect(readIdentity({ ...ON, policyMode: 'enforce' }).policyMode).toBe('enforce');
    expect(readIdentity({ ...ON, policyMode: 'strict' as never }).policyMode).toBe('log');
    expect(readIdentity({ ...OFF, policyMode: 'enforce' }).policyMode).toBe('log');
    expect(readIdentity(null).policyMode).toBe('log');
  });
});

describe('identity chip', () => {
  const view = (s: Record<string, unknown>) => chipView(readIdentity({ ...ON, state: state(s) }));

  it('is not there while People is off', () => {
    expect(chipView(null)).toBeNull();
    expect(chipView(readIdentity(OFF))).toBeNull();
    const { container } = render(<IdentityChip status={readIdentity(OFF)} onOpen={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('says who for each state, marks a proof, and warns on a conflict or an unknown face', () => {
    expect(view({})).toMatchObject({ text: 'Rahim', proven: true, warn: false });
    expect(view({ state: 'recognized', authenticated: false })).toMatchObject({ text: 'Rahim', proven: false, warn: false });
    expect(view({ state: 'candidate', authenticated: false })).toMatchObject({ text: 'Not sure who', proven: false });
    expect(view({ state: 'ambiguous', authenticated: false, profileId: null, name: '', role: 'guest', conflict: true })).toMatchObject({ text: 'Not sure who', warn: true });
    expect(view({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest', faceCount: 1, unknownFaces: 1 })).toMatchObject({ text: 'Unknown', warn: true });
    expect(view({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' })).toMatchObject({ text: 'Guest', proven: false, warn: false });
    // A known person with a stranger beside them: still named, and warned about.
    expect(view({ unknownFaces: 2 })).toMatchObject({ text: 'Rahim', warn: true });
    expect(view({ unknownFaces: 2 })!.title).toContain('2 unknown faces');
    // A name without a recognised state is not shown as that person.
    expect(view({ state: 'unknown', authenticated: false })!.text).toBe('Guest');
  });

  it('shows the name and the proof mark, and a click opens Settings → People', async () => {
    const onOpen = vi.fn();
    render(<IdentityChip status={readIdentity(ON)} onOpen={onOpen} />);
    const chip = screen.getByRole('button', { name: /Who Jarvis is dealing with: Rahim/ });
    expect(chip.textContent).toBe('Rahim');
    expect(chip.getAttribute('aria-label')).toContain('Proven');
    await userEvent.setup().click(chip);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('follows identity:event, never anything of its own', async () => {
    const ipc = fakeBridge({ 'identity:status': { ...ON, state: state({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' }) } });
    function Host() {
      const identity = useIdentity(createIpcClientOnce(ipc.bridge));
      return <IdentityChip status={identity.status} onOpen={() => {}} />;
    }
    render(<Host />);
    await screen.findByText('Guest');
    act(() => ipc.emit('identity:event', { type: 'state', status: { ...ON, state: state({ state: 'recognized', authenticated: false, name: 'Mitu', role: 'family', profileId: KID_ID }) } }));
    await screen.findByText('Mitu');
    act(() => ipc.emit('identity:event', { type: 'changed', status: OFF }));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });
});

// One client per bridge, so a component that re-renders keeps the same one.
const clients = new WeakMap<object, ReturnType<typeof createIpcClient>>();
function createIpcClientOnce(bridge: Parameters<typeof createIpcClient>[0]) {
  const key = bridge as object;
  if (!clients.has(key)) clients.set(key, createIpcClient(bridge));
  return clients.get(key)!;
}

describe('people settings: off', () => {
  it('not available, or no protected storage: says so and offers nothing', async () => {
    const a = setup({ 'identity:status': { supported: false, available: false, enabled: false, hasOwner: false } });
    await screen.findByText('People is not available right now.');
    expect(screen.queryByRole('button')).toBeNull();
    expect(a.invoke).not.toHaveBeenCalledWith('identity:profiles');
    document.body.innerHTML = '';
    setup({ 'identity:status': { ...OFF, supported: false } });
    await screen.findByText(/no protected storage/);
    expect(screen.queryByRole('button', { name: 'Turn on People' })).toBeNull();
  });

  it('explains what it does; two PINs that differ are stopped here and nothing is sent', async () => {
    const { invoke, user } = setup({ 'identity:status': OFF });
    await screen.findByText(/A face or a voice only suggests who someone is; a PIN proves it/);
    await user.type(screen.getByLabelText('Your name (you are the owner)'), 'Rahim');
    await user.type(screen.getByLabelText('PIN (6 digits)'), '482913');
    await user.type(screen.getByLabelText('PIN again'), '482914');
    expect(document.body.textContent).not.toContain('482913');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByText('The two new PINs are not the same.');
    expect(invoke).not.toHaveBeenCalledWith('identity:set-enabled', expect.anything());
  });

  it('a name is needed', async () => {
    const { invoke, user } = setup({ 'identity:status': OFF });
    await user.type(await screen.findByLabelText('PIN (6 digits)'), '482913');
    await user.type(screen.getByLabelText('PIN again'), '482913');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByText('Type a name first.');
    expect(invoke).not.toHaveBeenCalledWith('identity:set-enabled', expect.anything());
  });

  it('a PIN the main process calls weak is said in plain words; the boxes are emptied', async () => {
    const { invoke, user } = setup({ 'identity:status': OFF, 'identity:set-enabled': { ok: false, reason: 'weak_pin' } });
    await user.type(await screen.findByLabelText('Your name (you are the owner)'), ' Rahim ');
    await user.type(screen.getByLabelText('PIN (6 digits)'), '123456');
    await user.type(screen.getByLabelText('PIN again'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByText(/too easy to guess/);
    expect(invoke).toHaveBeenCalledWith('identity:set-enabled', { enabled: true, ownerName: 'Rahim', pin: '123456' });
    expect((screen.getByLabelText('PIN (6 digits)') as HTMLInputElement).value).toBe('');
  });

  it('turning on shows the people; it was on before → only the owner’s PIN is asked', async () => {
    const { invoke, user } = setup({ 'identity:status': { ...OFF, hasOwner: true }, 'identity:set-enabled': { ok: true, status: ON } });
    const pin = await screen.findByLabelText('The owner’s PIN');
    expect(screen.queryByLabelText('Your name (you are the owner)')).toBeNull();
    expect(screen.queryByLabelText('PIN again')).toBeNull();
    await user.type(pin, '482913');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByRole('button', { name: 'Manage Rahim' });
    expect(invoke).toHaveBeenCalledWith('identity:set-enabled', { enabled: true, pin: '482913' });
    expect(screen.getByText(/People is on\./)).toBeTruthy();
  });

  it('with Face Lock set up, the first owner is made only with the Face Lock PIN: asked for, said in its own words, then sent', async () => {
    // As service.js _installProof answers: no lockPin → pin_needed, a wrong one → wrong_pin, both with proof 'facelock'.
    const setEnabled = (a: { lockPin?: string }) =>
      !a.lockPin ? { ok: false, reason: 'pin_needed', proof: 'facelock' } : a.lockPin !== '246810' ? { ok: false, reason: 'wrong_pin', proof: 'facelock', attemptsLeft: 4 } : { ok: true, ownerProof: 'facelock', status: ON };
    const { invoke, user } = setup({ 'identity:status': OFF, 'identity:set-enabled': setEnabled });
    await user.type(await screen.findByLabelText('Your name (you are the owner)'), 'Rahim');
    await user.type(screen.getByLabelText('PIN (6 digits)'), '482913');
    await user.type(screen.getByLabelText('PIN again'), '482913');
    expect(screen.queryByLabelText('Face Lock PIN')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByText('Face Lock is set up on this PC: type its PIN below as well, then turn on People again.');
    expect(document.body.textContent).not.toContain('owner’s PIN');
    // The name and the new PIN were accepted: they stay; only the Face Lock PIN is typed.
    expect((screen.getByLabelText('PIN (6 digits)') as HTMLInputElement).value).toBe('482913');
    const lock = screen.getByLabelText('Face Lock PIN') as HTMLInputElement;
    await user.type(lock, '111111');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByText('That PIN is not right. 4 tries left before a wait.');
    expect((screen.getByLabelText('Face Lock PIN') as HTMLInputElement).value).toBe('');
    await user.type(screen.getByLabelText('Face Lock PIN'), '246810');
    await user.click(screen.getByRole('button', { name: 'Turn on People' }));
    await screen.findByRole('button', { name: 'Manage Rahim' });
    expect(called({ invoke }, 'identity:set-enabled')).toEqual([
      { enabled: true, ownerName: 'Rahim', pin: '482913' },
      { enabled: true, ownerName: 'Rahim', pin: '482913', lockPin: '111111' },
      { enabled: true, ownerName: 'Rahim', pin: '482913', lockPin: '246810' },
    ]);
    // A refusal while People was off never opened "Prove it is you".
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });
});

describe('people settings: on', () => {
  it('shows who Jarvis is dealing with and each person, from what the main process said', async () => {
    setup({ 'identity:status': { ...ON, state: state({ unknownFaces: 1, conflict: true }) } });
    expect(await screen.findByText(/Rahim · Owner · recognised and proven · Proven · 1 unknown face/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('the face and the voice point at different people');
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Rahim');
    expect(rows[0].textContent).toContain('Owner · Enabled');
    expect(rows[0].textContent).toContain('Face samples: 7 · Voice samples: 0 · PIN set · Consent: face');
    expect(rows[1].textContent).toContain('Mitu');
    expect(rows[1].textContent).toContain('Family · Enabled');
    expect(rows[1].textContent).toContain('Face samples: 0 · Voice samples: 0 · No PIN · Consent: none');
  });

  it('the owner can be neither deleted nor disabled here; with no voice samples there are none to remove', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    expect(screen.queryByRole('button', { name: 'Delete person' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove voice samples' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove face samples' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Edit Rahim' }));
    const form = screen.getByRole('form', { name: 'Edit Rahim' });
    expect(within(form).queryByLabelText('Role')).toBeNull();
    expect(within(form).queryByLabelText('Enabled')).toBeNull();
  });

  it('add a person: every field goes to the main process; "owner" is not a role on offer', async () => {
    const { invoke, user } = setup({ 'identity:profile-save': { ok: true, profile: kid } });
    await user.click(await screen.findByRole('button', { name: 'Add a person' }));
    const form = screen.getByRole('form', { name: 'Add a person' });
    await user.type(within(form).getByLabelText('Name'), 'Karim');
    await user.type(within(form).getByLabelText('Nickname'), 'Kari');
    await user.type(within(form).getByLabelText('Relationship'), 'brother');
    const role = within(form).getByLabelText('Role');
    expect(valuesOf(role)).toEqual(['admin', 'trusted', 'family', 'custom', 'guest']);
    pick(role, 'trusted');
    pick(within(form).getByLabelText('Language'), 'bn');
    await user.type(within(form).getByLabelText('Speaking style'), 'short and warm');
    await user.type(within(form).getByLabelText('PIN (optional, 6 digits)'), '730185');
    await user.type(within(form).getByLabelText('PIN again'), '730185');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(called({ invoke }, 'identity:profile-save')).toEqual([{ name: 'Karim', nickname: 'Kari', relationship: 'brother', role: 'trusted', language: 'bn', style: 'short and warm', enabled: true, pin: '730185' }]);
    expect(screen.queryByRole('form', { name: 'Add a person' })).toBeNull();
    // The list is read again after a change.
    expect(called({ invoke }, 'identity:profiles').length).toBeGreaterThanOrEqual(2);
  });

  it('edit a person sends their id and no PIN', async () => {
    const { invoke, user } = setup({ 'identity:profile-save': { ok: true, profile: kid } });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getByRole('button', { name: 'Edit Mitu' }));
    const form = screen.getByRole('form', { name: 'Edit Mitu' });
    await user.click(within(form).getByLabelText('Enabled'));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(called({ invoke }, 'identity:profile-save')).toEqual([{ id: KID_ID, name: 'Mitu', nickname: '', relationship: 'daughter', role: 'family', language: 'bn', style: '', enabled: false }]);
  });

  it('giving consent shows the wording first and sends its version; "Not now" records nothing', async () => {
    const { invoke, user } = setup({ 'identity:consent-set': { ok: true, profile: kid } });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getByLabelText('Recognise by face'));
    const dialog = screen.getByRole('dialog', { name: 'Consent: face' });
    expect(dialog.textContent).toContain('numbers computed from the face');
    expect(dialog.textContent).toContain('No picture or video is kept');
    expect(dialog.textContent).toContain('sealed (encrypted) on this PC');
    expect(dialog.textContent).toContain('never uploaded');
    expect(dialog.textContent).toContain('To withdraw: switch this off here');
    expect(dialog.textContent).toContain('Withdrawing deletes the stored samples at once');
    expect(invoke).not.toHaveBeenCalledWith('identity:consent-set', expect.anything());
    await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(invoke).not.toHaveBeenCalledWith('identity:consent-set', expect.anything());
    await user.click(screen.getByLabelText('Recognise by voice'));
    expect(screen.getByRole('dialog', { name: 'Consent: voice' }).textContent).toContain('No recording is kept');
    await user.click(screen.getByRole('button', { name: 'They agree' }));
    await screen.findByText('Consent recorded.');
    expect(called({ invoke }, 'identity:consent-set')).toEqual([{ profileId: KID_ID, modality: 'voice', granted: true, textVersion: '2026-12-16' }]);
  });

  it('withdrawing consent is one click and sends granted:false', async () => {
    const { invoke, user } = setup({ 'identity:consent-set': { ok: true, profile: owner } });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    const face = screen.getByLabelText('Recognise by face') as HTMLInputElement;
    expect(face.checked).toBe(true);
    await user.click(face);
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByText('Consent withdrawn. The stored samples are deleted.');
    expect(called({ invoke }, 'identity:consent-set')).toEqual([{ profileId: OWNER_ID, modality: 'face', granted: false }]);
  });

  it('prove it is you: a wrong PIN says how many tries are left, the box is emptied, the right one proves', async () => {
    let tries = 0;
    const { invoke, user } = setup({
      'identity:status': { ...ON, state: state({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' }) },
      'identity:authenticate': () => ((tries += 1) === 1 ? { ok: false, reason: 'wrong_pin', attemptsLeft: 4, lockoutMs: 0 } : { ok: true, status: ON }),
    });
    await screen.findByText(/Guest · Guest · not recognised · Not proven/);
    expect(screen.queryByRole('button', { name: 'End proof' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Prove it is you' }));
    // Only people with a PIN can prove who they are.
    expect(valuesOf(await screen.findByLabelText('Who are you?'))).toEqual([OWNER_ID]);
    const pin = screen.getByLabelText('Your PIN') as HTMLInputElement;
    expect(pin.type).toBe('password');
    await user.type(pin, '111222');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText('That PIN is not right. 4 tries left before a wait.');
    expect(pin.value).toBe('');
    expect(document.body.textContent).not.toContain('111222');
    await user.type(pin, '482913');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText('Proven.');
    expect(called({ invoke }, 'identity:authenticate')).toEqual([{ profileId: OWNER_ID, pin: '111222' }, { profileId: OWNER_ID, pin: '482913' }]);
    await screen.findByText(/Rahim · Owner · recognised and proven · Proven/);
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });

  it('a lockout says how long to wait', async () => {
    const { user } = setup({ 'identity:authenticate': { ok: false, reason: 'locked_out', lockoutMs: 120_000 } });
    await user.click(await screen.findByRole('button', { name: 'Prove it is you' }));
    await user.type(await screen.findByLabelText('Your PIN'), '482913');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText('Too many wrong tries. Wait 2 minutes.');
  });

  it('end proof asks the main process and shows what it answers', async () => {
    const unproven = { ...ON, state: state({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' }) };
    const { invoke, user } = setup({ 'identity:end-proof': { ok: true, status: unproven } });
    await user.click(await screen.findByRole('button', { name: 'End proof' }));
    await screen.findByText('The proof has ended.');
    expect(invoke).toHaveBeenCalledWith('identity:end-proof');
    expect(screen.queryByRole('button', { name: 'End proof' })).toBeNull();
  });

  it('a permission change sends the effect; "Role default" sends an empty one; the effective value is shown', async () => {
    const { invoke, user } = setup({ 'identity:permission-set': { ok: true, profile: kid } });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    const del = screen.getByLabelText('Delete files');
    expect(valuesOf(del)).toEqual(['', 'allow', 'confirm', 'prove', 'deny']);
    expect(del.textContent).toContain('Never');
    expect(del.closest('.nx-perm-row')!.textContent).toContain('Now: Never');
    expect(screen.getByLabelText('Payments').textContent).toContain('Role default');
    pick(del, '');
    await screen.findByText('Permission saved.');
    pick(screen.getByLabelText('Everyday actions (apps, pages, media, reminders)'), 'confirm');
    await waitFor(() => expect(called({ invoke }, 'identity:permission-set')).toHaveLength(2));
    expect(called({ invoke }, 'identity:permission-set')).toEqual([
      { profileId: KID_ID, action: 'delete_files', effect: '' },
      { profileId: KID_ID, action: 'everyday', effect: 'confirm' },
    ]);
  });

  it('a change refused for want of a proof opens "Prove it is you" with the PIN box in focus', async () => {
    const { user } = setup({
      'identity:status': { ...ON, state: state({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' }) },
      'identity:permission-set': { ok: false, reason: 'prove_first' },
    });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
    pick(screen.getByLabelText('Payments'), 'allow');
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    const pin = await screen.findByLabelText('Your PIN');
    await waitFor(() => expect(document.activeElement).toBe(pin));
    expect(screen.getByRole('button', { name: 'Prove it is you' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('delete asks first and says that everything kept for them goes', async () => {
    const { invoke, user } = setup({ 'identity:profile-delete': { ok: true } });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getByRole('button', { name: 'Delete person' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Mitu?' });
    expect(dialog.textContent).toContain('Everything kept for Mitu is deleted from this PC: face and voice samples, PIN, permissions, consent records and their memory.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(invoke).not.toHaveBeenCalledWith('identity:profile-delete', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Delete person' }));
    await user.click(screen.getByRole('button', { name: 'Delete everything' }));
    await screen.findByText('Deleted.');
    expect(called({ invoke }, 'identity:profile-delete')).toEqual([{ id: KID_ID }]);
  });

  it('set a PIN: typed twice, checked here, then sent once', async () => {
    const { invoke, user } = setup({ 'identity:pin-set': { ok: true, profile: kid } });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('PIN again'), '730186');
    await user.click(screen.getByRole('button', { name: 'Save the PIN' }));
    await screen.findByText('The two new PINs are not the same.');
    expect(invoke).not.toHaveBeenCalledWith('identity:pin-set', expect.anything());
    await user.clear(screen.getByLabelText('PIN again'));
    await user.type(screen.getByLabelText('PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save the PIN' }));
    await screen.findByText('PIN saved.');
    expect(called({ invoke }, 'identity:pin-set')).toEqual([{ profileId: KID_ID, pin: '730185' }]);
  });

  it('remove face samples asks the main process for that person and that kind', async () => {
    const { invoke, user } = setup({ 'identity:biometric-clear': { ok: true, profile: owner } });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Remove face samples' }));
    await screen.findByText('Samples removed.');
    expect(called({ invoke }, 'identity:biometric-clear')).toEqual([{ profileId: OWNER_ID, modality: 'face' }]);
  });

  it('face and voice recognition goes off in one click, with no question', async () => {
    const { invoke, user } = setup({ 'identity:set-biometrics': { ok: true, status: { ...ON, biometrics: false } } });
    const toggle = (await screen.findByLabelText('Face and voice recognition')) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    expect(called({ invoke }, 'identity:set-biometrics')).toEqual([{ on: false }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByText('Face and voice recognition is off.');
    await waitFor(() => expect((screen.getByLabelText('Face and voice recognition') as HTMLInputElement).checked).toBe(false));
    // With it off there is no camera switch at all.
    expect(screen.queryByLabelText('Use the camera to see who is here')).toBeNull();
    // And a person's card offers neither a face scan nor a voice recording, and says why once.
    await user.click(screen.getByRole('button', { name: 'Manage Rahim' }));
    expect(screen.getByText('Face and voice recognition is off, so there is no face scan and no voice recording.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan face' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record voice' })).toBeNull();
  });

  it('the rules: "only note" until the main process says they apply; the line under it says what each does', async () => {
    const { invoke, user } = setup({ 'identity:set-policy-mode': (args: unknown) => ({ ok: true, status: { ...ON, policyMode: (args as { mode: string }).mode } }) });
    const note = (await screen.findByLabelText('Only note what the rules would do')) as HTMLInputElement;
    const apply = screen.getByLabelText('Apply the rules') as HTMLInputElement;
    expect(note.type).toBe('radio');
    expect([note.checked, apply.checked]).toEqual([true, false]);
    const group = screen.getByRole('group', { name: 'Before Jarvis uses a tool' }).closest('.nx-set-group')!;
    expect(group.textContent).toContain('Only note: the rules stop nothing');
    expect(group.textContent).toContain('written to the security log');
    expect(group.textContent).toContain('Apply: the rule is followed before each tool Jarvis uses');
    expect(group.textContent).toContain('someone Jarvis does not recognise (by face, voice or PIN) can only talk');
    await user.click(apply);
    await screen.findByText('The rules apply now.');
    expect(called({ invoke }, 'identity:set-policy-mode')).toEqual([{ mode: 'enforce' }]);
    await waitFor(() => expect((screen.getByLabelText('Apply the rules') as HTMLInputElement).checked).toBe(true));
    await user.click(screen.getByLabelText('Only note what the rules would do'));
    await screen.findByText('The rules only note now. They stop nothing.');
    expect(called({ invoke }, 'identity:set-policy-mode')).toEqual([{ mode: 'enforce' }, { mode: 'log' }]);
    await waitFor(() => expect((screen.getByLabelText('Only note what the rules would do') as HTMLInputElement).checked).toBe(true));
  });

  it('the rules show what the main process last said, also when another window changed them', async () => {
    const { emit } = setup({ 'identity:status': { ...ON, policyMode: 'enforce' } });
    await waitFor(() => expect((screen.getByLabelText('Apply the rules') as HTMLInputElement).checked).toBe(true));
    act(() => emit('identity:event', { type: 'changed', status: { ...ON, policyMode: 'log' } }));
    await waitFor(() => expect((screen.getByLabelText('Only note what the rules would do') as HTMLInputElement).checked).toBe(true));
  });

  it('applying the rules needs a proof like any other change: refused, it stays as it was and the proof form opens', async () => {
    const { invoke, user } = setup({
      'identity:status': { ...ON, state: state({ state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' }) },
      'identity:set-policy-mode': { ok: false, reason: 'prove_first' },
    });
    await user.click(await screen.findByLabelText('Apply the rules'));
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    const pin = await screen.findByLabelText('Your PIN');
    await waitFor(() => expect(document.activeElement).toBe(pin));
    expect(called({ invoke }, 'identity:set-policy-mode')).toEqual([{ mode: 'enforce' }]);
    expect((screen.getByLabelText('Apply the rules') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Only note what the rules would do') as HTMLInputElement).checked).toBe(true);
  });

  it('turning People off needs a proof when the main process says so', async () => {
    const { invoke, user } = setup({ 'identity:set-enabled': { ok: false, reason: 'prove_first' } });
    await user.click(await screen.findByRole('button', { name: 'Turn People off' }));
    await screen.findByLabelText('Your PIN');
    expect(invoke).toHaveBeenCalledWith('identity:set-enabled', { enabled: false });
  });

  it('a list that cannot be read is said plainly', async () => {
    setup({ 'identity:profiles': { ok: false, reason: 'forbidden' } });
    await screen.findByText('This can only be done in the main Jarvis window.');
    expect(screen.queryByRole('button', { name: 'Add a person' })).toBeNull();
  });

  it('a change made elsewhere (identity:event "changed") reads the list again', async () => {
    let people: unknown[] = [owner];
    const { emit } = setup({ 'identity:profiles': () => list(people) });
    await screen.findByRole('button', { name: 'Manage Rahim' });
    people = [owner, kid];
    act(() => emit('identity:event', { type: 'changed', status: ON }));
    await screen.findByRole('button', { name: 'Manage Mitu' });
  });

  // Version 1: the section is there only with the speaker-print model on this PC (or People already on).
  it('Settings opens it as its own section, beside Face Lock', async () => {
    const ipc = fakeBridge({ 'identity:status': { ...OFF, speakerModel: true } });
    render(<SettingsView ipc={createIpcClient(ipc.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="people" />);
    await screen.findByRole('heading', { name: 'People' });
    const tabs = [...document.querySelectorAll<HTMLElement>('.nx-settings-tab')].map((el) => el.dataset.section);
    expect(tabs.indexOf('people')).toBe(tabs.indexOf('facelock') + 1);
    await screen.findByRole('button', { name: 'Turn on People' });
  });

  const settings = (status: IdentityStatusRaw | { ok: false }, section: 'people' | 'safety' = 'safety') => {
    const ipc = fakeBridge({ 'identity:status': status });
    return render(<SettingsView ipc={createIpcClient(ipc.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />);
  };
  const tabs = () => [...document.querySelectorAll<HTMLElement>('.nx-settings-tab')].map((el) => el.dataset.section);
  const advancedOn = async () => {
    await userEvent.setup().click(document.querySelector('.nx-settings-advanced') as HTMLElement);
  };

  it('version 1: without the speaker model and with People off, Settings has no People section at all', async () => {
    localStorage.removeItem('jarvis-next:settings-advanced'); // start from the short list
    settings(OFF);
    await waitFor(() => expect(tabs()).toContain('safety'));
    expect(tabs()).not.toContain('people');
    await advancedOn();
    expect(tabs()).toContain('facelock');
    expect(tabs()).not.toContain('people');
    expect(screen.queryByRole('heading', { name: 'People' })).toBeNull();
  });

  it('version 1: asked to open People where it is not shown, Settings opens its first section instead', async () => {
    settings({ ...OFF, speakerModel: false }, 'people');
    await waitFor(() => expect(document.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section')).toBe('keys'));
    expect(tabs()).not.toContain('people');
    expect(screen.queryByRole('button', { name: 'Turn on People' })).toBeNull();
  });

  it('version 1: People already on stays reachable without the model, so it can be turned off', async () => {
    settings({ ...ON, speakerModel: false }, 'people');
    await screen.findByRole('heading', { name: 'People' });
    expect(tabs()).toContain('people');
  });

  it('version 1: a status that cannot be read shows no People section', async () => {
    settings({ ok: false });
    await waitFor(() => expect(tabs()).toContain('safety'));
    expect(tabs()).not.toContain('people');
  });
});

// ── the camera: made-up readings only, no camera, no model, no real face ────────────────────────

const PRINT = Array.from(unit(Array.from({ length: 128 }, (_, i) => Math.sin(i + 1))));
const frame = (): FaceFrame => ({ present: true, landmarks: [], box: { cx: 0.5, cy: 0.5, w: 0.3, h: 0.4 }, pose: { yaw: 0, pitch: 6, roll: 0 }, eyeL: 0.9, eyeR: 0.9, span: 0.15, luma: 120 });

function fakeEngine() {
  const log = { started: 0, on: false, why: '' };
  const engine: FaceEngine = {
    load: async () => {},
    start: async (_video, why) => {
      log.started += 1;
      log.on = true;
      log.why = why;
      return { label: 'Test Cam' };
    },
    stop: () => {
      log.on = false;
    },
    get cameraOn() {
      return log.on;
    },
    read: () => frame(),
    print: async () => Float32Array.from(PRINT),
    dispose: () => {
      log.on = false;
    },
  };
  return { make: () => engine, log };
}

/** A scan that is complete on its first reading (the real one is tested in facelock/scan.test.ts). */
const instantScan = () => {
  const templates = Array.from({ length: 5 }, () => [...PRINT]);
  const scan = { phase: 'search', hint: '', mapped: 0, blinked: false, pointing: -1, frame() { scan.phase = 'ready'; }, templates: () => (scan.phase === 'ready' ? templates : []), reset() { scan.phase = 'search'; } };
  return scan as unknown as EnrolScan;
};

describe('a person’s face scan', () => {
  beforeEach(() => setFaceMeshLoader(async () => ({ detect: () => [], close() {} })));

  it('is offered only with face consent, a face reader and recognition switched on', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    expect(screen.queryByRole('button', { name: 'Scan face' })).toBeNull();
    expect(screen.getByText('A face scan needs face consent first.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Manage Rahim' }));
    expect(screen.getByRole('button', { name: 'Scan face' })).toBeTruthy();
    act(() => setFaceMeshLoader(null));
    document.body.innerHTML = '';
    const b = setup();
    await b.user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    expect(screen.queryByRole('button', { name: 'Scan face' })).toBeNull();
    expect(screen.getByText(/cannot read a face right now, so there is no face scan/)).toBeTruthy();
  });

  it('says what is kept before the camera turns on, then sends only the face prints for that person', async () => {
    const eng = fakeEngine();
    const { invoke, user } = setup({ 'identity:face-enroll': { ok: true, profile: { ...owner, faceSamples: 5 } } }, { engine: eng.make, scan: instantScan });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Scan face' }));
    const dialog = screen.getByRole('dialog', { name: 'Scan a face: Rahim' });
    expect(dialog.textContent).toContain('No picture or video is kept');
    expect(dialog.textContent).toContain('replaces the face samples saved before');
    expect(eng.log.started).toBe(0);
    await user.click(within(dialog).getByRole('button', { name: 'Turn on the camera and start' }));
    await screen.findByText('Face saved: 5 samples.');
    // The camera was on under the People flag, and is off again.
    expect(eng.log.why).toBe('identity');
    expect(eng.log.on).toBe(false);
    const sent = called({ invoke }, 'identity:face-enroll') as { profileId: string; templates: number[][] }[];
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]).sort()).toEqual(['profileId', 'templates']);
    expect(sent[0].profileId).toBe(OWNER_ID);
    expect(sent[0].templates).toHaveLength(5);
    expect(sent[0].templates.every((v) => v.length === 128 && v.every((n) => typeof n === 'number'))).toBe(true);
  });

  it('a scan the main process refuses says why and offers to scan again; "not proven" leads to the proof', async () => {
    let n = 0;
    const { user } = setup({ 'identity:face-enroll': () => ((n += 1) === 1 ? { ok: false, reason: 'already_enrolled' } : { ok: false, reason: 'prove_first' }) }, { engine: fakeEngine().make, scan: instantScan });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Scan face' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the camera and start' }));
    await screen.findByText(/already saved for another person\. Nothing was saved\./);
    await user.click(screen.getByRole('button', { name: 'Scan again' }));
    await screen.findByText(/Prove it is you first/);
    await user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' })[0]);
    await screen.findByLabelText('Your PIN');
  });
});

describe('who is here: the camera watch', () => {
  const ALL: WatchInput = { enabled: true, biometrics: true, camera: true, locked: false, everySec: 20 };
  const FACE = [[PRINT, PRINT, PRINT]];

  function watchSetup(look: () => Look = () => FACE) {
    const ipc = fakeBridge({ 'identity:observe-faces': { ok: true }, 'identity:camera-off': { ok: true } });
    const sampler: Sampler & { looks: number; released: number } = {
      looks: 0,
      released: 0,
      sample: async () => {
        sampler.looks += 1;
        return look();
      },
      release: () => {
        sampler.released += 1;
      },
    };
    const watch = createIdentityWatch({ ipc: createIpcClient(ipc.bridge), sampler, minGapMs: 0 });
    return { ...ipc, sampler, watch };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('looks only when People, recognition and the camera switch are all on, and Jarvis is not locked', async () => {
    for (const off of ['enabled', 'biometrics', 'camera'] as const) {
      const w = watchSetup();
      w.watch.update({ ...ALL, [off]: false });
      await vi.advanceTimersByTimeAsync(65_000);
      expect({ off, looks: w.sampler.looks, calls: w.invoke.mock.calls.length }).toEqual({ off, looks: 0, calls: 0 });
      w.watch.dispose();
    }
    const locked = watchSetup();
    locked.watch.update({ ...ALL, locked: true });
    await vi.advanceTimersByTimeAsync(65_000);
    expect(locked.sampler.looks).toBe(0);
    expect(locked.invoke).not.toHaveBeenCalled();
    locked.watch.dispose();
  });

  it('looks once on start and then every N seconds, sending only lists of numbers', async () => {
    const w = watchSetup();
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(1);
    expect(called(w, 'identity:observe-faces')).toEqual([{ faces: FACE }]);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(w.sampler.looks).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.sampler.looks).toBe(2);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(w.sampler.looks).toBe(4);
    // A slower pace takes effect without a restart.
    w.watch.update({ ...ALL, everySec: 60 });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(w.sampler.looks).toBe(4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.sampler.looks).toBe(5);
    expect(w.invoke.mock.calls.every((c) => c[0] === 'identity:observe-faces')).toBe(true);
    w.watch.dispose();
  });

  it('nobody in view is sent as an empty list; an unclear look sends nothing', async () => {
    const empty = watchSetup(() => []);
    empty.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(empty, 'identity:observe-faces')).toEqual([{ faces: [] }]);
    empty.watch.dispose();
    const unclear = watchSetup(() => 'unclear');
    unclear.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(unclear.sampler.looks).toBe(1);
    expect(unclear.invoke).not.toHaveBeenCalled();
    unclear.watch.dispose();
  });

  it('switching any of the three off tells the main process the camera is off, and stops looking', async () => {
    for (const off of ['enabled', 'biometrics', 'camera', 'locked'] as const) {
      const w = watchSetup();
      w.watch.update(ALL);
      await vi.advanceTimersByTimeAsync(0);
      expect(w.invoke).not.toHaveBeenCalledWith('identity:camera-off');
      w.watch.update({ ...ALL, [off]: off === 'locked' });
      expect(called(w, 'identity:camera-off')).toHaveLength(1);
      expect(w.sampler.released).toBe(1);
      await vi.advanceTimersByTimeAsync(65_000);
      expect({ off, looks: w.sampler.looks }).toEqual({ off, looks: 1 });
      // Off twice is said once.
      w.watch.update({ ...ALL, [off]: off === 'locked' });
      expect(called(w, 'identity:camera-off')).toHaveLength(1);
      w.watch.dispose();
    }
  });

  it('unlocking, and the window getting the focus back, each look once; a hidden window is not looked from', async () => {
    const w = watchSetup();
    w.watch.update({ ...ALL, locked: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(0);
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(1);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sampler.looks).toBe(2);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      await vi.advanceTimersByTimeAsync(65_000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(w.sampler.looks).toBe(2);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(w.sampler.looks).toBe(3);
    } finally {
      hidden.mockRestore();
    }
    w.watch.dispose();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(65_000);
    expect(w.sampler.looks).toBe(3);
  });

  it('a camera that cannot be used is reported as "camera off", never as "nobody"', async () => {
    const w = watchSetup(() => null);
    w.watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.invoke).not.toHaveBeenCalledWith('identity:observe-faces', expect.anything());
    expect(called(w, 'identity:camera-off')).toHaveLength(1);
    w.watch.dispose();
  });

  it('a look that ends after the watch was switched off is thrown away', async () => {
    let finish: (look: Look) => void = () => {};
    const ipc = fakeBridge({});
    const sampler: Sampler = { sample: () => new Promise<Look>((resolve) => { finish = resolve; }), release: () => {} };
    const watch = createIdentityWatch({ ipc: createIpcClient(ipc.bridge), sampler, minGapMs: 0 });
    watch.update(ALL);
    await vi.advanceTimersByTimeAsync(0);
    watch.update({ ...ALL, camera: false });
    finish(FACE);
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.invoke).not.toHaveBeenCalledWith('identity:observe-faces', expect.anything());
    expect(called(ipc, 'identity:camera-off')).toHaveLength(1);
  });

  it('the hook follows the status: the switch the main process keeps, and someone to look for', async () => {
    const ipc = fakeBridge({});
    const client = createIpcClient(ipc.bridge);
    const sampler: Sampler = { sample: async () => FACE, release: () => {} };
    function Host({ status, locked }: { status: Parameters<typeof useIdentityWatch>[1]; locked: boolean }) {
      useIdentityWatch(client, status, locked, sampler);
      return null;
    }
    const LOOKING = { ...ON, faceReady: true, watch: { camera: true, everySec: 20 } };
    // A camera switch an earlier version kept in this browser profile starts nothing.
    localStorage.setItem('jarvis_identity_camera', '1');
    localStorage.setItem('jarvis_identity_camera_every', '5');
    const view = render(<Host status={readIdentity(ON)} locked={false} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.invoke).not.toHaveBeenCalled(); // the camera switch is off by default
    // On in the main process, but nobody has agreed to face recognition: nobody to look for.
    view.rerender(<Host status={readIdentity({ ...LOOKING, faceReady: false })} locked={false} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.invoke).not.toHaveBeenCalled();
    view.rerender(<Host status={readIdentity(LOOKING)} locked={false} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(called(ipc, 'identity:observe-faces')).toEqual([{ faces: FACE }]);
    view.rerender(<Host status={readIdentity({ ...LOOKING, biometrics: false })} locked={false} />);
    expect(called(ipc, 'identity:camera-off')).toHaveLength(1);
    view.rerender(<Host status={readIdentity(LOOKING)} locked={false} />);
    // The main process takes a look's result at most once every 2 s.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(called(ipc, 'identity:observe-faces')).toHaveLength(2);
    view.rerender(<Host status={readIdentity({ ...LOOKING, watch: { camera: false, everySec: 20 } })} locked={false} />);
    expect(called(ipc, 'identity:camera-off')).toHaveLength(2);
    view.unmount();
  });
});

describe('who is here: several faces in one look', () => {
  const p = (n: number) => [n];
  it('follows each face from picture to picture by where it is', () => {
    const { faces, unclear } = groupFaces([
      [{ cx: 0.3, cy: 0.5, print: p(1) }, { cx: 0.7, cy: 0.5, print: p(10) }],
      [{ cx: 0.72, cy: 0.5, print: p(11) }, { cx: 0.31, cy: 0.52, print: p(2) }],
      [{ cx: 0.32, cy: 0.5, print: p(3) }, { cx: 0.71, cy: 0.49, print: p(12) }],
    ]);
    expect(unclear).toBe(false);
    expect(faces).toEqual([[p(1), p(2), p(3)], [p(10), p(11), p(12)]]);
  });

  it('a face read only once is sent with its one print, never dropped; with no face read twice the look is unclear', () => {
    expect(groupFaces([[{ cx: 0.5, cy: 0.5, print: p(1) }], [{ cx: 0.5, cy: 0.5, print: p(2) }, { cx: 0.1, cy: 0.1, print: p(9) }], []])).toEqual({ faces: [[p(1), p(2)], [p(9)]], unclear: false });
    expect(groupFaces([[{ cx: 0.5, cy: 0.5, print: p(1) }], [], []])).toEqual({ faces: [[p(1)]], unclear: true });
    expect(groupFaces([[], [], []])).toEqual({ faces: [], unclear: false });
  });

  it('never sends more than four faces or four readings of one face', () => {
    const many = Array.from({ length: 6 }, () => Array.from({ length: 6 }, (_, i) => ({ cx: 0.1 + i * 0.25, cy: i % 2 ? 0.2 : 0.8, print: p(i) })));
    const { faces } = groupFaces(many);
    expect(faces.length).toBe(4);
    expect(faces.every((f) => f.length === 4)).toBe(true);
  });
});

describe('people: Bangla', () => {
  it('the section reads in Bangla', async () => {
    setLanguage('bn');
    setup({ 'identity:status': OFF });
    await screen.findByRole('button', { name: pt('people.turnOn') });
    expect(pt('people.turnOn')).toBe(PEOPLE_BN['people.turnOn']);
  });
});

// ── the shared interface: the spoken side, readiness, the watch, faults, short rows, the rules ───

const GUESS = { state: 'unknown', authenticated: false, profileId: null, name: '', role: 'guest' };

describe('people: what the main process says, read as it is', () => {
  it('the spoken side, readiness, the watch, a fault and lost keys are read; with People off nothing of them is believed', () => {
    const on = readIdentity({ ...ON, heard: { state: 'recognized', name: ' Mitu ', conflict: false, basis: 'voice' }, faceReady: true, voiceReady: 2, watch: { camera: true, everySec: 15 }, fault: '', keysLost: false });
    expect(on.heard).toEqual({ state: 'recognized', name: 'Mitu', conflict: false, basis: 'voice' });
    expect([on.faceReady, on.voiceReady]).toEqual([true, true]);
    expect(on.watch).toEqual({ camera: true, everySec: 15 });
    const off = readIdentity({ ...OFF, heard: { state: 'recognized', name: 'Mitu', conflict: true }, faceReady: true, watch: { camera: true, everySec: 10 }, keysLost: true, fault: 'cannot_open' });
    expect(off.heard).toEqual({ state: 'unknown', name: '', conflict: false, basis: 'none' });
    expect([off.faceReady, off.watch.camera]).toEqual([false, false]);
    // Why People may not be usable is said whatever else it says.
    expect([off.keysLost, off.fault]).toEqual([true, 'cannot_open']);
    // A pace the page does not offer (30, 60 from before) reads as one it does.
    expect(readIdentity({ ...ON, watch: { camera: true, everySec: 60 } }).watch.everySec).toBe(20);
    expect(readIdentity({ ...ON, voiceReady: 0 }).voiceReady).toBe(false);
  });

  it('a proof’s end is kept only while there is a proof; "still known from a proof" is a basis of its own', () => {
    expect(readIdentity({ ...ON, state: state({ proofUntil: 1_700_000_000_000 }) }).state.proofUntil).toBe(1_700_000_000_000);
    expect(readIdentity({ ...ON, state: state({ authenticated: false, state: 'recognized', proofUntil: 5 }) }).state.proofUntil).toBe(0);
    expect(readIdentity({ ...ON, state: state({ state: 'recognized', authenticated: false, basis: 'session' }) }).state.basis).toBe('session');
    expect(readIdentity({ ...ON, state: state({ basis: 'telepathy' }) }).state.basis).toBe('none');
  });
});

describe('identity chip: both sides', () => {
  const view = (s: Record<string, unknown>, heard?: Record<string, unknown>) => chipView(readIdentity({ ...ON, state: state(s), ...(heard ? { heard } : {}) }));

  it('shows who is speaking when that is not the person at the screen, and warns when the voice cannot be told', () => {
    // Nothing heard yet: only the screen.
    expect(view({})).toMatchObject({ text: 'Rahim', speaking: '' });
    expect(view({})!.title).not.toContain('Speaking');
    // The same person at the screen and speaking: said once.
    expect(view({}, { state: 'recognized', name: 'Rahim', basis: 'voice' })).toMatchObject({ text: 'Rahim', speaking: '' });
    // Nobody at the screen, Mitu speaking (the watch is off): her name, after the microphone.
    const mitu = view(GUESS, { state: 'recognized', name: 'Mitu', basis: 'voice' })!;
    expect(mitu).toMatchObject({ text: 'Guest', speaking: 'Mitu', warn: false });
    expect(mitu.title).toContain('Speaking: Mitu · recognised');
    // Rahim at the screen, a voice nobody can tell: warned.
    expect(view({}, { state: 'ambiguous', name: '', basis: 'voice' })).toMatchObject({ text: 'Rahim', speaking: 'Not sure who', warn: true });
    // Face and voice point at different people: warned, also when only the spoken side says so.
    const both = view({}, { state: 'ambiguous', conflict: true, basis: 'voice' })!;
    expect(both.warn).toBe(true);
    expect(both.title).toContain('the face and the voice point at different people');
    // A voice nobody knows.
    expect(view({}, { state: 'unknown', basis: 'voice' })).toMatchObject({ speaking: 'nobody Jarvis knows' });
  });

  it('draws the speaker after a microphone', () => {
    render(<IdentityChip status={readIdentity({ ...ON, state: state(GUESS), heard: { state: 'recognized', name: 'Mitu', basis: 'voice' } })} onOpen={() => {}} />);
    const chip = screen.getByRole('button');
    expect(chip.textContent).toBe('GuestMitu');
    expect(chip.querySelector('.nx-idchip-voice')).toBeTruthy();
  });

  it('a "maybe" or "cannot tell" shows no role of the person guessed at: the rules treat it as a guest', () => {
    const maybe = view({ state: 'candidate', authenticated: false, name: 'Rahim', role: 'owner' })!;
    expect(maybe.text).toBe('Not sure who');
    expect(maybe.title).not.toContain('Owner');
    expect(maybe.title).toContain('Guest');
    expect(view({ state: 'ambiguous', authenticated: false, name: 'Rahim', role: 'owner' })!.title).not.toContain('Owner');
    expect(view({ state: 'recognized', authenticated: false })!.title).toContain('Owner');
  });

  it('a proof that ran out by time: still known, said so, never proven', () => {
    const v = view({ state: 'recognized', authenticated: false, basis: 'session' })!;
    expect(v).toMatchObject({ text: 'Rahim', proven: false });
    expect(v.title).toContain('still known from a proof that ran out (not proven)');
  });
});

describe('the status is never older than the main process', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('is read again just after the proof runs out, and the chip follows', async () => {
    const until = Date.now() + 60_000;
    let proven = true;
    const ipc = fakeBridge({ 'identity:status': () => (proven ? { ...ON, state: state({ proofUntil: until }) } : { ...ON, state: state({ state: 'recognized', authenticated: false, basis: 'session' }) }) });
    function Host() {
      const identity = useIdentity(createIpcClientOnce(ipc.bridge));
      return <IdentityChip status={identity.status} onOpen={() => {}} />;
    }
    render(<Host />);
    await waitFor(() => expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Proven'));
    const reads = called(ipc, 'identity:status').length;
    proven = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50_000);
    });
    expect(called(ipc, 'identity:status')).toHaveLength(reads);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(called(ipc, 'identity:status')).toHaveLength(reads + 1);
    await waitFor(() => expect(screen.getByRole('button').getAttribute('aria-label')).toContain('Not proven'));
  });
});

describe('people settings: the shared interface', () => {
  it('a refusal reads the status again: a proof that ended shows as ended', async () => {
    let proven = true;
    const { invoke, user } = setup({
      'identity:status': () => (proven ? ON : { ...ON, state: state(GUESS) }),
      'identity:permission-set': () => {
        proven = false;
        return { ok: false, reason: 'prove_first' };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    const before = called({ invoke }, 'identity:status').length;
    pick(screen.getByLabelText('Payments'), 'allow');
    await screen.findByText(/Prove it is you first/);
    await waitFor(() => expect(called({ invoke }, 'identity:status').length).toBeGreaterThan(before));
    await screen.findByText(/Guest · Guest · not recognised · Not proven/);
    expect(screen.queryByRole('button', { name: 'End proof' })).toBeNull();
  });

  it('"not allowed" says this person may not, proven or not, and does not send them to prove again', async () => {
    const kidProven = { ...ON, state: state({ profileId: KID_ID, name: 'Mitu', role: 'family' }) };
    const { user } = setup({ 'identity:status': kidProven, 'identity:profiles': list([owner, { ...kid, hasPin: true }]), 'identity:set-policy-mode': { ok: false, reason: 'not_allowed' } });
    await user.click(await screen.findByLabelText('Apply the rules'));
    await screen.findByText('This person may not do that, proven or not.');
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
    expect(screen.getByRole('button', { name: 'Prove it is you' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('the Now line names the voice too, and shows no role for a guess', async () => {
    setup({ 'identity:status': { ...ON, state: state({ state: 'candidate', authenticated: false, name: 'Rahim', role: 'owner' }), heard: { state: 'recognized', name: 'Mitu', basis: 'voice' } } });
    const now = await screen.findByText(/Not sure who · Guest · maybe, not sure · Not proven/);
    expect(now.textContent).not.toContain('Owner');
    expect(screen.getByText(/Speaking: Mitu · recognised/)).toBeTruthy();
  });

  it('the person chosen in "Prove it is you" stays as it was when the form opened', async () => {
    const both = list([owner, { ...kid, hasPin: true }]);
    const { emit, invoke, user } = setup({ 'identity:status': { ...ON, state: state(GUESS) }, 'identity:profiles': both, 'identity:authenticate': { ok: false, reason: 'wrong_pin', attemptsLeft: 4 } });
    await user.click(await screen.findByRole('button', { name: 'Prove it is you' }));
    const who = await screen.findByLabelText('Who are you?');
    await waitFor(() => expect(who.textContent).toContain('Rahim'));
    // A look names Mitu while the owner types.
    act(() => emit('identity:event', { type: 'state', status: { ...ON, state: state({ state: 'recognized', authenticated: false, profileId: KID_ID, name: 'Mitu', role: 'family' }) } }));
    await screen.findByText(/Mitu · Family · recognised · Not proven/);
    await user.type(screen.getByLabelText('Your PIN'), '482913');
    expect(screen.getByLabelText('Who are you?').textContent).toContain('Rahim');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText(/That PIN is not right/);
    expect(called({ invoke }, 'identity:authenticate')).toEqual([{ profileId: OWNER_ID, pin: '482913' }]);
  });

  it('a PIN typed in "Set PIN" and then cancelled is gone when the panel opens again', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New PIN (6 digits)')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    expect((screen.getByLabelText('New PIN (6 digits)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('PIN again') as HTMLInputElement).value).toBe('');
    // Closed with its own button, the same.
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    expect((screen.getByLabelText('New PIN (6 digits)') as HTMLInputElement).value).toBe('');
  });

  it('one’s own PIN: the current PIN is asked too and sent with the new one; someone else’s is not asked for it', async () => {
    const { invoke, user } = setup({ 'identity:pin-set': { ok: true, profile: owner } });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    await user.click(screen.getByRole('button', { name: 'Set PIN' }));
    await user.type(screen.getByLabelText('New PIN (6 digits)'), '730185');
    await user.type(screen.getByLabelText('PIN again'), '730185');
    await user.click(screen.getByRole('button', { name: 'Save the PIN' }));
    await screen.findByText('Type your current PIN as well: changing your own PIN needs it.');
    expect(called({ invoke }, 'identity:pin-set')).toEqual([]);
    await user.type(screen.getByLabelText('Your current PIN'), '482913');
    await user.click(screen.getByRole('button', { name: 'Save the PIN' }));
    await screen.findByText('PIN saved.');
    expect(called({ invoke }, 'identity:pin-set')).toEqual([{ profileId: OWNER_ID, pin: '730185', currentPin: '482913' }]);
    expect(document.body.textContent).not.toContain('482913');
    await user.click(screen.getByRole('button', { name: 'Manage Mitu' }));
    await user.click(screen.getAllByRole('button', { name: 'Set PIN' })[1]);
    expect(screen.queryByLabelText('Your current PIN')).toBeNull();
  });

  it('a consent given to an older wording: said, and the person is asked again with the new one', async () => {
    // The shape main sends (store.js consents.of): an outdated consent is no longer granted.
    const outdated = { ...owner, consent: { face: { granted: false, outdated: true } }, consentOutdated: { face: true } };
    const { invoke, user } = setup({ 'identity:profiles': list([outdated, kid]), 'identity:consent-set': { ok: true, profile: owner } });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    expect(screen.getByText('The wording of this consent changed after Rahim agreed. Read the new wording with them and ask again.')).toBeTruthy();
    expect((screen.getByLabelText('Recognise by face') as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Ask again' }));
    const dialog = screen.getByRole('dialog', { name: 'Consent: face' });
    await user.click(within(dialog).getByRole('button', { name: 'They agree' }));
    await screen.findByText('Consent recorded.');
    expect(called({ invoke }, 'identity:consent-set')).toEqual([{ profileId: OWNER_ID, modality: 'face', granted: true, textVersion: '2026-12-16' }]);
  });

  it('each permission says "after proof" where the main process says so, what it covers, and which stage is in force', async () => {
    const actions = [...ACTIONS, 'run_command', 'change_files', 'control_screen', 'personal_accounts'];
    const rahim = { ...owner, permissions: { ...owner.permissions, delete_files: 'allow', run_command: 'confirm', change_files: 'allow', control_screen: 'allow', personal_accounts: 'allow' }, needsProof: { delete_files: true, manage_people: true } };
    const { user } = setup({ 'identity:profiles': { ...list([rahim, kid]), actions } });
    await user.click(await screen.findByRole('button', { name: 'Manage Rahim' }));
    const row = (label: string) => screen.getByLabelText(label).closest('.nx-perm-row')!.textContent;
    expect(row('Delete files')).toContain('Now: Allow, after proof');
    expect(row('Delete files')).toContain('Delete files or folders.');
    // "Needs proof" already says so; it is not said twice.
    expect(row('Add, change or remove people')).toContain('Now: Needs proof');
    expect(row('Add, change or remove people')).not.toContain('after proof');
    expect(row('Everyday actions (apps, pages, media, reminders)')).toContain('Now: Allow');
    expect(row('Everyday actions (apps, pages, media, reminders)')).not.toContain('after proof');
    expect(row('Run commands')).toContain('Now: Ask first');
    expect(row('Run commands')).toContain('not on the short list of harmless ones');
    expect(row('Create or change files')).toContain('Create a file or change one.');
    expect(row('Control the screen and browser')).toContain('Move the mouse, type, read the screen');
    expect(row('Mail, calendar and other accounts')).toContain('Mail, calendar, connected services');
    expect(screen.getByText('The rules only note for now (see Rules below): what is shown here stops nothing yet.')).toBeTruthy();
  });

  it('with the rules applied the permissions say they are followed, and the rules say what is in force', async () => {
    const { user } = setup({ 'identity:status': { ...ON, policyMode: 'enforce' } });
    expect((await screen.findByText('In force now')).parentElement!.textContent).toContain('Apply the rules');
    await user.click(await screen.findByRole('button', { name: 'Manage Mitu' }));
    expect(screen.getByText('The rules apply (see Rules below): what is shown here is followed.')).toBeTruthy();
  });

  it('someone not proven sees names and roles only, no card to open, and can prove who they are from a row', async () => {
    const short = (p: typeof owner | typeof kid) => ({ id: p.id, name: p.nickname || p.name, role: p.role, enabled: true, hasPin: true, reduced: true });
    const { invoke, user } = setup({ 'identity:status': { ...ON, state: state(GUESS) }, 'identity:profiles': list([short(owner), short(kid)]), 'identity:authenticate': { ok: false, reason: 'wrong_pin', attemptsLeft: 3 } });
    await screen.findByText('You are not proven, so only names and roles are shown. Prove who you are to see more and to change anything.');
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['RahimOwnerProve you are Rahim', 'MituFamilyProve you are Mitu']);
    expect(screen.queryByRole('button', { name: /^Manage/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a person' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Prove you are Mitu' }));
    const pin = await screen.findByLabelText('Your PIN');
    await waitFor(() => expect(document.activeElement).toBe(pin));
    expect(screen.getByLabelText('Who are you?').textContent).toContain('Mitu');
    await user.type(pin, '730185');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText(/That PIN is not right/);
    expect(called({ invoke }, 'identity:authenticate')).toEqual([{ profileId: KID_ID, pin: '730185' }]);
  });

  it('a proven person who manages nobody: their own card, and names and roles of the others', async () => {
    const kidProven = { ...ON, state: state({ profileId: KID_ID, name: 'Mitu', role: 'family' }) };
    setup({ 'identity:status': kidProven, 'identity:profiles': list([{ id: OWNER_ID, name: 'Rahim', role: 'owner', enabled: true, hasPin: true, reduced: true }, { ...kid, hasPin: true }]) });
    await screen.findByText('Of the people you may not manage, only names and roles are shown to you.');
    expect(screen.getByRole('button', { name: 'Manage Mitu' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage Rahim' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a person' })).toBeNull();
  });

  it('what can be recognised and whether the camera looks are said as the main process says them', async () => {
    setup({ 'identity:status': { ...ON, faceReady: false, voiceReady: true, watch: { camera: false, everySec: 20 } } });
    await screen.findByText('Face: nobody can be recognised by face yet. Someone has to agree to it and have their face scanned.');
    expect(screen.getByText('Voice: at least one person can be recognised by voice.')).toBeTruthy();
    expect(screen.getByText('Camera: not used to see who is here.')).toBeTruthy();
    document.body.innerHTML = '';
    setup({ 'identity:status': { ...ON, faceReady: true, voiceReady: false, watch: { camera: true, everySec: 15 } } });
    await screen.findByText('Face: at least one person can be recognised by face.');
    expect(screen.getByText('Camera: a short look every 15 seconds while the Jarvis window is visible.')).toBeTruthy();
    // Switched on, but nobody can be recognised by face: the camera does not look, and it is not said that it does.
    document.body.innerHTML = '';
    setup({ 'identity:status': { ...ON, faceReady: false, voiceReady: false, watch: { camera: true, everySec: 15 } } });
    await screen.findByText('Camera: switched on, but it does not look: there is nobody to look for yet.');
    expect(screen.queryByText(/a short look every/)).toBeNull();
    // With recognition off none of this is said.
    document.body.innerHTML = '';
    setup({ 'identity:status': { ...ON, biometrics: false, faceReady: true } });
    await screen.findByLabelText('Face and voice recognition');
    expect(screen.queryByText(/^Face: /)).toBeNull();
  });

  it('a store that cannot be opened is said first', async () => {
    setup({ 'identity:status': { ...OFF, hasOwner: true, fault: 'cannot_open' } });
    expect((await screen.findByRole('alert')).textContent).toContain('its records on this PC cannot be opened right now');
  });

  it('lost keys: said first, and starting again is asked once, in plain words, before anything is sent', async () => {
    const { invoke, user } = setup({ 'identity:status': { ...OFF, hasOwner: true, keysLost: true }, 'identity:reset': { ok: true, status: { ...OFF } } });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The keys to People’s records are lost');
    expect(alert.textContent).toContain('nobody can prove who they are');
    // No PIN can be checked, so no form asks for one.
    expect(screen.queryByRole('button', { name: 'Turn on People' })).toBeNull();
    await user.click(within(alert).getByRole('button', { name: 'Start People again…' }));
    const dialog = screen.getByRole('dialog', { name: 'Start People again?' });
    expect(dialog.textContent).toContain('This cannot be undone.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(invoke).not.toHaveBeenCalledWith('identity:reset', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Start People again…' }));
    await user.click(screen.getByRole('button', { name: 'Delete and start again' }));
    await screen.findByText('People was started again. Turn it on to set it up.');
    expect(called({ invoke }, 'identity:reset')).toEqual([{ confirm: true }]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start People again…' })).toBeNull());
  });
});

describe('people settings: the camera switch, kept by the main process', () => {
  beforeEach(() => setFaceMeshLoader(async () => ({ detect: () => [], close() {} })));

  it('while nobody has agreed to face recognition it cannot be switched on, and says why', async () => {
    const { invoke } = setup({ 'identity:status': { ...ON, faceReady: false } });
    const toggle = (await screen.findByLabelText('Use the camera to see who is here')) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(screen.getByText(/Nobody has agreed to face recognition and had their face scanned/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('identity:set-watch', expect.anything());
  });

  it('switching it and choosing how often ask the main process, and show what it answers', async () => {
    const READY = { ...ON, faceReady: true, watch: { camera: false, everySec: 20 } };
    const { invoke, user } = setup({ 'identity:status': READY, 'identity:set-watch': (a: unknown) => ({ ok: true, status: { ...READY, watch: { ...READY.watch, camera: true, ...(a as object) } } }) });
    const toggle = (await screen.findByLabelText('Use the camera to see who is here')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByLabelText('Look every')).toBeNull();
    await user.click(toggle);
    await screen.findByText('The camera now looks who is here.');
    await waitFor(() => expect((screen.getByLabelText('Use the camera to see who is here') as HTMLInputElement).checked).toBe(true));
    const every = screen.getByLabelText('Look every');
    expect(valuesOf(every)).toEqual(['10', '15', '20']);
    pick(every, '15');
    await waitFor(() => expect(called({ invoke }, 'identity:set-watch')).toEqual([{ camera: true }, { everySec: 15 }]));
  });

  it('refused for want of a proof: it stays as it was and the proof form opens', async () => {
    const { user } = setup({ 'identity:status': { ...ON, faceReady: true, state: state(GUESS) }, 'identity:set-watch': { ok: false, reason: 'prove_first' } });
    await user.click(await screen.findByLabelText('Use the camera to see who is here'));
    await screen.findByLabelText('Your PIN');
    expect((screen.getByLabelText('Use the camera to see who is here') as HTMLInputElement).checked).toBe(false);
  });
});

describe('saved keys: People’s rules', () => {
  function keySetup(answers: Record<string, unknown>) {
    const ipc = fakeBridge({ 'facelock:status': { locked: false }, 'identity:status': { ...ON, state: state(GUESS) }, 'identity:profiles': list(), ...answers });
    const client = createIpcClient(ipc.bridge);
    function Row() {
      const reveal = useSavedKey(client, 'gemini', 'keys:show-saved');
      return <SavedKey reveal={reveal} label="Gemini" available />;
    }
    render(<Row />);
    return { ...ipc, user: userEvent.setup() };
  }
  const showKey = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: 'Show the saved Gemini key' }));
    await user.click(screen.getByRole('button', { name: 'Show key' }));
  };

  it('"prove first" brings the proof form under the row; after a proof it says to try again', async () => {
    const { invoke, user } = keySetup({ 'keys:show-saved': { ok: false, code: 'prove_first', message: 'Prove it is you first.' }, 'identity:authenticate': { ok: true, status: ON } });
    await showKey(user);
    await screen.findByText('Prove it is you first: choose your name below and type your PIN.');
    const pin = await screen.findByLabelText('Your PIN');
    expect(document.querySelector('[data-saved-key]')).toBeNull();
    await user.type(pin, '482913');
    await user.click(screen.getByRole('button', { name: 'Prove' }));
    await screen.findByText('Proven. Now try again.');
    expect(called({ invoke }, 'identity:authenticate')).toEqual([{ profileId: OWNER_ID, pin: '482913' }]);
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });

  it('"not allowed" and "the rules could not be asked" are said, with no proof form; a channel the preload blocked is a plain failure', async () => {
    const a = keySetup({ 'keys:show-saved': { ok: false, code: 'not_allowed', message: 'Not allowed for this person.' } });
    await showKey(a.user);
    await screen.findByText('This person may not do that, proven or not.');
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
    document.body.innerHTML = '';
    const b = keySetup({ 'keys:copy-saved': { ok: false, code: 'store_fault' }, 'keys:show-saved': { ok: true, key: 'AIzaSyExampleKey123' } });
    await showKey(b.user);
    await b.user.click(await screen.findByRole('button', { name: 'Copy the saved Gemini key' }));
    await screen.findByText('People’s records could not be read, so nothing was allowed. Try again in a moment.');
    document.body.innerHTML = '';
    const c = keySetup({ 'keys:show-saved': { ok: false, code: 'not_allowed', message: "Error invoking remote method 'keys:show-saved': blocked by preload allowlist" } });
    await showKey(c.user);
    await waitFor(() => expect(document.querySelector('.nx-set-hint[role="status"]')).toBeTruthy());
    expect(document.body.textContent).not.toContain('This person may not do that');
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });
});
