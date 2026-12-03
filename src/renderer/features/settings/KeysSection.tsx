import { useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { KeyName } from '../../types/ipc';
import { checkKey, errorText, KEY_SLOTS, keyCalls, maskHint, savedNote, type KeySlot } from './logic';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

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

function KeyRow({ slot, ipc, voice, conversationLive }: { slot: KeySlot } & Props) {
  const [draft, setDraft] = useState('');
  const save = useSaveState();
  const state = voice.config?.keys?.[slot.name];
  const inputId = `nx-key-${slot.name}`;

  const run = async (value: string) => {
    save.saving();
    const done = await saveKey(ipc, slot.name, value);
    // The field is emptied either way: a typed key never stays on screen.
    setDraft('');
    await voice.reload();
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
        <span className="nx-key-state" data-set={state?.set ? 'true' : 'false'}>
          {maskHint(state)}
        </span>
      </div>
      <p className="nx-set-hint">{slot.hint}</p>
      <div className="nx-key-edit">
        <input
          id={inputId}
          className="nx-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={state?.set ? t('settings.keys.replace') : t('settings.keys.pastePlaceholder')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSave();
            }
          }}
        />
        <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={onSave} disabled={save.busy || !draft.trim()}>
          {t('common.save')}
        </button>
        {state?.set && (
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void run('')} disabled={save.busy} aria-label={t('settings.keys.removeLabel', { name: slot.label })}>
            {t('settings.keys.remove')}
          </button>
        )}
      </div>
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
