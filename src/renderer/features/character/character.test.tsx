import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t } from '../../i18n';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { PRESETS } from '../../services/characterPresets';
import {
  ACTIVE_KEY,
  BUILT_INS,
  CHARACTER,
  CHARACTER_EVENT,
  CUSTOM_KEY,
  LEGACY_KEY,
  MAX_CUSTOM,
  SEEN_KEY,
  TOUCH_KEY,
  activate,
  activeCharacter,
  awarenessFor,
  composePrompt,
  currentCharacter,
  currentPersona,
  customProblem,
  deleteCustom,
  findCharacter,
  followConfig,
  kindOf,
  listCustom,
  payloadFor,
  quickPicks,
  readTouches,
  saveCustom,
  saveTouch,
  spokenName,
  touchFor,
  touchProblem,
} from '../../services/persona';
import { systemPrompt } from '../awareness/brain';
import { CharacterPage } from './CharacterPage';
import { CharacterRow, OPEN_PAGE_EVENT } from './CharacterRow';
import { tc } from './strings';
import { nameExample, presetText } from './presetStrings';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size;
    },
  } as Storage;
}

const byId = (id: string) => BUILT_INS.find((b) => b.id === id)!;
const OWN = { name: 'Friday', gender: 'female' as const, prompt: 'Cheerful and quick, teases a little, always encouraging.' };

describe('ready-made characters', () => {
  it('has the nine classic ones: four on the male voice, five on the female voice', () => {
    expect(PRESETS.filter((p) => p.gender === 'male').map((p) => p.name)).toEqual(['Jarvis', 'Boyfriend', 'Bro', 'Mentor']);
    expect(PRESETS.filter((p) => p.gender === 'female').map((p) => p.name)).toEqual(['Girlfriend', 'Partner', 'Best Friend', 'Assistant', 'Listener']);
    for (const p of PRESETS) {
      expect(p.id.startsWith(`${p.gender}_`)).toBe(true);
      expect(p.prompt.length).toBeGreaterThan(200);
      expect(p.prompt.length).toBeLessThanOrEqual(2500);
      expect(p.awareness.length).toBeGreaterThan(200);
      expect(p.awareness.length).toBeLessThanOrEqual(1200);
    }
  });

  it('keeps the wording clean', () => {
    const all = PRESETS.map((p) => `${p.prompt}\n${p.awareness}`).join('\n');
    expect(all).not.toMatch(/\bsexy\b|seductive|naughty|\bhot\b/i);
  });

  it('sorts staff from companions', () => {
    expect(kindOf(byId('male_jarvis'))).toBe('professional');
    expect(kindOf(byId('female_assistant'))).toBe('professional');
    expect(kindOf(byId('male_bro'))).toBe('companion');
    expect(quickPicks(byId('male_mentor'))).toEqual(['Sir', 'Boss']);
    expect(quickPicks(byId('female_partner'), 'Rahim')).toEqual(['Rahim', 'Jaan', 'Baby']);
  });
});

describe('persona', () => {
  it('hands the engine the id, name, voice and personality', () => {
    expect(CHARACTER).toMatchObject({ id: 'male_jarvis', name: 'Jarvis', gender: 'male' });
    const bro = payloadFor(byId('male_bro'), { name: '' });
    expect(bro).toEqual({ id: 'male_bro', name: 'Jarvis', gender: 'male', prompt: byId('male_bro').prompt });
    expect(spokenName(byId('female_bestie'), { name: 'Mitu' })).toBe('Mitu');
    expect(spokenName(byId('female_soulmate'), { name: '' })).toBe('');
  });

  it('adds the age and what they call you to the personality', () => {
    const text = composePrompt(byId('female_partner'), { name: '', age: 27, callsYou: 'Jaan' });
    expect(text.startsWith('You are 27 years old. You call them "Jaan" — naturally, where it fits, not in every line.\n')).toBe(true);
    // Staff have no age.
    expect(composePrompt(byId('male_jarvis'), { name: '', age: 31, callsYou: 'Boss' })).toMatch(/^You call them "Boss"/);
  });

  it('keeps touches per character and drops an age for staff', () => {
    const store = memoryStorage();
    expect(saveTouch(byId('male_jarvis'), { name: 'Alfred', age: 31, callsYou: 'Sir' }, store)).toBe(true);
    expect(readTouches(store)).toEqual({ male_jarvis: { name: 'Alfred', callsYou: 'Sir' } });
    saveTouch(byId('male_jarvis'), { name: '' }, store);
    expect(store.getItem(TOUCH_KEY)).toBeNull();
    expect(touchProblem({ name: 'A' })).toBe('name');
    expect(touchProblem({ name: '' })).toBe('');
    // An age outside the adult range is not kept.
    saveTouch(byId('female_partner'), { name: '', age: 12 }, store);
    expect(readTouches(store)).toEqual({});
  });

  it('saves, changes and deletes own characters in the classic list', () => {
    const store = memoryStorage();
    expect(customProblem({ ...OWN, name: 'F' }, store)).toBe('name');
    expect(customProblem({ ...OWN, prompt: 'short' }, store)).toBe('prompt');
    const made = saveCustom({ ...OWN, awareness: 'Tell me to drink water.', basedOn: 'female_bestie' }, store);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.character.id).toMatch(/^custom_/);
    expect(JSON.parse(store.getItem(CUSTOM_KEY)!)[0]).toMatchObject({ name: 'Friday', gender: 'female', basedOn: 'female_bestie', awareness: 'Tell me to drink water.' });
    expect(customProblem({ ...OWN, name: 'friday' }, store)).toBe('duplicate');
    expect(payloadFor(made.character, { name: '' })).toMatchObject({ id: 'female_custom', name: 'Friday', gender: 'female' });
    expect(kindOf(made.character)).toBe('companion');

    const changed = saveCustom({ ...OWN, id: made.character.id, name: 'Friday II' }, store);
    expect(changed.ok && changed.character.id).toBe(made.character.id);
    expect(listCustom(store)).toHaveLength(1);
    // No awareness of its own: it goes by its template's, else by none.
    expect(awarenessFor({ ...made.character, awareness: undefined })).toBe(byId('female_bestie').awareness);
    expect(awarenessFor(byId('female_soulmate'))).toBe('');

    store.setItem(ACTIVE_KEY, made.character.id);
    expect(deleteCustom(made.character.id, store)).toEqual({ ok: true, nowActive: 'female_girlfriend' });
    expect(listCustom(store)).toEqual([]);
    expect(activeCharacter(store).id).toBe('female_girlfriend');
  });

  it('stops at 24 own characters and ignores broken rows', () => {
    const store = memoryStorage();
    for (let i = 0; i < MAX_CUSTOM; i++) expect(saveCustom({ ...OWN, name: `Own ${i}` }, store).ok).toBe(true);
    expect(saveCustom({ ...OWN, name: 'One more' }, store)).toEqual({ ok: false, problem: 'full' });
    store.setItem(CUSTOM_KEY, JSON.stringify([{ id: 'nope', name: 'x', prompt: OWN.prompt }, { id: 'custom_a', name: 'Kept', gender: 'male', prompt: OWN.prompt }, 5]));
    expect(listCustom(store).map((c) => c.name)).toEqual(['Kept']);
    store.setItem(CUSTOM_KEY, '{bad');
    expect(listCustom(store)).toEqual([]);
  });

  it('puts a character in use: main process, shared storage, and an event', async () => {
    const store = memoryStorage();
    const { bridge, invoke } = fakeBridge({ 'voice-beta:save-config': (p: { characterId: string }) => ({ ok: true, characterId: p.characterId }) });
    const heard = vi.fn();
    window.addEventListener(CHARACTER_EVENT, heard);
    expect(await activate(createIpcClient(bridge), byId('female_listener'), store)).toEqual({ ok: true });
    window.removeEventListener(CHARACTER_EVENT, heard);
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'female_listener' });
    expect(store.getItem(ACTIVE_KEY)).toBe('female_listener');
    expect(store.getItem('GEMINI_VOICE_NAME')).toBe('Aoede');
    expect(store.getItem(SEEN_KEY)).toBe('female_listener');
    expect(heard).toHaveBeenCalledTimes(1);

    const refused = fakeBridge({ 'voice-beta:save-config': { ok: false, code: 'write_failed', message: 'No.' } });
    expect(await activate(createIpcClient(refused.bridge), byId('male_bro'), store)).toMatchObject({ ok: false, message: 'No.' });
    expect(store.getItem(ACTIVE_KEY)).toBe('female_listener');
  });

  it('reads the character for the next conversation', async () => {
    const store = memoryStorage();
    const none = createIpcClient(fakeBridge({ 'voice-beta:get-config': { ok: false, code: 'x' } }).bridge);
    expect(await currentCharacter(none, store)).toEqual(CHARACTER);
    // Chosen in the classic interface: only the shared storage says so.
    store.setItem(ACTIVE_KEY, 'male_mentor');
    saveTouch(byId('male_mentor'), { name: 'Coach', callsYou: 'Boss' }, store);
    const got = await currentPersona(none, store);
    expect(got.character).toMatchObject({ id: 'male_mentor', name: 'Coach', gender: 'male' });
    expect(got.character.prompt).toMatch(/^You call them "Boss"/);
    expect(got.awareness).toBe(byId('male_mentor').awareness);
    // An id that is gone: Jarvis.
    store.setItem(ACTIVE_KEY, 'custom_gone');
    expect(await currentCharacter(none, store)).toEqual(CHARACTER);
  });

  it('follows the main process when its id changed without this page (first-run screen)', async () => {
    const store = memoryStorage();
    store.setItem(ACTIVE_KEY, 'male_bro');
    const ipc = createIpcClient(fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: 'female_soulmate' } }).bridge);
    expect((await currentCharacter(ipc, store)).id).toBe('female_soulmate');
    expect(store.getItem(ACTIVE_KEY)).toBe('female_soulmate');
    // Later the classic interface picks another: that stands, the old id of the main process does not win again.
    store.setItem(ACTIVE_KEY, 'male_bro');
    expect((await currentCharacter(ipc, store)).id).toBe('male_bro');
  });

  it('carries over what an earlier version of this page kept', async () => {
    const store = memoryStorage();
    store.setItem(LEGACY_KEY, JSON.stringify({ companionName: 'Mira', custom: { name: 'Friday', gender: 'female', personality: OWN.prompt } }));
    expect(touchFor('female_soulmate', store)).toEqual({ name: 'Mira' });
    followConfig('female_custom', store);
    const own = activeCharacter(store);
    expect(own).toMatchObject({ name: 'Friday', gender: 'female', builtIn: false });
    followConfig('female_custom', store);
    expect(listCustom(store)).toHaveLength(1);
    expect(findCharacter(own.id, store)?.prompt).toBe(OWN.prompt);
  });

  it('tells Awareness what the character looks out for', () => {
    const base = { id: 'male_jarvis', name: 'Jarvis', prompt: 'Calm.' };
    expect(systemPrompt(base)).not.toMatch(/What you care about/);
    expect(systemPrompt({ ...base, awareness: 'Notice the late hours.' })).toMatch(/What you care about and notice[^\n]*\nNotice the late hours\./);
  });
});

describe('Character page', () => {
  function setup(opts: { characterId?: string | null; storage?: Storage; save?: unknown; live?: boolean } = {}) {
    let saved = opts.characterId ?? null;
    const bridge = fakeBridge({
      'voice-beta:get-config': () => ({ ok: true, characterId: saved }),
      'voice-beta:save-config':
        opts.save ??
        ((patch: { characterId: string }) => {
          saved = patch.characterId;
          return { ok: true, characterId: saved };
        }),
      'load-user-profile': { name: 'Rahim' },
    });
    const storage = opts.storage ?? memoryStorage();
    const user = userEvent.setup();
    render(<CharacterPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} conversationLive={opts.live ?? false} storage={storage} />);
    return { ...bridge, user, storage };
  }
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-char="${id}"]`)!;

  it('lists the characters by voice and shows who is in use', async () => {
    const { user } = setup();
    await waitFor(() => expect(card('male_jarvis')).toBeTruthy());
    expect(['male_jarvis', 'male_boyfriend', 'male_bro', 'male_mentor'].every((id) => card(id))).toBe(true);
    expect(card('female_partner')).toBeNull();
    expect(within(card('male_jarvis')).getByText(t('character.inUse'))).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: new RegExp(`^${tc('char.tabFemale')}`) }));
    expect(['female_girlfriend', 'female_partner', 'female_bestie', 'female_assistant', 'female_listener', 'female_soulmate'].every((id) => card(id))).toBe(true);
    expect(card('male_bro')).toBeNull();
  });

  it('looking at a character changes nothing; Use saves it with its touches', async () => {
    const { user, invoke, storage } = setup({ live: true });
    await waitFor(() => expect(card('male_bro')).toBeTruthy());
    await user.click(card('male_bro'));
    expect(screen.getByText(/You are their best buddy/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
    expect(storage.getItem(ACTIVE_KEY)).toBeNull();

    await user.type(screen.getByLabelText(t('character.name')), 'Rocky');
    await user.click(screen.getByRole('button', { name: 'Rahim' })); // the user's own name, first quick pick
    await user.click(screen.getByRole('button', { name: '27' }));
    expect(screen.getByText(/You are 27 years old\. You call them "Rahim"/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: tc('char.use', { name: 'Rocky' }) }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'male_bro' }));
    expect(await screen.findByText(t('character.savedLive', { name: 'Rocky' }))).toBeTruthy();
    expect(storage.getItem(ACTIVE_KEY)).toBe('male_bro');
    expect(readTouches(storage)).toEqual({ male_bro: { name: 'Rocky', age: 27, callsYou: 'Rahim' } });
    expect(within(card('male_bro')).getByText(t('character.inUse'))).toBeTruthy();
  });

  it('offers an age to companions only', async () => {
    const { user } = setup();
    await waitFor(() => expect(card('male_jarvis')).toBeTruthy());
    expect(screen.queryByRole('group', { name: tc('char.age') })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sir' })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: new RegExp(`^${tc('char.tabFemale')}`) }));
    await user.click(card('female_partner'));
    const ages = within(screen.getByRole('group', { name: tc('char.age') })).getAllByRole('button');
    expect(ages.map((b) => b.textContent)).toEqual(['21', '24', '27', '31']);
    expect(screen.getByRole('button', { name: 'Jaan' })).toBeTruthy();
  });

  it("the Name field shows sample names for a role, not Jarvis (Jarvis' own field still shows its name)", async () => {
    const { user } = setup();
    await waitFor(() => expect(card('male_jarvis')).toBeTruthy());
    expect((screen.getByLabelText(t('character.name')) as HTMLInputElement).placeholder).toBe('Jarvis');
    await user.click(screen.getByRole('tab', { name: new RegExp(`^${tc('char.tabFemale')}`) }));
    await user.click(card('female_girlfriend'));
    expect((screen.getByLabelText(t('character.name')) as HTMLInputElement).placeholder).toBe(nameExample('female'));
    expect(screen.getByText(new RegExp(`^${presetText('char.nameEmptyJarvis')}`))).toBeTruthy();
  });

  it('puts the earlier words back when the save is refused', async () => {
    const storage = memoryStorage();
    saveTouch(byId('male_mentor'), { name: 'Coach' }, storage);
    const { user } = setup({ storage, save: { ok: false, code: 'write_failed', message: 'The settings file could not be written.' } });
    await waitFor(() => expect(card('male_mentor')).toBeTruthy());
    await user.click(card('male_mentor'));
    const name = screen.getByLabelText(t('character.name'));
    await user.clear(name);
    await user.type(name, 'Guru');
    await user.click(screen.getByRole('button', { name: tc('char.use', { name: 'Guru' }) }));
    expect(await screen.findByText('The settings file could not be written.')).toBeTruthy();
    expect(readTouches(storage)).toEqual({ male_mentor: { name: 'Coach' } });
    expect(storage.getItem(ACTIVE_KEY)).toBeNull();
    expect((screen.getByLabelText(t('character.name')) as HTMLInputElement).value).toBe('Guru'); // what was typed stays, to try again
  });

  it('will not keep a one-letter name', async () => {
    const { user, invoke } = setup();
    await waitFor(() => expect(card('male_jarvis')).toBeTruthy());
    await user.type(screen.getByLabelText(t('character.name')), 'A');
    await user.click(screen.getByRole('button', { name: tc('char.saveChanges') }));
    expect(await screen.findByText(tc('char.errName'))).toBeTruthy();
    // said under the Name field, which is marked and described by it
    const nameField = screen.getByLabelText(t('character.name'));
    expect(nameField.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(nameField.getAttribute('aria-describedby')!)?.textContent).toBe(tc('char.errName'));
    expect(screen.getByRole('alert').textContent).toBe(tc('char.errName'));
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
  });

  it('customizes a copy of a ready-made character and uses it', async () => {
    const { user, invoke, storage } = setup();
    await waitFor(() => expect(card('male_mentor')).toBeTruthy());
    await user.click(card('male_mentor'));
    await user.click(screen.getByRole('button', { name: tc('char.copy') }));
    const prompt = screen.getByLabelText(tc('char.prompt')) as HTMLTextAreaElement;
    expect(prompt.value).toBe(byId('male_mentor').prompt);
    expect((screen.getByLabelText(new RegExp(`^${tc('char.awareness')}`)) as HTMLTextAreaElement).value).toBe(byId('male_mentor').awareness);

    // No name yet: nothing is saved.
    await user.click(screen.getByRole('button', { name: tc('char.saveUse') }));
    expect(await screen.findByText(tc('char.errName'))).toBeTruthy();
    const ownName = screen.getByLabelText(t('character.name'));
    expect(ownName.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(ownName.getAttribute('aria-describedby')!)?.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(ownName);
    expect(listCustom(storage)).toEqual([]);

    await user.type(screen.getByLabelText(t('character.name')), 'Captain');
    await user.click(screen.getByRole('button', { name: tc('char.saveUse') }));
    await waitFor(() => expect(listCustom(storage)).toHaveLength(1));
    const own = listCustom(storage)[0];
    expect(own).toMatchObject({ name: 'Captain', gender: 'male', basedOn: 'male_mentor' });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: own.id }));
    expect(storage.getItem(ACTIVE_KEY)).toBe(own.id);
    expect(card(own.id)).toBeTruthy();
  });

  it('creates a character from a template, with the awareness limit, then deletes it', async () => {
    const { user, storage } = setup();
    await waitFor(() => expect(card('male_jarvis')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: new RegExp(tc('char.create')) }));
    await user.type(screen.getByLabelText(t('character.name')), 'Zara');
    await user.click(screen.getByRole('radio', { name: t('character.femaleVoice') }));
    // The templates are the ready-made characters of that voice.
    expect(screen.queryByRole('button', { name: 'Mentor' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Listener' }));
    expect((screen.getByLabelText(tc('char.prompt')) as HTMLTextAreaElement).value).toBe(byId('female_listener').prompt);
    const aware = screen.getByLabelText(new RegExp(`^${tc('char.awareness')}`)) as HTMLTextAreaElement;
    expect(aware.maxLength).toBe(1200);
    expect((screen.getByLabelText(tc('char.prompt')) as HTMLTextAreaElement).maxLength).toBe(2500);
    expect(screen.getByText(`${byId('female_listener').awareness!.length}/1200`)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: t('common.save') }));
    await waitFor(() => expect(listCustom(storage)).toHaveLength(1));
    expect(storage.getItem(ACTIVE_KEY)).toBeNull(); // saved, not put in use
    const own = listCustom(storage)[0];
    expect(own).toMatchObject({ name: 'Zara', gender: 'female', basedOn: 'female_listener' });

    // Plan D14: the question takes the focus; Escape cancels only the question, and the focus goes back.
    await user.click(screen.getByRole('button', { name: t('common.delete') }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: tc('char.deleteYes') }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: tc('char.deleteYes') })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('common.delete') }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('common.delete') }));
    await user.click(screen.getByRole('button', { name: tc('char.deleteYes') }));
    await waitFor(() => expect(listCustom(storage)).toEqual([]));
  });

  it('shows the read error with a retry', async () => {
    const bridge = fakeBridge({ 'voice-beta:get-config': { ok: false, code: 'x', message: 'Settings could not be read.' } });
    render(<CharacterPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} conversationLive={false} storage={memoryStorage()} />);
    expect(await screen.findByText('Settings could not be read.')).toBeTruthy();
  });
});

describe('Character row (Settings → Voice)', () => {
  it('names who is in use and asks the app to open the Character page', async () => {
    const storage = memoryStorage();
    storage.setItem(ACTIVE_KEY, 'female_assistant');
    const ipc = createIpcClient(fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: null } }).bridge);
    const asked = vi.fn();
    const onEvent = (e: Event) => asked((e as CustomEvent).detail);
    window.addEventListener(OPEN_PAGE_EVENT, onEvent);
    const user = userEvent.setup();
    const { unmount } = render(<CharacterRow ipc={ipc} storage={storage} />);
    expect(await screen.findByText('Assistant')).toBeTruthy();
    expect(screen.getByText(`${t('character.femaleVoice')} · Sharp chief-of-staff energy`)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: tc('char.change') }));
    window.removeEventListener(OPEN_PAGE_EVENT, onEvent);
    expect(asked).toHaveBeenCalledWith('character');
    unmount();

    const onChange = vi.fn();
    render(<CharacterRow ipc={ipc} storage={storage} onChange={onChange} />);
    await user.click(await screen.findByRole('button', { name: tc('char.change') }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
