import { useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { KeyName } from '../../types/ipc';
import { checkKey, errorText, formatHint, KEY_SLOTS, keyCalls, maskHint, savedNote, tx, type KeySlot } from './logic';
import { forgetProviderCheck, issueBadge, issueFor, issueHelp, useDraftCheck, useSavedCheck, type CheckState } from './providerCheck';
import { SAVED_KEY_CHANNELS, SavedKey, useSavedKey } from './savedKey';
import { KeyStoreNotice } from './KeyStoreNotice';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import '../../styles/settings-extra.css';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
}

/** Run the calls that save one key; the first failure stops it. */
async function saveKey(ipc: IpcClient, name: KeyName, value: string): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const call of keyCalls(name, value)) {
    const result = call.channel === 'voice-beta:save-config' ? await ipc.invoke(call.channel, call.arg) : await ipc.invoke(call.channel, call.arg);
    const good = result && typeof result === 'object' && ((result as { ok?: boolean }).ok === true || (result as { success?: boolean }).success === true);
    if (!good) return { ok: false, error: errorText(result) };
  }
  return { ok: true };
}

type Tone = 'good' | 'warn' | 'muted';

/** The live status badge: the typed key's check when one is typed, else the saved key's. */
function keyBadge(check: CheckState, okText: string): { text: string; tone: Tone; help: string } | null {
  if (check.kind === 'idle') return null;
  if (check.kind === 'checking') return { text: tx('keys.badge.checking'), tone: 'muted', help: '' };
  if (check.result.ok) return { text: okText, tone: 'good', help: '' };
  const issue = issueFor(check.result.code);
  // Not the key's fault (no connection, app locked, no answer): said quietly, not as a warning.
  const quiet = issue === 'offline' || issue === 'locked' || issue === 'unknown';
  return { text: issueBadge(issue), tone: quiet ? 'muted' : 'warn', help: issueHelp(issue) };
}

function KeyRow({ slot, ipc, voice, conversationLive }: { slot: KeySlot } & Props) {
  const [draft, setDraft] = useState('');
  const [shown, setShown] = useState(false);
  const [toolNote, setToolNote] = useState('');
  const save = useSaveState();
  const state = voice.config?.keys?.[slot.name];
  const inputId = `nx-key-${slot.name}`;
  const isSet = state?.set === true;
  // The saved key, shown only after a click and a confirm, for 20 s at most (savedKey.tsx).
  const savedKeyChannel = SAVED_KEY_CHANNELS[slot.name];
  const reveal = useSavedKey(ipc, slot.name, savedKeyChannel);

  // A typed key is checked once it could be a key (length, no spaces) and typing has stopped.
  const typed = checkKey(draft);
  const draftCheck = useDraftCheck(ipc, slot.checkAs ?? slot.name, typed.ok && !save.busy ? typed.key : '');
  const saved = useSavedCheck(ipc, slot.name, isSet);
  const config = voice.config;
  const wanted = slot.name === 'gemini' || config?.provider === slot.name || (config?.fallback ?? []).includes(slot.name);
  const badge =
    keyBadge(draftCheck, tx('keys.badge.works')) ??
    (isSet ? keyBadge(saved.state, tx('keys.badge.connected')) : { text: wanted ? tx('keys.badge.needed') : tx('keys.badge.optional'), tone: wanted ? ('warn' as Tone) : ('muted' as Tone), help: '' });
  const format = formatHint(slot, draft);

  const paste = async () => {
    setToolNote('');
    const result = await ipc.invoke('clipboard-read');
    const text = result && typeof result === 'object' && typeof result.text === 'string' ? result.text.trim().slice(0, 500) : '';
    if (text) setDraft(text);
    else setToolNote(tx('keys.pasteEmpty'));
  };

  const openPage = async () => {
    if (!slot.url) return;
    setToolNote('');
    const result = await ipc.invoke('open-external-link', slot.url);
    if (!result || (result.success !== true && result.ok !== true)) setToolNote(tx('keys.linkFailed'));
  };

  const run = async (value: string) => {
    save.saving();
    const done = await saveKey(ipc, slot.name, value);
    // The field is emptied either way: a typed key never stays on screen.
    setDraft('');
    setShown(false);
    reveal.hide();
    forgetProviderCheck(ipc, slot.name);
    await voice.reload();
    saved.again();
    if (done.ok) save.saved(value ? savedNote(conversationLive) : t('settings.keys.removed'));
    else save.failed(done.error);
  };

  const onSave = () => {
    const checked = checkKey(draft);
    if (!checked.ok) {
      save.failed(checked.error);
      return;
    }
    void run(checked.key);
  };

  return (
    <div className="nx-key-row">
      <div className="nx-key-head">
        <label htmlFor={inputId} className="nx-key-name">
          {slot.label}
        </label>
        <span className="nx-key-marks">
          {badge && (
            <span className="nx-key-badge" data-tone={badge.tone} data-key-badge={slot.name} role="status" aria-live="polite">
              {badge.text}
            </span>
          )}
          <span className="nx-key-state" data-set={state?.set ? 'true' : 'false'}>
            {maskHint(state)}
          </span>
        </span>
      </div>
      <p className="nx-set-hint">{slot.hint}</p>
      <div className="nx-key-edit">
        <input
          id={inputId}
          className="nx-input"
          type={shown ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          placeholder={state?.set ? t('settings.keys.replace') : t('settings.keys.pastePlaceholder')}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setToolNote('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSave();
            }
          }}
        />
        <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={onSave} disabled={save.busy || !draft.trim()} title={!draft.trim() ? t('why.keyFirst') : undefined}>
          {t('common.save')}
        </button>
        {state?.set && (
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void run('')} disabled={save.busy} aria-label={t('settings.keys.removeLabel', { name: slot.label })}>
            {t('settings.keys.remove')}
          </button>
        )}
      </div>
      <div className="nx-key-tools">
        {slot.url && (
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void openPage()} aria-label={tx(slot.free ? 'keys.getFreeFor' : 'keys.getFor', { name: slot.label })}>
            {tx(slot.free ? 'keys.getFree' : 'keys.get')}
          </button>
        )}
        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void paste()} disabled={save.busy} aria-label={tx('keys.pasteFor', { name: slot.label })}>
          {tx('keys.pasteButton')}
        </button>
        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setShown((on) => !on)} disabled={!draft} title={!draft ? t('why.keyFirst') : undefined} aria-pressed={shown} aria-label={tx(shown ? 'keys.hideFor' : 'keys.showFor', { name: slot.label })}>
          {tx(shown ? 'keys.hide' : 'keys.show')}
        </button>
        <SavedKey reveal={reveal} label={slot.label} available={Boolean(savedKeyChannel) && isSet} />
      </div>
      {(format || badge?.help || toolNote) && (
        <p className="nx-set-hint" data-key-help={slot.name} data-kind={!format && !toolNote && badge?.tone === 'warn' ? 'error' : undefined}>
          {toolNote || format || badge?.help}
        </p>
      )}
      <SaveStatus state={save.state} />
    </div>
  );
}

export function KeysSection(props: Props) {
  const { voice } = props;
  return (
    <Section id="nx-set-keys" title={t('settings.keys.title')} intro={t('settings.keys.intro')}>
      {!voice.config && !voice.error && <Loading what={t('load.keys')} />}
      {voice.error && !voice.config && <LoadError text={voice.error} onRetry={() => void voice.reload()} />}
      <KeyStoreNotice ipc={props.ipc} version={voice.config} />
      {voice.config && (
        <div className="nx-key-list">
          {KEY_SLOTS.map((slot) => (
            <KeyRow key={slot.name} slot={slot} {...props} />
          ))}
        </div>
      )}
    </Section>
  );
}
