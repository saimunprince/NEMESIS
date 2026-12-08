import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { CHARACTER, characterIdFor, choiceFromId, cleanPrefs, currentCharacter, customProblem, loadPrefs, resolveCharacter, savePrefs, DEFAULT_PREFS } from '../../services/persona';
import { CharacterPage } from './CharacterPage';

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

const custom = { companionName: '', custom: { name: 'Friday', gender: 'female' as const, personality: 'Cheerful and quick, teases a little, always encouraging.' } };

describe('persona', () => {
  it('maps ids to choices and back', () => {
    expect(choiceFromId(null)).toBe('male_jarvis');
    expect(choiceFromId('female_soulmate')).toBe('female_soulmate');
    expect(choiceFromId('female_custom')).toBe('custom');
    expect(choiceFromId('nonsense')).toBe('male_jarvis');
    expect(characterIdFor('custom', custom)).toBe('female_custom');
  });

  it('resolves what goes to the engine', () => {
    expect(resolveCharacter(null, DEFAULT_PREFS)).toEqual(CHARACTER);
    expect(resolveCharacter('female_soulmate', DEFAULT_PREFS)).toMatchObject({ id: 'female_soulmate', gender: 'female', name: '' });
    expect(resolveCharacter('female_soulmate', { ...DEFAULT_PREFS, companionName: 'Mira' }).name).toBe('Mira');
    const own = resolveCharacter('female_custom', custom);
    expect(own).toMatchObject({ id: 'female_custom', name: 'Friday', gender: 'female' });
    expect(own.prompt).toContain('Cheerful and quick');
    // An unfinished custom character falls back to Jarvis.
    expect(resolveCharacter('male_custom', DEFAULT_PREFS)).toEqual(CHARACTER);
  });

  it('checks and cleans what the user typed', () => {
    expect(customProblem(DEFAULT_PREFS)).toMatch(/name/);
    expect(customProblem({ ...custom, custom: { ...custom.custom, personality: 'short' } })).toMatch(/personality/);
    expect(customProblem(custom)).toBe('');
    expect(cleanPrefs({ custom: { name: '  A   B ', gender: 'other' } })).toEqual({ companionName: '', custom: { name: 'A B', gender: 'male', personality: '' } });
    const store = memoryStorage();
    expect(savePrefs(custom, store)).toBe(true);
    expect(loadPrefs(store)).toEqual(custom);
    store.setItem('jarvis-next:character', '{bad');
    expect(loadPrefs(store)).toEqual(DEFAULT_PREFS);
  });

  it('reads the chosen character for a new conversation', async () => {
    const store = memoryStorage();
    savePrefs(custom, store);
    const { bridge } = fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: 'female_custom' } });
    expect(await currentCharacter(createIpcClient(bridge), store)).toMatchObject({ id: 'female_custom', name: 'Friday' });
    const none = fakeBridge({});
    expect(await currentCharacter(createIpcClient(none.bridge), store)).toEqual(CHARACTER);
  });
});

describe('Character page', () => {
  function setup(characterId: string | null = null) {
    let saved = characterId;
    const bridge = fakeBridge({
      'voice-beta:get-config': () => ({ ok: true, characterId: saved }),
      'voice-beta:save-config': (patch: { characterId: string }) => {
        saved = patch.characterId;
        return { ok: true, characterId: saved };
      },
    });
    const storage = memoryStorage();
    const user = userEvent.setup();
    render(<CharacterPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} conversationLive={false} storage={storage} />);
    return { ...bridge, user, storage };
  }

  it('shows the saved character and switches to the companion', async () => {
    const { user, invoke, storage } = setup();
    const jarvis = await screen.findByRole('radio', { name: /Jarvis/ });
    expect((jarvis as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('radio', { name: /Companion/ }));
    await user.type(screen.getByLabelText('Name'), 'Mira');
    await user.click(screen.getByRole('button', { name: 'Use this character' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'female_soulmate' }));
    expect(await screen.findByText(/Mira answers from the next conversation/)).toBeTruthy();
    expect(loadPrefs(storage).companionName).toBe('Mira');
  });

  it('puts the kept preferences back when the save is refused', async () => {
    const bridge = fakeBridge({ 'voice-beta:get-config': { ok: true, characterId: 'female_soulmate' }, 'voice-beta:save-config': { ok: false, code: 'write_failed', message: 'The settings file could not be written.' } });
    const storage = memoryStorage();
    savePrefs({ ...loadPrefs(storage), companionName: 'Mira' }, storage);
    const user = userEvent.setup();
    render(<CharacterPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} conversationLive={false} storage={storage} />);
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Nova');
    await user.click(screen.getByRole('button', { name: 'Use this character' }));
    expect(await screen.findByText('The settings file could not be written.')).toBeTruthy();
    expect(loadPrefs(storage).companionName).toBe('Mira');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Nova'); // what was typed stays, to try again
  });

  it('will not save an unfinished custom character', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByRole('radio', { name: /Your own/ }));
    await user.click(screen.getByRole('button', { name: 'Use this character' }));
    expect(invoke).not.toHaveBeenCalledWith('voice-beta:save-config', expect.anything());
    await user.type(screen.getByLabelText('Name'), 'Friday');
    await user.click(screen.getByRole('radio', { name: 'Female voice' }));
    await user.type(screen.getByLabelText('Personality'), 'Cheerful and quick, always encouraging.');
    await user.click(screen.getByRole('button', { name: 'Use this character' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { characterId: 'female_custom' }));
  });
});
