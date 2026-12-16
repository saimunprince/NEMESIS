import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import type { IdentityStateRaw, IdentityStatusRaw } from '../../types/ipc';
import { PeopleSection } from './PeopleSection';
import { memoryKeptText, memoryReplyText, readIdentity, readMemoryInfo, replyText } from './logic';
import { PEOPLE_BN, PEOPLE_EN } from './strings';

// Each person's own memory. The main process is a table of made-up answers; no memory exists here,
// and the only things about one that ever reach the page are numbers.

const OWNER_ID = 'aaaaaaaa11111111';
const KID_ID = 'bbbbbbbb22222222';

const state = (over: Record<string, unknown> = {}): IdentityStateRaw => ({ state: 'authenticated', profileId: OWNER_ID, name: 'Rahim', role: 'owner', authenticated: true, proofMethod: 'pin', conflict: false, faceCount: 0, unknownFaces: 0, ...over });
const nobody = state({ state: 'unknown', authenticated: false, proofMethod: '', profileId: null, name: '', role: 'guest' });
const ON: IdentityStatusRaw = { supported: true, available: true, enabled: true, hasOwner: true, biometrics: true, personMemory: true, consentTextVersion: '2026-12-16', pinLength: 6, state: state() };
const OFF: IdentityStatusRaw = { supported: true, available: true, enabled: false, hasOwner: true, biometrics: false, consentTextVersion: '2026-12-16', pinLength: 6, state: { state: 'unknown' } };

const yes = { memory: { granted: true } };
const owner = { id: OWNER_ID, name: 'Rahim Uddin', nickname: 'Rahim', relationship: 'self', role: 'owner', language: '', style: 'short', enabled: true, privateWithOthers: false, consent: yes, faceSamples: 0, voiceSamples: 0, hasPin: true, overrides: {}, permissions: {} };
const kid = { id: KID_ID, name: 'Mitu', nickname: '', relationship: 'daughter', role: 'family', language: 'bn', style: '', enabled: true, privateWithOthers: false, consent: yes, faceSamples: 0, voiceSamples: 0, hasPin: true, overrides: {}, permissions: {} };
const list = (profiles: unknown[] = [owner, kid]) => ({ ok: true, profiles, roles: ['owner', 'admin', 'family'], actions: [], effects: ['allow', 'deny'] });
const info = (over: Record<string, unknown> = {}) => ({ ok: true, info: { profileId: KID_ID, ownStore: true, consent: true, kept: true, paused: false, memories: 12, conversations: 3, turns: 40, notes: 2, ...over } });

const KEPT = 'Memories: 12 · Conversations: 3 · Messages: 40 · Notes: 2';
const SWITCH = 'Each person has their own memory';
const PROVE_FIRST = 'Prove it is you first: choose your name below and type your PIN.';

function setup(answers: Record<string, unknown> = {}) {
  const ipc = fakeBridge({ 'identity:status': ON, 'identity:profiles': list(), 'identity:memory-info': info(), ...answers });
  render(<PeopleSection ipc={createIpcClient(ipc.bridge)} />);
  const user = userEvent.setup();
  /** Opens one person's card and gives back the card. */
  const open = async (name = 'Mitu') => {
    await user.click(await screen.findByRole('button', { name: `Manage ${name}` }));
    return screen.getByRole('heading', { name: `Memory kept for ${name}` }).closest('li') as HTMLElement;
  };
  return { ...ipc, user, open };
}

const called = (ipc: { invoke: { mock: { calls: unknown[][] } } }, channel: string) => ipc.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);
/** The PIN form of "Prove it is you" opened, with its box in focus. */
const proofOpened = async () => {
  const pin = await screen.findByLabelText('Your PIN');
  await waitFor(() => expect(document.activeElement).toBe(pin));
};

afterEach(() => setLanguage('en'));

describe('own memory: words and numbers', () => {
  it('"each person has their own memory" is believed only while People is on', () => {
    expect(readIdentity(ON).personMemory).toBe(true);
    expect(readIdentity({ ...ON, personMemory: undefined }).personMemory).toBe(false);
    expect(readIdentity({ ...ON, personMemory: 'yes' as never }).personMemory).toBe(false);
    expect(readIdentity({ ...OFF, personMemory: true }).personMemory).toBe(false);
    expect(readIdentity(null).personMemory).toBe(false);
  });

  it('only numbers are read from what the main process says about a memory', () => {
    expect(readMemoryInfo(null)).toBeNull();
    expect(readMemoryInfo('x' as never)).toBeNull();
    const read = readMemoryInfo({ ...info().info, memories: -4, conversations: 2.9, turns: 'many', notes: Number.NaN, text: 'what she said' } as never)!;
    expect(read).toEqual({ ownStore: true, consent: true, kept: true, paused: false, memories: 0, conversations: 2, turns: 0, notes: 0 });
    expect(JSON.stringify(read)).not.toContain('what she said');
    expect(memoryKeptText(readMemoryInfo(info().info)!)).toBe(KEPT);
    expect(memoryKeptText(readMemoryInfo(info({ kept: false }).info)!)).toBe('Nothing is kept for this person.');
  });

  it('a refused memory request says who may do that one thing, in both languages', () => {
    for (const lang of ['en', 'bn'] as const) {
      setLanguage(lang);
      const table = lang === 'en' ? PEOPLE_EN : PEOPLE_BN;
      const no = { ok: false, reason: 'not_yours' };
      const said = (['info', 'export', 'pause', 'delete'] as const).map((act) => memoryReplyText(no, act, 'Mitu'));
      expect(new Set(said).size).toBe(4);
      expect(said.every((s) => s.includes('Mitu') && !s.includes('{name}'))).toBe(true);
      expect(said[1]).toBe(table['people.mem.notYours.export'].replace('{name}', 'Mitu'));
      // The same words mean something else here than elsewhere on the page.
      expect(memoryReplyText({ ok: false, reason: 'cancelled' }, 'export', 'Mitu')).toBe(table['people.mem.exportCancelled']);
      expect(memoryReplyText({ ok: false, reason: 'unavailable' }, 'pause', 'Mitu')).toBe(table['people.mem.unavailable']);
      expect(replyText({ ok: false, reason: 'cancelled' })).toBe(table['people.r.cancelled']);
      // A count that could not be read changed nothing, and is not said to have.
      expect(memoryReplyText(undefined, 'info', 'Mitu')).toBe(table['people.mem.noInfo']);
      expect(memoryReplyText({ ok: false, reason: 'error' }, 'info', 'Mitu')).toBe(table['people.mem.noInfo']);
      expect(memoryReplyText({ ok: false, reason: 'error' }, 'delete', 'Mitu')).toBe(table['people.r.error']);
      for (const reason of ['nothing_kept', 'owner_memory', 'not_deleted', 'prove_first', 'not_found', 'disabled'] as const) {
        expect(memoryReplyText({ ok: false, reason }, 'delete', 'Mitu')).toBe(table[`people.r.${reason}`]);
      }
      expect(memoryReplyText({ ok: false, reason: 'bad_file' }, 'export', 'Mitu')).toBe(table['people.r.not_saved']);
    }
  });
});

describe('own memory: the switch', () => {
  it('off at first, with an honest account of what it changes', async () => {
    setup({ 'identity:status': { ...ON, personMemory: false } });
    const toggle = (await screen.findByLabelText(SWITCH)) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    const group = toggle.closest('.nx-set-group')!;
    expect(group.textContent).toContain('Jarvis reads and writes only the memory of the person it recognises');
    expect(group.textContent).toContain('only if that person agreed to a memory (the owner too)');
    expect(group.textContent).toContain('When it does not know who is speaking, it uses no memory at all.');
    expect(group.textContent).toContain('The owner’s memory is the memory Jarvis already has: nothing is moved.');
    expect(group.textContent).toContain('The chat list on screen is still one list for the signed-in account.');
    expect(group.textContent).toContain('Off: one memory for the account, as before.');
    // Who has agreed matters only while it is on.
    expect(group.textContent).not.toContain('Agreed to a memory');
  });

  it('switching it on and off asks the main process and shows what it answers', async () => {
    const s = setup({
      'identity:status': { ...ON, personMemory: false },
      'identity:set-person-memory': (args: unknown) => ({ ok: true, status: { ...ON, personMemory: (args as { on: boolean }).on } }),
    });
    await s.user.click(await screen.findByLabelText(SWITCH));
    await screen.findByText('Each person now has their own memory.');
    await waitFor(() => expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(true));
    await s.user.click(screen.getByLabelText(SWITCH));
    // Switching it off deletes nothing, and says so.
    await screen.findByText('Jarvis uses one memory for the account again. What was kept for each person stays stored.');
    expect(called(s, 'identity:set-person-memory')).toEqual([{ on: true }, { on: false }]);
    await waitFor(() => expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false));
  });

  it('needs a proof like the other switches: refused, it stays off and the PIN form opens', async () => {
    const s = setup({ 'identity:status': { ...ON, personMemory: false, state: nobody }, 'identity:set-person-memory': { ok: false, reason: 'prove_first' } });
    await s.user.click(await screen.findByLabelText(SWITCH));
    await screen.findByText(PROVE_FIRST);
    await proofOpened();
    expect((screen.getByLabelText(SWITCH) as HTMLInputElement).checked).toBe(false);
  });

  it('while it is on, it says who has agreed to a memory: nobody else has one, the owner included', async () => {
    const bare = (p: object) => ({ ...p, consent: {} });
    setup({ 'identity:profiles': list([bare(owner), bare(kid)]) });
    await screen.findByText('Nobody has agreed to a memory yet, so Jarvis uses no memory at all. Each person agrees on their own card, under Consent.');
    document.body.innerHTML = '';
    setup({ 'identity:profiles': list([bare(owner), kid]) });
    await screen.findByText('Agreed to a memory: Mitu.');
    expect(screen.getByText('The owner has not agreed to a memory, so Jarvis is not using the memory it already has. The owner agrees on their own card, under Consent.')).toBeTruthy();
    document.body.innerHTML = '';
    // A disabled person is not recognised, so their yes gives them no memory now.
    setup({ 'identity:profiles': list([owner, { ...kid, enabled: false }]) });
    await screen.findByText('Agreed to a memory: Rahim.');
    expect(screen.queryByText(/The owner has not agreed/)).toBeNull();
  });

  it('the memory consent wording says so when a memory of their own is not being kept', async () => {
    const s = setup({ 'identity:status': { ...ON, personMemory: false }, 'identity:profiles': list([owner, { ...kid, consent: {} }]) });
    await s.open();
    await s.user.click(screen.getByLabelText('Keep a memory for this person'));
    const dialog = screen.getByRole('dialog', { name: 'Consent: memory' });
    expect(dialog.textContent).toContain('“Each person has their own memory” is off: Jarvis uses the one memory of the account for everyone');
    await s.user.click(within(dialog).getByRole('button', { name: 'Not now' }));
    expect(called(s, 'identity:consent-set')).toEqual([]);
  });
});

describe('own memory: on a person’s card', () => {
  it('shows how much is kept as numbers, and nothing else of it', async () => {
    const s = setup({ 'identity:memory-info': info({ text: 'SECRET words', items: ['SECRET item'] }) });
    const card = await s.open();
    await within(card).findByText(KEPT);
    expect(within(card).getByText('Numbers only: this page is never told what the memory says.')).toBeTruthy();
    expect(called(s, 'identity:memory-info')).toEqual([{ profileId: KID_ID }]);
    expect(document.body.textContent).not.toContain('SECRET');
    // Asked once for an opened card: not on a timer.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(called(s, 'identity:memory-info')).toHaveLength(1);
  });

  it('nothing kept is said as that; no memory consent is said too', async () => {
    const s = setup({ 'identity:memory-info': info({ kept: false, consent: false, memories: 0, conversations: 0, turns: 0, notes: 0 }), 'identity:profiles': list([owner, { ...kid, consent: {} }]) });
    const card = await s.open();
    await within(card).findByText('Nothing is kept for this person.');
    expect(within(card).getByText('Mitu has not agreed to a memory (the consent switch above), so Jarvis reads and keeps nothing for them.')).toBeTruthy();
  });

  it('with the switch off the card says that the one memory of the account is in use', async () => {
    const s = setup({ 'identity:status': { ...ON, personMemory: false }, 'identity:profiles': list([owner, { ...kid, consent: {} }]) });
    const card = await s.open();
    await within(card).findByText(KEPT);
    expect(within(card).getByText(/“Each person has their own memory” is off: Jarvis uses the one memory of the account for everyone/)).toBeTruthy();
    expect(within(card).queryByText(/has not agreed to a memory/)).toBeNull();
  });

  it('the numbers are for the person, the owner or an admin: anyone else is told so, with no switch to pause and no form thrown open', async () => {
    const s = setup({ 'identity:status': { ...ON, state: nobody }, 'identity:memory-info': { ok: false, reason: 'not_yours' } });
    const card = await s.open();
    await within(card).findByText('How much is kept is shown only to Mitu, the owner or an admin: Jarvis must recognise one of them at the screen, or they prove who they are.');
    expect(within(card).queryByLabelText('Pause this memory')).toBeNull();
    expect(within(card).queryByText(/Memories:/)).toBeNull();
    // A question the page asked by itself does not open the PIN form.
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });

  it('reads the numbers again when the person at the screen changes', async () => {
    let known = false;
    const s = setup({ 'identity:status': { ...ON, state: nobody }, 'identity:memory-info': () => (known ? info() : { ok: false, reason: 'not_yours' }) });
    const card = await s.open();
    await within(card).findByText(/How much is kept is shown only to Mitu/);
    known = true;
    act(() => s.emit('identity:event', { type: 'state', status: ON }));
    await within(card).findByText(KEPT);
    expect(called(s, 'identity:memory-info')).toHaveLength(2);
    expect(within(card).getByLabelText('Pause this memory')).toBeTruthy();
  });

  it('a count that cannot be read is said plainly', async () => {
    const s = setup({ 'identity:memory-info': undefined });
    const card = await s.open();
    await within(card).findByText('How much is kept could not be read right now.');
    document.body.innerHTML = '';
    const b = setup({ 'identity:memory-info': { ok: false, reason: 'unavailable' } });
    await within(await b.open()).findByText('This memory is not available right now.');
  });

  it('the owner’s card: it is the memory Jarvis already had, and it is not deleted from here', async () => {
    const s = setup({ 'identity:memory-info': info({ profileId: OWNER_ID, ownStore: false }) });
    const card = await s.open('Rahim');
    await within(card).findByText(KEPT);
    expect(within(card).getByText('This is the memory Jarvis already had; it is the owner’s. It is not deleted from here: the owner looks at it, corrects it and forgets things on the Memory page.')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Delete this memory' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Export…' })).toBeTruthy();
    expect(called(s, 'identity:memory-info')).toEqual([{ profileId: OWNER_ID }]);
  });

  it('pause and resume ask the main process, and the switch shows what is stored', async () => {
    let paused = false;
    const s = setup({
      'identity:memory-info': () => info({ paused }),
      'identity:memory-pause': (args: unknown) => {
        paused = (args as { paused: boolean }).paused;
        return { ok: true, paused };
      },
    });
    const card = await s.open();
    const toggle = (await within(card).findByLabelText('Pause this memory')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(card.textContent).toContain('While paused, Jarvis keeps nothing new in this memory and recalls nothing from it. Only Mitu can pause or resume it.');
    await s.user.click(toggle);
    await screen.findByText('Paused: nothing new is kept and nothing is recalled.');
    await waitFor(() => expect((within(card).getByLabelText('Pause this memory') as HTMLInputElement).checked).toBe(true));
    await s.user.click(within(card).getByLabelText('Pause this memory'));
    await screen.findByText('Resumed.');
    expect(called(s, 'identity:memory-pause')).toEqual([{ profileId: KID_ID, paused: true }, { profileId: KID_ID, paused: false }]);
    await waitFor(() => expect((within(card).getByLabelText('Pause this memory') as HTMLInputElement).checked).toBe(false));
  });

  it('a pause by someone else is refused in plain words, the switch stays, and the PIN form opens', async () => {
    const s = setup({ 'identity:memory-pause': { ok: false, reason: 'not_yours' } });
    const card = await s.open();
    await s.user.click(await within(card).findByLabelText('Pause this memory'));
    await screen.findByText('Only Mitu can pause or resume this memory: Jarvis must recognise them at the screen, or they prove who they are.');
    await proofOpened();
    expect((within(card).getByLabelText('Pause this memory') as HTMLInputElement).checked).toBe(false);
  });

  it('"may be used when others are around" is saved with the rest of the person, by a proven owner or admin', async () => {
    let now = [owner, kid];
    const s = setup({
      'identity:profiles': () => list(now),
      'identity:profile-save': (args: unknown) => {
        const sent = args as { id: string; privateWithOthers: boolean };
        now = now.map((p) => (p.id === sent.id ? { ...p, privateWithOthers: sent.privateWithOthers } : p));
        return { ok: true, profile: now.find((p) => p.id === sent.id) };
      },
    });
    const card = await s.open();
    const label = 'Jarvis may use this memory when other people are around';
    const toggle = within(card).getByLabelText(label) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(card.textContent).toContain('while another face is in the picture, or another voice was heard in the last few minutes');
    expect(card.textContent).toContain('This is Mitu’s own choice; a proven owner or admin records it.');
    await s.user.click(toggle);
    await screen.findByText('Saved: this memory may be used when others are around.');
    expect(called(s, 'identity:profile-save')).toEqual([{ id: KID_ID, name: 'Mitu', nickname: '', relationship: 'daughter', role: 'family', language: 'bn', style: '', enabled: true, privateWithOthers: true }]);
    await waitFor(() => expect((within(card).getByLabelText(label) as HTMLInputElement).checked).toBe(true));
    await s.user.click(within(card).getByLabelText(label));
    await screen.findByText('Saved: this memory is not used when others are around.');
    expect(called(s, 'identity:profile-save')[1]).toMatchObject({ id: KID_ID, privateWithOthers: false });
  });

  it('the owner’s own choice goes without a role, and a disabled person stays disabled', async () => {
    const s = setup({ 'identity:profiles': list([owner, { ...kid, enabled: false }]), 'identity:profile-save': { ok: true, profile: owner } });
    let card = await s.open('Rahim');
    await s.user.click(within(card).getByLabelText('Jarvis may use this memory when other people are around'));
    await screen.findByText('Saved: this memory may be used when others are around.');
    expect(called(s, 'identity:profile-save')).toEqual([{ id: OWNER_ID, name: 'Rahim Uddin', nickname: 'Rahim', relationship: 'self', language: '', style: 'short', enabled: true, privateWithOthers: true }]);
    card = await s.open();
    await s.user.click(within(card).getByLabelText('Jarvis may use this memory when other people are around'));
    await waitFor(() => expect(called(s, 'identity:profile-save')).toHaveLength(2));
    expect(called(s, 'identity:profile-save')[1]).toMatchObject({ id: KID_ID, role: 'family', enabled: false, privateWithOthers: true });
  });

  it('that choice needs a proof: refused, it stays as it was and the PIN form opens', async () => {
    const s = setup({ 'identity:status': { ...ON, state: nobody }, 'identity:profile-save': { ok: false, reason: 'prove_first' } });
    const card = await s.open();
    await s.user.click(within(card).getByLabelText('Jarvis may use this memory when other people are around'));
    await screen.findByText(PROVE_FIRST);
    await proofOpened();
    expect((within(card).getByLabelText('Jarvis may use this memory when other people are around') as HTMLInputElement).checked).toBe(false);
  });

  it('export sends only whose memory is meant, waits for the save window of the main process, and says where the file went', async () => {
    let answer: (value: unknown) => void = () => {};
    const s = setup({ 'identity:memory-export': () => new Promise((resolve) => (answer = resolve)) });
    const card = await s.open();
    expect(card.textContent).toContain('Only Mitu, proven, can export this memory. Jarvis asks where to save it; the file is plain, readable JSON, so keep it somewhere safe.');
    await s.user.click(within(card).getByRole('button', { name: 'Export…' }));
    await within(card).findByText('Exporting… Choose where to save the file in the save window.');
    // No path, no name: the file is chosen in a window of the main process.
    expect(called(s, 'identity:memory-export')).toEqual([{ profileId: KID_ID }]);
    expect((within(card).getByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(card).getByRole('button', { name: 'Delete this memory' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => answer({ ok: true, file: 'D:\\keep\\jarvis-memory-2026-12-16.json', notes: 2 }));
    await screen.findByText('Exported to D:\\keep\\jarvis-memory-2026-12-16.json (notes included: 2).');
    expect(within(card).queryByText('Exporting… Choose where to save the file in the save window.')).toBeNull();
    expect((within(card).getByRole('button', { name: 'Export…' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('an export with no notes says only where it went; no file chosen is said, and is not an error', async () => {
    const replies: unknown[] = [{ ok: true, file: 'D:\\keep\\m.json', notes: 0 }, { ok: false, reason: 'cancelled' }];
    const s = setup({ 'identity:memory-export': () => replies.shift() });
    const card = await s.open();
    await s.user.click(within(card).getByRole('button', { name: 'Export…' }));
    await screen.findByText('Exported to D:\\keep\\m.json');
    await s.user.click(within(card).getByRole('button', { name: 'Export…' }));
    await screen.findByText('Nothing was exported: no file was chosen.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByLabelText('Your PIN')).toBeNull();
  });

  it('an export refused: each reason in plain words; "prove first" and "not yours" open the PIN form', async () => {
    const said: Record<string, string> = {
      nothing_kept: 'Nothing is kept for this person, so there is nothing to export.',
      not_saved: 'That could not be saved. Nothing was changed.',
      bad_file: 'That could not be saved. Nothing was changed.',
      unavailable: 'This memory is not available right now.',
      disabled: 'That is switched off. Turn it on first.',
      not_found: 'That person is no longer there.',
      forbidden: 'This can only be done in the main Jarvis window.',
    };
    const reasons = Object.keys(said);
    let n = 0;
    const s = setup({ 'identity:memory-export': () => ({ ok: false, reason: reasons[n++] }) });
    const card = await s.open();
    for (const reason of reasons) {
      await s.user.click(within(card).getByRole('button', { name: 'Export…' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(said[reason]));
    }
    expect(screen.queryByLabelText('Your PIN')).toBeNull();

    document.body.innerHTML = '';
    const b = setup({ 'identity:memory-export': { ok: false, reason: 'prove_first' } });
    await b.user.click(within(await b.open()).getByRole('button', { name: 'Export…' }));
    await screen.findByText(PROVE_FIRST);
    await proofOpened();

    document.body.innerHTML = '';
    const c = setup({ 'identity:memory-export': { ok: false, reason: 'not_yours' } });
    await c.user.click(within(await c.open()).getByRole('button', { name: 'Export…' }));
    await screen.findByText('Only Mitu can export this memory, after proving it is them.');
    await proofOpened();
  });

  it('delete asks once, in the app’s own window, and says what goes and what stays', async () => {
    const browserConfirm = vi.spyOn(window, 'confirm');
    let kept = true;
    const s = setup({
      'identity:memory-info': () => info(kept ? {} : { kept: false, memories: 0, conversations: 0, turns: 0, notes: 0 }),
      'identity:memory-delete': () => {
        kept = false;
        return { ok: true, removed: true };
      },
    });
    const card = await s.open();
    await within(card).findByText(KEPT);
    await s.user.click(within(card).getByRole('button', { name: 'Delete this memory' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete the memory of Mitu?' });
    expect(dialog.textContent).toContain('Everything Jarvis keeps in Mitu’s own memory is deleted from this PC: memories, conversations and notes.');
    expect(dialog.textContent).toContain('The person, their PIN, their samples and their permissions stay');
    expect(dialog.textContent).toContain('Jarvis starts a new memory for them as long as they still agree to one');
    expect(dialog.textContent).toContain('This cannot be undone.');
    await s.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(called(s, 'identity:memory-delete')).toEqual([]);
    await s.user.click(within(card).getByRole('button', { name: 'Delete this memory' }));
    await s.user.click(screen.getByRole('button', { name: 'Delete the memory' }));
    await screen.findByText('The memory is deleted.');
    expect(called(s, 'identity:memory-delete')).toEqual([{ profileId: KID_ID }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The numbers are read again.
    await within(card).findByText('Nothing is kept for this person.');
    expect(browserConfirm).not.toHaveBeenCalled();
    browserConfirm.mockRestore();
  });

  it('a delete with nothing kept, and each refusal, in plain words', async () => {
    const replies: { reply: unknown; said: string; proof?: boolean }[] = [
      { reply: { ok: true, removed: false }, said: 'Nothing was kept, so nothing was deleted.' },
      { reply: { ok: false, reason: 'not_deleted' }, said: 'The memory could not be deleted completely: a file was still in use. Try again in a moment.' },
      { reply: { ok: false, reason: 'owner_memory' }, said: 'The owner’s memory is the memory Jarvis already had. It is not deleted from here: the owner looks at it, corrects it and forgets things on the Memory page.' },
      { reply: { ok: false, reason: 'not_yours' }, said: 'Only Mitu or the owner can delete this memory, after proving who they are.', proof: true },
    ];
    let n = 0;
    const s = setup({ 'identity:memory-delete': () => replies[n++].reply });
    const card = await s.open();
    for (const step of replies) {
      await s.user.click(within(card).getByRole('button', { name: 'Delete this memory' }));
      await s.user.click(screen.getByRole('button', { name: 'Delete the memory' }));
      await screen.findByText(step.said);
      if (step.proof) await proofOpened();
      else expect(screen.queryByLabelText('Your PIN')).toBeNull();
    }
    expect(called(s, 'identity:memory-delete')).toHaveLength(replies.length);

    document.body.innerHTML = '';
    const b = setup({ 'identity:status': { ...ON, state: nobody }, 'identity:memory-delete': { ok: false, reason: 'prove_first' } });
    await b.user.click(within(await b.open()).getByRole('button', { name: 'Delete this memory' }));
    await b.user.click(screen.getByRole('button', { name: 'Delete the memory' }));
    await screen.findByText(PROVE_FIRST);
    await proofOpened();
  });
});
