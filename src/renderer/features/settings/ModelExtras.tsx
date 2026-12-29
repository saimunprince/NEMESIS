import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch, LocalVision } from '../../types/ipc';
import { errorText, MODEL_NAME, savedNote } from './logic';
import { Group, SaveStatus, Segmented, Toggle, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

/**
 * Roamies ideas plan R9 / R10 / R11 / R16: Lite mode, "can see images" and a typed model ID for
 * the local server, replacing a retired model, and token use on Home. Each saves on its own and
 * is off (or "not set") until the user changes it.
 */

/** Lite mode is suggested for a model below this size (a first value; the user can change it). */
export const LITE_SUGGEST_DEFAULT_B = 8;

/**
 * Should Settings suggest Lite mode? Only for the local brain, only when the server reported the
 * model's size, only below the user's threshold, and never when Lite mode is already on.
 */
export function suggestLite(input: { main: string; model: string; sizes: Record<string, number>; threshold?: number; lite?: boolean }): number | null {
  if (input.main !== 'ollama' || input.lite) return null;
  const size = input.sizes[input.model];
  const limit = typeof input.threshold === 'number' && input.threshold > 0 ? input.threshold : LITE_SUGGEST_DEFAULT_B;
  return typeof size === 'number' && size > 0 && size < limit ? size : null;
}

/** "4" for 4, "0.5" for 0.5, "7.6" for 7.6. */
const sizeText = (size: number) => String(Math.round(size * 10) / 10);

/** One switch that saves itself. */
function SavingToggle({ voice, field, label, hint, conversationLive }: { voice: VoiceConfigApi; field: 'lite' | 'replaceRetired' | 'tokensOnHome'; label: string; hint: string; conversationLive: boolean }) {
  const state = useSaveState();
  const on = voice.config?.[field] === true;
  const change = async (next: boolean) => {
    state.saving();
    const result = await voice.save({ [field]: next } as ConfigPatch);
    if (result.ok) state.saved(field === 'tokensOnHome' ? t('common.saved') : savedNote(conversationLive));
    else state.failed(errorText(result));
  };
  return (
    <>
      <Toggle label={label} checked={on} onChange={(next) => void change(next)} disabled={state.busy || !voice.config} hint={hint} fold />
      <SaveStatus state={state.state} />
    </>
  );
}

/** R9: the Lite mode switch, the suggestion for a small local model, and the size it is suggested below. */
export function LiteModeGroup({ voice, conversationLive, suggestion, model }: { voice: VoiceConfigApi; conversationLive: boolean; suggestion: number | null; model: string }) {
  const saved = voice.config?.liteSuggestB ?? LITE_SUGGEST_DEFAULT_B;
  const [size, setSize] = useState(String(saved));
  const turnOn = useSaveState();
  const limit = useSaveState();
  useEffect(() => setSize(String(saved)), [saved]);

  const saveLimit = async () => {
    const value = Number(size);
    if (!Number.isFinite(value) || value < 1 || value > 200) {
      limit.failed(t('rmx.lite.sizeBad'));
      return;
    }
    limit.saving();
    const result = await voice.save({ liteSuggestB: value });
    if (result.ok) limit.saved();
    else limit.failed(errorText(result));
  };

  const accept = async () => {
    turnOn.saving();
    const result = await voice.save({ lite: true });
    if (result.ok) turnOn.saved(savedNote(conversationLive));
    else turnOn.failed(errorText(result));
  };

  return (
    <Group title={t('rmx.lite.title')}>
      <SavingToggle voice={voice} field="lite" label={t('rmx.lite.label')} hint={t('rmx.lite.hint')} conversationLive={conversationLive} />
      {suggestion !== null && (
        <div className="nx-set-inline" data-lite-suggest="true">
          <p className="nx-set-hint" role="status">
            {t('rmx.lite.suggest', { model, size: sizeText(suggestion) })}
          </p>
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void accept()} disabled={turnOn.busy}>
            {t('rmx.lite.turnOn')}
          </button>
        </div>
      )}
      <SaveStatus state={turnOn.state} />
      <label className="nx-set-label" htmlFor="nx-lite-size">
        {t('rmx.lite.size')}
      </label>
      <div className="nx-set-inline">
        <input id="nx-lite-size" className="nx-input" type="number" min={1} max={200} step={0.5} value={size} onChange={(e) => { setSize(e.target.value); limit.reset(); }} />
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void saveLimit()} disabled={limit.busy || size === String(saved)}>
          {t('rmx.lite.sizeSave')}
        </button>
      </div>
      <p className="nx-set-hint">{t('rmx.lite.sizeHint', { size: LITE_SUGGEST_DEFAULT_B })}</p>
      <SaveStatus state={limit.state} />
    </Group>
  );
}

const VISION: readonly Choice<LocalVision>[] = [
  { value: 'unset', get label() { return t('rmx.vision.unset'); }, get hint() { return t('rmx.vision.unsetHint'); } },
  { value: 'yes', get label() { return t('rmx.vision.yes'); }, get hint() { return t('rmx.vision.yesHint'); } },
  { value: 'no', get label() { return t('rmx.vision.no'); }, get hint() { return t('rmx.vision.noHint'); } },
];

/** R10: can the local server's models see images? Saves on its own. */
export function LocalVisionControl({ voice, conversationLive }: { voice: VoiceConfigApi; conversationLive: boolean }) {
  const state = useSaveState();
  const value = voice.config?.localVision?.ollama ?? 'unset';
  const change = async (next: LocalVision) => {
    state.saving();
    const result = await voice.save({ localVision: { ollama: next } });
    if (result.ok) state.saved(savedNote(conversationLive));
    else state.failed(errorText(result));
  };
  return (
    <div data-local-vision={value}>
      <Segmented label={t('rmx.vision.label')} value={value} choices={VISION} onChange={(v) => void change(v)} disabled={state.busy || !voice.config} />
      <SaveStatus state={state.state} />
    </div>
  );
}

/** R10: a model ID the server did not list. `onUse` puts it in the model list (saved with the brain). */
export function CustomModelId({ onUse }: { onUse: (id: string) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const use = () => {
    const id = text.trim();
    if (!MODEL_NAME.test(id)) {
      setError(t('rmx.custom.bad'));
      return;
    }
    setError('');
    setText('');
    onUse(id);
  };
  return (
    <>
      <label className="nx-set-label" htmlFor="nx-brain-custom-model">
        {t('rmx.custom.label')}
      </label>
      <div className="nx-set-inline">
        <input
          id="nx-brain-custom-model"
          className="nx-input"
          type="text"
          spellCheck={false}
          autoComplete="off"
          placeholder={t('rmx.custom.placeholder')}
          value={text}
          onChange={(e) => { setText(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); use(); } }}
        />
        <button type="button" className="nx-btn nx-btn-small" onClick={use} disabled={!text.trim()} title={!text.trim() ? t('why.typeFirst') : undefined}>
          {t('rmx.custom.use')}
        </button>
      </div>
      <p className="nx-set-hint" role={error ? 'alert' : undefined} data-kind={error ? 'error' : undefined}>
        {error || t('rmx.custom.hint')}
      </p>
    </>
  );
}

/** R11 and R16: replacing a retired model, and token use on Home. Each saves on its own. */
export function ModelUseGroups({ ipc, voice, conversationLive }: { ipc: IpcClient; voice: VoiceConfigApi; conversationLive: boolean }) {
  const [replaced, setReplaced] = useState<{ provider: string; from: string; to: string } | null>(null);
  const { reload } = voice;
  useEffect(
    () =>
      ipc.on('voice-beta:model-replaced', (notice) => {
        setReplaced(notice);
        void reload();
      }),
    [ipc, reload],
  );
  return (
    <>
      <Group title={t('rmx.retired.title')}>
        <SavingToggle voice={voice} field="replaceRetired" label={t('rmx.retired.label')} hint={t('rmx.retired.hint')} conversationLive={conversationLive} />
        {replaced && (
          <p className="nx-set-hint" role="status" data-model-replaced="true">
            {t('rmx.retired.done', { from: replaced.from, to: replaced.to })}
          </p>
        )}
      </Group>
      <Group title={t('rmx.tokens.title')}>
        <SavingToggle voice={voice} field="tokensOnHome" label={t('rmx.tokens.label')} hint={t('rmx.tokens.hint')} conversationLive={conversationLive} />
      </Group>
    </>
  );
}
