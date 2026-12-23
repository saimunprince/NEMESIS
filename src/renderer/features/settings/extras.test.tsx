import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { labelsOf, pick, valuesOf } from '../../test/select';
import { SettingsView, type SectionId } from './SettingsView';
import { BrainSection } from './BrainSection';
import { useVoiceConfig } from './useVoiceConfig';
import { brainPatch, formatHint, KEY_SLOTS, PTT_CHOICES, pttChoiceId, pttProblem, tx } from './logic';
import { checkProvider, DRAFT_CHECK_DELAY_MS, forgetProviderCheck, issueFor, parseCheck } from './providerCheck';
import { syncWakeName, wakeNameFor } from './wakeName';
import { sk } from './savedKeyStrings';
import type { VoiceConfig } from '../../types/ipc';

const SECRET = 'AIzaSyD-THIS-IS-A-FULL-SECRET-KEY-9f3k';
const MODELS = [
  { id: 'gemini-a', label: 'Gemini A', note: 'Recommended' },
  { id: 'gemini-b', label: 'Gemini B', note: '' },
];

function config(over: Partial<VoiceConfig> = {}): VoiceConfig {
  return {
    ok: true,
    mode: 'custom',
    provider: 'gemini',
    models: { gemini: 'gemini-a', anthropic: 'claude-x', openrouter: 'anthropic/claude-x', ollama: 'local-x' },
    ready: true,
    missing: [],
    keys: { gemini: { set: true, hint: '…9f3k' }, anthropic: { set: false, hint: '' }, openrouter: { set: false, hint: '' }, groq: { set: false, hint: '' } },
    availableProviders: ['anthropic', 'gemini', 'openrouter'],
    ollama: { url: '', set: false },
    fallback: [],
    ...over,
  };
}

function setup(section: SectionId, answers: Record<string, unknown> = {}, start: VoiceConfig = config()) {
  let current = start;
  const bridge = fakeBridge({
    'voice-beta:get-config': () => current,
    'voice-beta:reminders': { ok: true, items: [] },
    'get-wake-word-enabled': false,
    'set-wake-word-name': { success: true },
    // Self-awareness group (features/self): off, as a new install has it.
    'self:get-state': { ok: true, enabled: false, parts: {}, job: { lastRollUpAt: null, lastPruneAt: null } },
    'voice-beta:save-config': (patch: Partial<VoiceConfig>) => {
      const { models, ...rest } = patch as { models?: Record<string, string> };
      current = { ...current, ...(rest as object), models: { ...current.models, ...(models || {}) } } as VoiceConfig;
      return current;
    },
    ...answers,
  });
  const user = userEvent.setup();
  render(
    <SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />,
  );
  return { ...bridge, user };
}

const row = (name: string) => document.querySelector(`#nx-key-${name}`)!.closest('.nx-key-row') as HTMLElement;
const badge = (name: string) => document.querySelector(`[data-key-badge="${name}"]`)?.textContent;
const checksOf = (invoke: { mock: { calls: unknown[][] } }) => invoke.mock.calls.filter(([c]) => c === 'voice-beta:check-provider').map(([, arg]) => arg);
const withKey = (list: unknown[]) => list.filter((a) => Boolean((a as { key?: string }).key));
const tick = () => act(async () => { vi.advanceTimersByTime(DRAFT_CHECK_DELAY_MS + 50); });

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('provider check (pure)', () => {
  it('maps engine codes to the kind of problem', () => {
    expect(issueFor('gemini_key_missing')).toBe('needed');
    expect(issueFor('anthropic_key_invalid')).toBe('rejected');
    expect(issueFor('openrouter_no_credit')).toBe('credits');
    expect(issueFor('openrouter_key_limit')).toBe('keyLimit');
    expect(issueFor('gemini_daily_quota')).toBe('quota');
    expect(issueFor('gemini_rate_limit')).toBe('busy');
    expect(issueFor('openrouter_forbidden')).toBe('blocked');
    expect(issueFor('openrouter_model_unavailable')).toBe('modelBlocked');
    expect(issueFor('anthropic_overloaded')).toBe('providerBusy');
    expect(issueFor('gemini_region')).toBe('region');
    expect(issueFor('network')).toBe('offline');
    expect(issueFor('no_access')).toBe('locked');
    expect(issueFor('gemini_failed')).toBe('unknown');
    expect(issueFor('')).toBe('unknown');
  });

  it('keeps model rows and a code, and drops the provider message (it may quote the key)', () => {
    expect(parseCheck({ ok: false, code: 'gemini_key_invalid', message: `bad key ${SECRET}` })).toEqual({ ok: false, code: 'gemini_key_invalid' });
    expect(parseCheck(null)).toEqual({ ok: false, code: 'failed' });
    expect(parseCheck({ ok: true, models: [...MODELS, { id: 'bad id with spaces' }, { id: 'gemini-a' }, 'x', { id: 'plain' }] })).toEqual({
      ok: true,
      models: [...MODELS, { id: 'plain', label: 'plain', note: '' }],
    });
  });

  it('asks once for a saved key and again after it is forgotten; a typed key is never cached', async () => {
    const { bridge, invoke } = fakeBridge({ 'voice-beta:check-provider': { ok: true, models: MODELS } });
    const ipc = createIpcClient(bridge);
    await Promise.all([checkProvider(ipc, 'gemini'), checkProvider(ipc, 'gemini')]);
    expect(checksOf(invoke)).toEqual([{ provider: 'gemini' }]);
    forgetProviderCheck(ipc, 'gemini');
    await checkProvider(ipc, 'gemini');
    await checkProvider(ipc, 'gemini', SECRET);
    await checkProvider(ipc, 'gemini', SECRET);
    expect(checksOf(invoke)).toEqual([{ provider: 'gemini' }, { provider: 'gemini' }, { provider: 'gemini', key: SECRET }, { provider: 'gemini', key: SECRET }]);
  });

  it('a failed check of a saved key is asked again next time', async () => {
    const { bridge, invoke } = fakeBridge({ 'voice-beta:check-provider': { ok: false, code: 'network' } });
    const ipc = createIpcClient(bridge);
    expect(await checkProvider(ipc, 'gemini')).toEqual({ ok: false, code: 'network' });
    await checkProvider(ipc, 'gemini');
    expect(checksOf(invoke)).toHaveLength(2);
  });

  it('key format hints only speak up for a key that looks like another provider', () => {
    const gemini = KEY_SLOTS.find((s) => s.name === 'gemini')!;
    const groq = KEY_SLOTS.find((s) => s.name === 'groq')!;
    expect(formatHint(gemini, '')).toBe('');
    expect(formatHint(gemini, 'AIzaSomething')).toBe('');
    expect(formatHint(gemini, 'AQ.Something')).toBe('');
    expect(formatHint(gemini, 'sk-or-123')).toBe(tx('keys.format', { name: 'Gemini', start: 'AIza' }));
    expect(formatHint(groq, 'gsk_Something')).toBe('');
    expect(formatHint(groq, 'sk-or-123')).toBe(tx('keys.format', { name: 'Groq', start: 'gsk_' }));
  });

  it('Groq has a page to get a key and a hint that says what it is for', () => {
    const groq = KEY_SLOTS.find((s) => s.name === 'groq')!;
    expect(groq.url).toBe('https://console.groq.com/keys');
    expect(groq.hint).not.toBe('Optional.');
    expect(groq.hint).toMatch(/Groq/);
    // "Get a Anthropic key" read wrong: the name goes after "for".
    expect(tx('keys.getFor', { name: 'Anthropic (Claude)' })).toBe('Get a key for Anthropic (Claude) (opens your browser)');
  });
});

describe('AI keys: live status, get a key, paste, show', () => {
  it('a saved key is checked with the provider; a key that is not saved says optional', async () => {
    const { invoke } = setup('keys', { 'voice-beta:check-provider': { ok: true, models: MODELS } });
    await waitFor(() => expect(badge('gemini')).toBe(tx('keys.badge.connected')));
    // Only the saved key was asked about, and no key travelled with the question.
    expect(checksOf(invoke)).toEqual([{ provider: 'gemini' }]);
    expect(badge('anthropic')).toBe(tx('keys.badge.optional'));
  });

  it('the main brain without a key says "Key needed"', async () => {
    setup('keys', {}, config({ provider: 'anthropic' }));
    await waitFor(() => expect(badge('anthropic')).toBe(tx('keys.badge.needed')));
  });

  it('a rejected saved key shows the badge and what to do, never the provider message', async () => {
    setup('keys', { 'voice-beta:check-provider': { ok: false, code: 'gemini_key_invalid', message: `API key ${SECRET} not valid` } });
    await waitFor(() => expect(badge('gemini')).toBe(tx('keys.badge.rejected')));
    expect(document.querySelector('[data-key-help="gemini"]')?.textContent).toBe(tx('keys.help.rejected'));
    expect(document.body.innerHTML.includes(SECRET)).toBe(false);
  });

  it('each engine answer has its own badge', async () => {
    for (const [code, issue] of [['gemini_daily_quota', 'quota'], ['gemini_rate_limit', 'busy'], ['network', 'offline']] as const) {
      setup('keys', { 'voice-beta:check-provider': { ok: false, code } });
      await waitFor(() => expect(badge('gemini')).toBe(tx(`keys.badge.${issue}`)));
      cleanup();
    }
  });

  it('a typed key is checked once typing stops, and an older answer never replaces a newer one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const waiting: ((answer: unknown) => void)[] = [];
    const { invoke, user } = setup('keys', {
      'voice-beta:check-provider': (arg: unknown) => ((arg as { key?: string }).key ? new Promise((resolve) => waiting.push(resolve)) : { ok: true, models: MODELS }),
    });
    const field = (await screen.findByLabelText('Anthropic (Claude)')) as HTMLInputElement;
    const first = 'sk-ant-first-key-000000';
    const second = `${first}9`;
    await user.type(field, first);
    expect(badge('anthropic')).toBe(tx('keys.badge.checking'));
    await tick();
    expect(withKey(checksOf(invoke))).toEqual([{ provider: 'anthropic', key: first }]);
    // One more character: a new question; the first answer arrives late and is ignored.
    await user.type(field, '9');
    await tick();
    expect(withKey(checksOf(invoke))).toEqual([{ provider: 'anthropic', key: first }, { provider: 'anthropic', key: second }]);
    await act(async () => { waiting[0]({ ok: false, code: 'anthropic_key_invalid' }); });
    expect(badge('anthropic')).toBe(tx('keys.badge.checking'));
    await act(async () => { waiting[1]({ ok: true, models: [] }); });
    await waitFor(() => expect(badge('anthropic')).toBe(tx('keys.badge.works')));
    // Text that is cleared again before the pause ends asks nothing.
    await user.clear(field);
    await tick();
    expect(withKey(checksOf(invoke))).toHaveLength(2);
    expect(badge('anthropic')).toBe(tx('keys.badge.optional'));
  });

  it('text too short to be a key is not sent anywhere', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { invoke, user } = setup('keys');
    await user.type(await screen.findByLabelText('Groq'), 'short');
    await tick();
    expect(withKey(checksOf(invoke))).toEqual([]);
  });

  it('Get a key opens the provider page, Groq\'s too', async () => {
    const { invoke, user } = setup('keys', { 'open-external-link': { success: true } });
    await screen.findByLabelText('Gemini');
    await user.click(within(row('gemini')).getByRole('button', { name: tx('keys.getFreeFor', { name: 'Gemini' }) }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open-external-link', 'https://aistudio.google.com/apikey'));
    await user.click(within(row('openrouter')).getByRole('button', { name: tx('keys.getFor', { name: 'OpenRouter' }) }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open-external-link', 'https://openrouter.ai/keys'));
    await user.click(within(row('groq')).getByRole('button', { name: tx('keys.getFreeFor', { name: 'Groq' }) }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open-external-link', 'https://console.groq.com/keys'));
  });

  it('a page that cannot be opened says so', async () => {
    const { user } = setup('keys', { 'open-external-link': { success: false, error: 'unavailable' } });
    await screen.findByLabelText('Gemini');
    await user.click(within(row('gemini')).getByRole('button', { name: tx('keys.getFreeFor', { name: 'Gemini' }) }));
    expect(await within(row('gemini')).findByText(tx('keys.linkFailed'))).toBeTruthy();
  });

  it('opening the keys never reads a saved key back; only a saved row offers Show saved key', async () => {
    const { invoke } = setup('keys');
    await screen.findByLabelText('Gemini');
    const asked = invoke.mock.calls.map(([channel]) => String(channel));
    expect(asked.filter((c) => /^get-.*token/.test(c) || /reveal|show-saved|copy-saved/.test(c))).toEqual([]);
    expect(within(row('gemini')).getByRole('button', { name: sk('keys.saved.showAria', { name: 'Gemini' }) })).toBeTruthy();
    expect(within(row('anthropic')).queryByRole('button', { name: sk('keys.saved.showAria', { name: 'Anthropic (Claude)' }) })).toBeNull();
    expect(document.querySelector('[data-saved-key]')).toBeNull();
  });

  it('Paste fills the field from the clipboard; Show and Hide switch the typed key only', async () => {
    const { invoke, user } = setup('keys', { 'clipboard-read': { text: `  ${SECRET}\n`, html: '', image: null } });
    const field = (await screen.findByLabelText('OpenRouter')) as HTMLInputElement;
    const show = within(row('openrouter')).getByRole('button', { name: tx('keys.showFor', { name: 'OpenRouter' }) }) as HTMLButtonElement;
    expect(show.disabled).toBe(true);
    await user.click(within(row('openrouter')).getByRole('button', { name: tx('keys.pasteFor', { name: 'OpenRouter' }) }));
    await waitFor(() => expect(field.value).toBe(SECRET));
    expect(invoke).toHaveBeenCalledWith('clipboard-read');
    // A Gemini-looking key in the OpenRouter field gets the gentle hint.
    expect(within(row('openrouter')).getByText(tx('keys.format', { name: 'OpenRouter', start: 'sk-or-' }))).toBeTruthy();
    expect(field.type).toBe('password');
    await user.click(show);
    expect(field.type).toBe('text');
    await user.click(within(row('openrouter')).getByRole('button', { name: tx('keys.hideFor', { name: 'OpenRouter' }) }));
    expect(field.type).toBe('password');
  });

  it('an empty clipboard says so and leaves the field alone', async () => {
    const { user } = setup('keys', { 'clipboard-read': { text: '', html: '', image: null } });
    const field = (await screen.findByLabelText('Groq')) as HTMLInputElement;
    await user.click(within(row('groq')).getByRole('button', { name: tx('keys.pasteFor', { name: 'Groq' }) }));
    expect(await within(row('groq')).findByText(tx('keys.pasteEmpty'))).toBeTruthy();
    expect(field.value).toBe('');
  });

  it('saving a key asks the provider again about the saved one', async () => {
    const { invoke, user } = setup('keys', { 'save-gemini-token': { success: true }, 'voice-beta:check-provider': { ok: true, models: MODELS } });
    await waitFor(() => expect(badge('gemini')).toBe(tx('keys.badge.connected')));
    const saved = () => checksOf(invoke).length - withKey(checksOf(invoke)).length;
    const before = saved();
    await user.type(screen.getByLabelText('Gemini'), SECRET);
    await user.click(within(row('gemini')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toBeGreaterThan(before));
    expect(document.body.innerHTML.includes(SECRET)).toBe(false);
  });
});

describe('AI brain: model of a key-based brain', () => {
  it('lists the models the provider offers and saves the picked one as models.<provider>', async () => {
    const { invoke, user } = setup('brain', { 'voice-beta:check-provider': { ok: true, models: MODELS } });
    const select = (await screen.findByLabelText(tx('brain.model.label', { name: 'Gemini' }))) as HTMLButtonElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(checksOf(invoke)).toEqual([{ provider: 'gemini' }]);
    expect(select.value).toBe('gemini-a');
    expect(labelsOf(select)).toContain('Gemini A · Recommended');
    pick(select, 'gemini-b');
    await user.click(screen.getByRole('button', { name: 'Save AI brain' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { mode: 'custom', provider: 'gemini', fallback: [], ollamaUrl: '', models: { gemini: 'gemini-b' } }));
    await waitFor(() => expect(select.value).toBe('gemini-b'));
  });

  it('a model that was not changed is not written', () => {
    expect(brainPatch({ main: 'gemini', url: '', model: '', ladder: [], picked: {} })).toEqual({ patch: { mode: 'custom', provider: 'gemini', fallback: [], ollamaUrl: '' } });
    expect(brainPatch({ main: 'gemini', url: '', model: '', ladder: [], picked: { gemini: 'bad name' } })).toMatchObject({ error: expect.any(String) });
    expect(brainPatch({ main: 'ollama', url: 'http://h:1', model: 'm', ladder: [], picked: { anthropic: 'c-1', nope: 'x' } })).toEqual({
      patch: { mode: 'custom', provider: 'ollama', fallback: [], ollamaUrl: 'http://h:1', models: { ollama: 'm', anthropic: 'c-1' } },
    });
  });

  it('the saved model stays listed when the provider no longer offers it', async () => {
    setup('brain', { 'voice-beta:check-provider': { ok: true, models: MODELS } }, config({ models: { gemini: 'gemini-old' } }));
    const select = (await screen.findByLabelText(tx('brain.model.label', { name: 'Gemini' }))) as HTMLButtonElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(select.value).toBe('gemini-old');
    expect(valuesOf(select)).toEqual(['gemini-old', 'gemini-a', 'gemini-b']);
  });

  it('without the key it says which key is needed and asks the provider nothing', async () => {
    const { invoke } = setup('brain', {}, config({ provider: 'anthropic' }));
    const select = (await screen.findByLabelText(tx('brain.model.label', { name: 'Claude' }))) as HTMLButtonElement;
    expect(select.disabled).toBe(true);
    // The saved model is still shown (from the settings, not typed into the page).
    expect(select.value).toBe('claude-x');
    expect(screen.getByText(tx('brain.model.needKey', { name: 'Claude' }))).toBeTruthy();
    expect(checksOf(invoke)).toEqual([]);
  });

  it('a list that cannot be loaded says why and can be tried again', async () => {
    let answer: unknown = { ok: false, code: 'gemini_daily_quota', message: 'quota' };
    const { invoke, user } = setup('brain', { 'voice-beta:check-provider': () => answer });
    expect(await screen.findByText(`${tx('keys.badge.quota')}. ${tx('keys.help.quota')}`)).toBeTruthy();
    answer = { ok: true, models: MODELS };
    await user.click(screen.getByRole('button', { name: tx('brain.model.retry') }));
    const select = screen.getByLabelText(tx('brain.model.label', { name: 'Gemini' })) as HTMLButtonElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(checksOf(invoke)).toHaveLength(2);
  });

  it('each brain has its explanation; Ollama has no key-based model picker', async () => {
    setup('brain', { 'voice-beta:check-provider': { ok: true, models: MODELS } }, config({ ollama: { url: 'http://h:1', set: true } }));
    const main = (await screen.findByLabelText('Main brain')) as HTMLButtonElement;
    await waitFor(() => expect(document.querySelector('[data-brain-about="gemini"]')?.textContent).toBe(tx('brain.about.gemini')));
    pick(main, 'ollama');
    expect(document.querySelector('[data-brain-about="ollama"]')?.textContent).toBe(tx('brain.about.ollama'));
    expect(document.querySelector('[data-brain-model]')).toBeNull();
  });

  it('works on its own in a narrow column (the profile panel draws it there)', async () => {
    const { bridge } = fakeBridge({ 'voice-beta:get-config': config(), 'voice-beta:check-provider': { ok: true, models: MODELS } });
    const ipc = createIpcClient(bridge);
    function Host() {
      const voice = useVoiceConfig(ipc);
      return (
        <div style={{ width: 360 }}>
          <BrainSection ipc={ipc} voice={voice} conversationLive={false} />
        </div>
      );
    }
    render(<Host />);
    const select = (await screen.findByLabelText(tx('brain.model.label', { name: 'Gemini' }))) as HTMLButtonElement;
    await waitFor(() => expect(valuesOf(select)).toHaveLength(2));
  });
});

describe('push-to-talk shortcut', () => {
  // By value: the visible names contain "+" and are shared with the key cap beside them.
  const ID: Record<string, string> = { 'ptt.key.belowEsc': 'below-esc', 'ptt.key.ctrlSpace': 'ctrl-space', 'ptt.key.insert': 'insert' };
  const radio = (key: string) => document.querySelector(`input[name="nx-ptt-shortcut"][value="${ID[key]}"]`) as HTMLInputElement;

  it('knows the four shortcuts', () => {
    expect(PTT_CHOICES.map((c) => [c.id, c.code, c.mods])).toEqual([
      ['below-esc', 'Backquote', []],
      ['ctrl-space', 'Space', ['ctrl']],
      ['ctrl-below-esc', 'Backquote', ['ctrl']],
      ['insert', 'Insert', []],
    ]);
    expect(pttChoiceId({ code: 'Backquote', mods: [] })).toBe('below-esc');
    expect(pttChoiceId({ code: 'Space', mods: ['Ctrl'] })).toBe('ctrl-space');
    expect(pttChoiceId({ code: 'Space', mods: ['ctrl', 'alt'] })).toBe('');
    expect(pttChoiceId({ code: 'F9', mods: [] })).toBe('');
    expect(pttChoiceId(undefined)).toBe('');
    expect(pttProblem({ state: 'error', error: 'taken' })).toBe(tx('ptt.err.taken'));
    expect(pttProblem({ state: 'error', error: 'zzz' })).toBe(tx('ptt.err.other'));
    expect(pttProblem({ state: 'ready', error: null })).toBe('');
  });

  it('shows the current one and saves another through ptt:set-prefs', async () => {
    const state = (code: string, mods: string[], label: string) => ({ mode: 'ptt', shortcut: { code, mods, label }, defaultLabel: '`', supported: { shortcut: true }, status: { state: 'ready', error: null } });
    const { invoke, user } = setup('voice', {
      'ptt:get-state': state('Backquote', [], '`'),
      'ptt:set-prefs': (patch: unknown) => {
        const s = (patch as { shortcut: { code: string; mods: string[] } }).shortcut;
        return { ok: true, state: state(s.code, s.mods, 'Insert') };
      },
    });
    await waitFor(() => expect(document.querySelectorAll('input[name="nx-ptt-shortcut"]')).toHaveLength(4));
    expect(radio('ptt.key.belowEsc').checked).toBe(true);
    await user.click(radio('ptt.key.insert'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('ptt:set-prefs', { shortcut: { code: 'Insert', mods: [] } }));
    await waitFor(() => expect(radio('ptt.key.insert').checked).toBe(true));
  });

  it('a refused shortcut says why and the choice stays as it was', async () => {
    const current = { mode: 'ptt', shortcut: { code: 'Backquote', mods: [], label: '`' }, defaultLabel: '`', supported: { shortcut: true } };
    const { user } = setup('voice', { 'ptt:get-state': current, 'ptt:set-prefs': { ok: false, code: 'blocked', message: 'x', state: current } });
    await waitFor(() => expect(document.querySelectorAll('input[name="nx-ptt-shortcut"]')).toHaveLength(4));
    await user.click(radio('ptt.key.ctrlSpace'));
    expect(await screen.findByText(tx('ptt.err.blocked'))).toBeTruthy();
    await waitFor(() => expect(radio('ptt.key.belowEsc').checked).toBe(true));
  });

  it('hides the key below Esc where it types a letter, and reports a shortcut another app holds', async () => {
    const base = { mode: 'ptt', shortcut: { code: 'Space', mods: ['ctrl'], label: 'Ctrl + Space' }, defaultLabel: 'Ctrl + Space', defaultBlockedBy: 'x', supported: { shortcut: true } };
    const { emit } = setup('voice', { 'ptt:get-state': { ...base, status: { state: 'starting', error: null } } });
    await waitFor(() => expect(document.querySelectorAll('input[name="nx-ptt-shortcut"]')).toHaveLength(3));
    expect(document.querySelector('input[name="nx-ptt-shortcut"][value="below-esc"]')).toBeNull();
    act(() => emit('ptt:state', { ...base, status: { state: 'error', error: 'taken' } }));
    expect(await screen.findByText(tx('ptt.err.taken'))).toBeTruthy();
  });

  it('is not offered where a global shortcut is not supported', async () => {
    setup('voice', { 'ptt:get-state': { mode: 'conversation', supported: { shortcut: false } } });
    await screen.findByRole('radio', { name: 'Push to talk' });
    expect(document.querySelector('.nx-ptt')).toBeNull();
  });
});

describe('wake word name', () => {
  it('uses the character name, or Jarvis when it has none', () => {
    expect(wakeNameFor({ name: '  Ayesha  ' })).toBe('Ayesha');
    expect(wakeNameFor({ name: '' })).toBe('Jarvis');
    expect(wakeNameFor(null)).toBe('Jarvis');
  });

  it('hands the name over once per page, and reports a refusal', async () => {
    const good = fakeBridge({ 'voice-beta:get-config': config(), 'set-wake-word-name': { success: true } });
    const ipc = createIpcClient(good.bridge);
    expect(await syncWakeName(ipc)).toBe('Jarvis');
    expect(await syncWakeName(ipc)).toBe('Jarvis');
    expect(good.invoke.mock.calls.filter(([c]) => c === 'set-wake-word-name')).toEqual([['set-wake-word-name', 'Jarvis']]);
    const bad = fakeBridge({ 'voice-beta:get-config': config(), 'set-wake-word-name': { success: false, error: 'bad_format' } });
    expect(await syncWakeName(createIpcClient(bad.bridge))).toBeNull();
  });

  it('the Voice settings hand it over and say which name is listened for', async () => {
    const { invoke } = setup('voice', { 'get-wake-word-enabled': true });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('set-wake-word-name', 'Jarvis'));
    await waitFor(() => expect(document.querySelector('[data-wake-name]')?.textContent).toBe(tx('wake.name', { name: 'Jarvis' })));
  });
});

describe('startup notes and Jarvis Remote "how it works"', () => {
  it('startup says what to expect', async () => {
    setup('startup', { 'startup:get-state': { supported: true, enabled: false } });
    expect(await screen.findByText(tx('startup.note1'))).toBeTruthy();
    expect(screen.getByText(tx('startup.note3'))).toBeTruthy();
  });

  it('how it works names the link only as the phone link reports it', async () => {
    setup('phone', { 'phone-link:info': { signedIn: true, hosted: false, urls: ['http://192.168.1.5:8080'], qr: '' } });
    expect(await screen.findByText(tx('phone.how.title'))).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-phone-link]')?.getAttribute('data-phone-link')).toBe('wifi'));
    expect(screen.getByText(tx('phone.how.phoneWifi'))).toBeTruthy();
  });

  it('signed out: no claim about how the two connect', async () => {
    setup('phone', { 'phone-link:info': { signedIn: false, hosted: false, urls: [] } });
    expect(await screen.findByText(tx('phone.how.pc'))).toBeTruthy();
    expect(document.querySelector('[data-phone-link]')).toBeNull();
  });
});
