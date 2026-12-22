import { useEffect, useState } from 'react';
import { Select } from '../../components/Select';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { KeyName } from '../../types/ipc';
import { brainHealthLine, brainLabel, brainPatch, cleanLadder, cleanServerUrl, errorText, mainChoices, MAX_LADDER, moveItem, savedNote, spareChoices, tx } from './logic';
import { BrainModel } from './BrainModel';
import { Group, LoadError, Loading, SaveStatus, Section, Segmented, useSaveState, type Choice } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import { useBrainHealth } from './useBrainHealth';
import { MyDocumentsGroup } from '../mydocs/MyDocumentsGroup';
import { LessonsGroup } from '../lessons/LessonsGroup';
import { SelfAwarenessGroup } from '../self/SelfAwarenessGroup';
import { PicturesGroup } from '../images/PicturesGroup';
import { CustomModelId, LiteModeGroup, LocalVisionControl, ModelUseGroups, suggestLite } from './ModelExtras';
import { RoutingGroup } from './RoutingGroup';
import { AttachedFilesGroup } from './AttachedFilesGroup';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
}

type Check = { kind: 'idle' } | { kind: 'checking' } | { kind: 'ok'; text: string } | { kind: 'error'; text: string };

/** The AI brain: main provider, the owner's Ollama server and model, and the "if it fails, try next" ladder. */
const THINKING: readonly Choice<'low' | 'medium' | 'high'>[] = [
  { value: 'low', get label() { return t('think.low'); }, get hint() { return t('think.lowHint'); } },
  { value: 'medium', get label() { return t('think.medium'); }, get hint() { return t('think.mediumHint'); } },
  { value: 'high', get label() { return t('think.high'); }, get hint() { return t('think.highHint'); } },
];

// Brains with a line that says what they are and what they run on.
const ABOUT = ['anthropic', 'openrouter', 'gemini', 'ollama'];

export function BrainSection({ ipc, voice, conversationLive }: Props) {
  const config = voice.config;
  const [main, setMain] = useState('');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  // Roamies plan R9: model sizes the server reported on Check (billions of parameters), for the Lite mode suggestion.
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [ladder, setLadder] = useState<string[]>([]);
  const [spare, setSpare] = useState('');
  const [check, setCheck] = useState<Check>({ kind: 'idle' });
  // Models picked on this screen for key-based brains, by brain (saved with the rest).
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const save = useSaveState();
  const think = useSaveState();
  const health = useBrainHealth(ipc);

  // Fill the form from what is saved (again after every save, and when nothing is being edited).
  useEffect(() => {
    if (!config || dirty) return;
    setMain(config.provider || '');
    setUrl(config.ollama?.url || '');
    const saved = config.models?.ollama || '';
    setModel(saved);
    setModels((list) => (saved && !list.includes(saved) ? [saved, ...list] : list));
    setLadder(cleanLadder(config.fallback ?? [], config.provider || ''));
    setPicked({});
  }, [config, dirty]);

  if (!config) {
    return (
      <Section id="nx-set-brain" title={t('settings.brain.title')}>
        {voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what={t('load.brain')} />}
      </Section>
    );
  }

  const cleanedUrl = cleanServerUrl(url) || '';
  const choices = mainChoices(config, cleanedUrl);
  const spares = spareChoices(config, main, ladder, cleanedUrl);
  const usesOllama = main === 'ollama' || ladder.includes('ollama');
  const edit = () => {
    setDirty(true);
    save.reset();
  };

  const runCheck = async () => {
    const cleaned = cleanServerUrl(url);
    if (cleaned === null) {
      setCheck({ kind: 'error', text: t('settings.brain.badUrl') });
      return;
    }
    setCheck({ kind: 'checking' });
    const result = await ipc.invoke('voice-beta:ollama-models', { url: cleaned });
    if (!result.ok) {
      setCheck({ kind: 'error', text: errorText(result) });
      return;
    }
    setModels(result.models);
    setSizes(result.sizes ?? {});
    if (!result.models.includes(model) && result.models[0]) {
      setModel(result.models[0]);
      edit();
    }
    setCheck({ kind: 'ok', text: result.models.length === 1 ? t('settings.brain.foundOne') : result.models.length ? t('settings.brain.found', { count: result.models.length }) : t('settings.brain.noModels') });
  };

  const setThinking = async (level: 'low' | 'medium' | 'high') => {
    think.saving();
    const result = await voice.save({ thinking: level });
    if (result.ok) think.saved(savedNote(conversationLive));
    else think.failed(errorText(result));
  };

  const onSave = async () => {
    const built = brainPatch({ main, url, model, ladder, picked });
    if ('error' in built) {
      save.failed(built.error);
      return;
    }
    save.saving();
    const result = await voice.save(built.patch);
    if (result.ok) {
      setDirty(false);
      save.saved(savedNote(conversationLive));
    } else save.failed(errorText(result));
  };

  return (
    <Section id="nx-set-brain" title={t('settings.brain.title')} intro={t('settings.brain.intro')}>
      <Group title={t('settings.brain.main')}>
        <label className="nx-set-label" htmlFor="nx-brain-main">
          {t('settings.brain.main')}
        </label>
        <Select
          id="nx-brain-main"
          value={main}
          onChange={(v) => {
            setMain(v);
            setLadder((list) => list.filter((n) => n !== v));
            edit();
          }}
          options={choices.map((name) => ({ value: name, label: brainLabel(name) }))}
        />
        {ABOUT.includes(main) && (
          <p className="nx-set-hint" data-brain-about={main}>
            {tx(`brain.about.${main}`)}
          </p>
        )}
        {main && main !== 'ollama' && (
          <BrainModel
            ipc={ipc}
            provider={main}
            hasKey={config.keys?.[main as KeyName]?.set === true}
            value={picked[main] ?? config.models?.[main] ?? ''}
            onChange={(next) => {
              setPicked((all) => ({ ...all, [main]: next }));
              edit();
            }}
          />
        )}
        {main && (
          <p className="nx-set-hint" data-brain-health={main}>
            {brainHealthLine(health, main)}
          </p>
        )}
        {config.mode === 'cloud' && <p className="nx-set-hint">{t('settings.brain.cloudNote')}</p>}
      </Group>

      <LiteModeGroup voice={voice} conversationLive={conversationLive} model={model} suggestion={suggestLite({ main, model, sizes, threshold: config.liteSuggestB, lite: config.lite })} />

      <Group title={t('settings.brain.server')} hint={usesOllama ? undefined : t('settings.brain.serverHint')}>
        <label className="nx-set-label" htmlFor="nx-brain-url">
          {t('settings.brain.address')}
        </label>
        <div className="nx-set-inline">
          <input
            id="nx-brain-url"
            className="nx-input"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="http://192.168.1.20:11434"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setCheck({ kind: 'idle' });
              edit();
            }}
          />
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void runCheck()} disabled={check.kind === 'checking' || !url.trim()}>
            {check.kind === 'checking' ? t('settings.brain.checking') : t('settings.brain.check')}
          </button>
        </div>
        <p className="nx-set-hint" role="status" aria-live="polite" data-kind={check.kind === 'error' ? 'error' : undefined}>
          {check.kind === 'ok' || check.kind === 'error' ? check.text : ''}
        </p>
        <label className="nx-set-label" htmlFor="nx-brain-model">
          {t('settings.brain.model')}
        </label>
        <Select
          id="nx-brain-model"
          value={model}
          onChange={(v) => {
            setModel(v);
            edit();
          }}
          disabled={!models.length}
          options={models.length ? models.map((name) => ({ value: name, label: name })) : [{ value: '', label: t('settings.brain.pressCheck') }]}
        />
        <CustomModelId
          onUse={(id) => {
            setModels((list) => (list.includes(id) ? list : [id, ...list]));
            setModel(id);
            edit();
          }}
        />
        <LocalVisionControl voice={voice} conversationLive={conversationLive} />
      </Group>

      <Group title={t('settings.brain.ladder')} hint={t('settings.brain.ladderHint', { max: MAX_LADDER })}>
        {ladder.length === 0 && <p className="nx-set-empty">{t('settings.brain.noSpares')}</p>}
        {ladder.length > 0 && (
          <ol className="nx-ladder" aria-label={t('settings.brain.sparesLabel')}>
            {ladder.map((name, i) => (
              <li key={name} className="nx-ladder-item">
                <span className="nx-micro nx-ladder-n">{i + 1}</span>
                <span className="nx-ladder-name">{brainLabel(name)}</span>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(moveItem(ladder, i, -1)); edit(); }} disabled={i === 0} aria-label={t('settings.brain.moveUp', { name: brainLabel(name) })}>
                  {t('settings.brain.up')}
                </button>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(moveItem(ladder, i, 1)); edit(); }} disabled={i === ladder.length - 1} aria-label={t('settings.brain.moveDown', { name: brainLabel(name) })}>
                  {t('settings.brain.down')}
                </button>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(ladder.filter((n) => n !== name)); edit(); }} aria-label={t('settings.brain.removeOne', { name: brainLabel(name) })}>
                  {t('settings.keys.remove')}
                </button>
              </li>
            ))}
          </ol>
        )}
        {ladder.length < MAX_LADDER && spares.length > 0 && (
          <div className="nx-set-inline">
            <label className="nx-visually-hidden" htmlFor="nx-brain-spare">
              {t('settings.brain.spareToAdd')}
            </label>
            <Select id="nx-brain-spare" value={spare || spares[0]} onChange={setSpare} options={spares.map((name) => ({ value: name, label: brainLabel(name) }))} />
            <button
              type="button"
              className="nx-btn nx-btn-small"
              onClick={() => {
                const pick = spares.includes(spare) ? spare : spares[0];
                setLadder(cleanLadder([...ladder, pick], main));
                setSpare('');
                edit();
              }}
            >
              {t('common.add')}
            </button>
          </div>
        )}
      </Group>

      <Group title={t('think.title')}>
        <Segmented label={t('think.label')} value={voice.config?.thinking === 'medium' || voice.config?.thinking === 'high' ? voice.config.thinking : 'low'} choices={THINKING} onChange={(v) => void setThinking(v)} disabled={think.busy || !voice.config} />
        <SaveStatus state={think.state} />
      </Group>

      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-primary" onClick={() => void onSave()} disabled={save.busy || !main}>
          {t('settings.brain.save')}
        </button>
        {dirty && (
          <button type="button" className="nx-btn nx-btn-ghost" onClick={() => { setDirty(false); save.reset(); setCheck({ kind: 'idle' }); }}>
            {t('common.undoChanges')}
          </button>
        )}
      </div>
      <SaveStatus state={save.state} />

      {/* Plan I10: the strong brain and local meeting summaries, both off by default; each saves on its own. */}
      <RoutingGroup voice={voice} conversationLive={conversationLive} />
      {/* Plan I11: sound files, tables, workbooks and slides from the chat box; off by default. */}
      <AttachedFilesGroup voice={voice} conversationLive={conversationLive} />
      <ModelUseGroups ipc={ipc} voice={voice} conversationLive={conversationLive} />

      {/* Each saves on its own: meaning search over chosen folders, and lessons from failed steps. */}
      <MyDocumentsGroup ipc={ipc} />
      <LessonsGroup ipc={ipc} />
      {/* Self-awareness (docs/SELF_AWARENESS_PLAN.md): one master switch, off by default. */}
      <SelfAwarenessGroup ipc={ipc} conversationLive={conversationLive} />
      <PicturesGroup ipc={ipc} voice={voice} />
    </Section>
  );
}
